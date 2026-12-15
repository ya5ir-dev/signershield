// Parity: our TypeScript engine vs the real compiled contracts on a local Anvil chain.
//  - every shared case, and every pair of cases inside a MultiSend batch, gets the same HIGH/LOW verdict
//    from assessCall() as from SignerShieldGuard.isHighRisk() (a revert counts as HIGH: it blocks the tx);
//  - safeTxHash() equals Safe v1.4.1's own getTransactionHash().
// Needs Foundry (anvil) and built contracts (forge build); skipped otherwise.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  createPublicClient, createTestClient, createWalletClient, encodeFunctionData, getAddress, http, keccak256,
  pad, parseEther, toHex, zeroAddress, type Abi, type Address, type Hex,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { cases, multiSendOf, type Addrs } from "./cases.fixture";
import { assessCall } from "./risk";
import { parseSafeTx, safeTxHash } from "./safeTx";
import { viemChainReader } from "./watcher";

const GUARD_SLOT = "0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8";

const OUT = join(import.meta.dirname, "..", "..", "contracts", "out");
const ANVIL = join(homedir(), ".foundry", "bin", process.platform === "win32" ? "anvil.exe" : "anvil");
const ready = existsSync(ANVIL) && existsSync(join(OUT, "SignerShieldGuard.sol"));
const PORT = 8546; // not 8545, so it doesn't clash with the demo

const art = (file: string, name: string) => {
  const j = JSON.parse(readFileSync(join(OUT, file, `${name}.json`), "utf8"));
  return { abi: j.abi as Abi, bytecode: j.bytecode.object as Hex };
};

const transport = http(`http://127.0.0.1:${PORT}`);
const pub = createPublicClient({ chain: foundry, transport });
const testClient = createTestClient({ chain: foundry, mode: "anvil", transport });
const deployer = mnemonicToAccount("test test test test test test test test test test test junk");
const wallet = createWalletClient({ account: deployer, chain: foundry, transport });

let anvil: ChildProcess;
let A: Addrs;
let Guard: ReturnType<typeof art>, Safe: ReturnType<typeof art>;
const ctx = () => ({ safe: A.safe, guard: A.guard, trustedDelegates: [A.multiSend], trustedSpenders: [A.spender] });

async function deploy(c: ReturnType<typeof art>, args: unknown[] = []) {
  const hash = await wallet.deployContract({ ...c, args });
  return (await pub.waitForTransactionReceipt({ hash })).contractAddress!;
}

async function guardSaysHigh(c: { to: Address; value: bigint; data: Hex; operation: number }) {
  try {
    return (await pub.readContract({
      address: A.guard, abi: Guard.abi, functionName: "isHighRisk", args: [c.to, c.value, c.data, c.operation],
    })) as boolean;
  } catch {
    return true; // reverted: the Safe tx could never execute
  }
}

beforeAll(async () => {
  if (!ready) return;
  anvil = spawn(ANVIL, ["--port", String(PORT), "--silent"], { stdio: "ignore" });
  for (let i = 0; i < 50; i++) {
    try { await pub.getChainId(); break; } catch { await new Promise((r) => setTimeout(r, 200)); }
  }
  Safe = art("Safe.sol", "Safe");
  Guard = art("SignerShieldGuard.sol", "SignerShieldGuard");
  const Factory = art("SafeProxyFactory.sol", "SafeProxyFactory");
  const singleton = await deploy(Safe);
  const factory = await deploy(Factory);
  const init = encodeFunctionData({
    abi: Safe.abi, functionName: "setup",
    args: [[deployer.address], 1n, zeroAddress, "0x", zeroAddress, zeroAddress, 0n, zeroAddress],
  });
  const { request, result: safe } = await pub.simulateContract({
    address: factory, abi: Factory.abi, functionName: "createProxyWithNonce", args: [singleton, init, 0n], account: deployer,
  });
  await pub.waitForTransactionReceipt({ hash: await wallet.writeContract(request) });

  const label = (s: string) => getAddress(keccak256(toHex(s)).slice(0, 42));
  A = {
    safe: safe as Address, guard: await deploy(Guard, [safe, 120n]), token: label("token"), bob: label("bob"),
    spender: label("spender"), multiSend: label("multiSend"), unknown: label("unknown"),
  };
  // Configure the guard's allowlists by impersonating the Safe (only the Safe may call them).
  await testClient.impersonateAccount({ address: A.safe });
  await testClient.setBalance({ address: A.safe, value: parseEther("1") });
  for (const [fn, who] of [["setTrustedDelegate", A.multiSend], ["setTrustedSpender", A.spender]] as const) {
    const hash = await createWalletClient({ account: A.safe, chain: foundry, transport }).writeContract({
      address: A.guard, abi: Guard.abi, functionName: fn, args: [who, true],
    });
    await pub.waitForTransactionReceipt({ hash });
  }
}, 60_000);

afterAll(() => anvil?.kill());

test.skipIf(!ready)("every case: TypeScript verdict == on-chain guard verdict", async () => {
  for (const c of cases(A)) {
    expect({ case: c.name, high: assessCall(c.call, ctx()).length > 0 }).toEqual({ case: c.name, high: await guardSaysHigh(c.call) });
  }
}, 60_000);

test.skipIf(!ready)("every pair of cases inside a MultiSend batch: same verdict", async () => {
  const all = cases(A);
  let checked = 0;
  for (const x of all) {
    for (const y of all) {
      const batch = { to: A.multiSend, value: 0n, operation: 1, data: multiSendOf([x.call, y.call]) };
      const ts = assessCall(batch, ctx()).length > 0;
      expect({ batch: [x.name, y.name], high: ts }).toEqual({ batch: [x.name, y.name], high: await guardSaysHigh(batch) });
      checked++;
    }
  }
  expect(checked).toBe(all.length ** 2);
}, 120_000);

test.skipIf(!ready)("viemChainReader reads nonce, guard and schedule status from the real contracts", async () => {
  const reader = viemChainReader(pub, A.safe);
  expect(await reader.nonce()).toBe(0n);
  expect(await reader.guard()).toBeNull();

  // Point the Safe's guard slot at our guard (same effect as an executed setGuard).
  await testClient.setStorageAt({ address: A.safe, index: GUARD_SLOT, value: pad(A.guard) });
  expect(await reader.guard()).toBe(getAddress(A.guard));

  const tx = parseSafeTx({ to: A.unknown, data: "0x", operation: 1, nonce: 0 });
  expect(await reader.guardStatus(A.guard, tx)).toMatchObject({ willDelay: true, readyAt: 0n, vetoed: false });

  const hash = await wallet.writeContract({ address: A.guard, abi: Guard.abi, functionName: "schedule", args: [tx.to, 0n, "0x", 1, 0n] });
  await pub.waitForTransactionReceipt({ hash });
  const s = await reader.guardStatus(A.guard, tx);
  expect(s && s.readyAt - s.now).toBe(120n);

  const low = parseSafeTx({ to: A.bob, value: 1, nonce: 0 });
  expect(await reader.guardStatus(A.guard, low)).toMatchObject({ willDelay: false });
});

test.skipIf(!ready)("safeTxHash == Safe.getTransactionHash", async () => {
  const c = cases(A).find((x) => x.name === "MultiSend hiding changeThreshold")!;
  const tx = parseSafeTx({
    ...c.call, nonce: 42, safeTxGas: 100000, baseGas: 21000, gasPrice: 3, gasToken: A.token, refundReceiver: A.bob,
  });
  const onchain = await pub.readContract({
    address: A.safe, abi: Safe.abi, functionName: "getTransactionHash",
    args: [tx.to, tx.value, tx.data, tx.operation, tx.safeTxGas, tx.baseGas, tx.gasPrice, tx.gasToken, tx.refundReceiver, tx.nonce],
  });
  expect(safeTxHash(tx, A.safe, foundry.id)).toBe(onchain);
});
