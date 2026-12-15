// Live Bybit-style attack replay on a real local chain (Anvil).
//   A) a Safe WITHOUT SignerShield signs a fake "transfer" -> its code is replaced -> drained.
//   B) a Safe WITH SignerShield signs the same thing -> blocked, scheduled, vetoed, still blocked.
// Usage: npm run replay        (waits the real 2-minute delay)
//        npm run replay:fast   (fast-forwards chain time instead)
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  BaseError, ContractFunctionRevertedError, createPublicClient, createTestClient, createWalletClient,
  encodeFunctionData, formatEther, http, parseEther, zeroAddress, type Abi, type Address, type Hex,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";

const FAST = process.argv.includes("--fast");
const DELAY = 120n; // seconds; production would use 24h
const CONTRACTS = join(import.meta.dirname, "..", "contracts");
const tool = (name: string) => {
  const local = join(homedir(), ".foundry", "bin", process.platform === "win32" ? `${name}.exe` : name);
  return existsSync(local) ? local : name;
};

// Anvil's well-known PUBLIC test mnemonic: its first accounts are pre-funded. Never use it on a real network.
const ANVIL_MNEMONIC = "test test test test test test test test test test test junk";
const [owner0, owner1, owner2, attacker] = [0, 1, 2, 3].map((i) => mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: i }));
const owners = [owner0, owner1, owner2];

const transport = http("http://127.0.0.1:8545");
const pub = createPublicClient({ chain: foundry, transport });
const test = createTestClient({ chain: foundry, mode: "anvil", transport });
const wallet = (acct = owner0) => createWalletClient({ account: acct, chain: foundry, transport });

function artifact(file: string, name: string): { abi: Abi; bytecode: Hex } {
  const j = JSON.parse(readFileSync(join(CONTRACTS, "out", file, `${name}.json`), "utf8"));
  return { abi: j.abi, bytecode: j.bytecode.object };
}
const Safe = artifact("Safe.sol", "Safe");
const Factory = artifact("SafeProxyFactory.sol", "SafeProxyFactory");
const Guard = artifact("SignerShieldGuard.sol", "SignerShieldGuard");
const FakeToken = artifact("BybitAttack.sol", "FakeToken");
const Backdoor = artifact("BybitAttack.sol", "Backdoor");
const SafeWithGuardErrors = [...Safe.abi, ...Guard.abi.filter((x) => x.type === "error")] as Abi;

const log = (s = "") => console.log(s);
const eth = async (a: Address) => `${formatEther(await pub.getBalance({ address: a }))} ETH`;
const masterCopy = async (safe: Address) =>
  `0x${(await pub.getStorageAt({ address: safe, slot: "0x0" }))!.slice(26)}` as Address;

async function deploy(c: { abi: Abi; bytecode: Hex }, args: unknown[] = []): Promise<Address> {
  const hash = await wallet().deployContract({ abi: c.abi, bytecode: c.bytecode, args });
  return (await pub.waitForTransactionReceipt({ hash })).contractAddress!;
}

async function write(address: Address, abi: Abi, functionName: string, args: unknown[], acct = owner0, value = 0n) {
  const { request, result } = await pub.simulateContract({ address, abi, functionName, args, account: acct, value });
  await pub.waitForTransactionReceipt({ hash: await wallet(acct).writeContract(request) });
  return result;
}

async function newSafe(factory: Address, singleton: Address, salt: bigint): Promise<Address> {
  const init = encodeFunctionData({
    abi: Safe.abi, functionName: "setup",
    args: [owners.map((o) => o.address), 2n, zeroAddress, "0x", zeroAddress, zeroAddress, 0n, zeroAddress],
  });
  const safe = (await write(factory, Factory.abi, "createProxyWithNonce", [singleton, init, salt])) as Address;
  await pub.waitForTransactionReceipt({ hash: await wallet().sendTransaction({ to: safe, value: parseEther("10") }) });
  return safe;
}

/** 2-of-3 owners sign the Safe tx hash, then owner0 submits it. Returns the guard's error name if blocked. */
async function execSafeTx(safe: Address, to: Address, data: Hex, operation: 0 | 1): Promise<string | null> {
  const nonce = (await pub.readContract({ address: safe, abi: Safe.abi, functionName: "nonce" })) as bigint;
  const z = zeroAddress;
  const hash = (await pub.readContract({
    address: safe, abi: Safe.abi, functionName: "getTransactionHash",
    args: [to, 0n, data, operation, 0n, 0n, 0n, z, z, nonce],
  })) as Hex;
  // Safe wants signatures sorted by signer address; raw hash signature (no prefix) = v 27/28.
  const signers = [owner0, owner1].sort((a, b) => (BigInt(a.address) < BigInt(b.address) ? -1 : 1));
  const sigs = ("0x" + (await Promise.all(signers.map((s) => s.sign({ hash })))).map((s) => s.slice(2)).join("")) as Hex;
  try {
    await write(safe, SafeWithGuardErrors, "execTransaction", [to, 0n, data, operation, 0n, 0n, 0n, z, z, sigs]);
    return null;
  } catch (err) {
    const revert = err instanceof BaseError && err.walk((e) => e instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError && revert.data?.errorName) return revert.data.errorName;
    throw err;
  }
}

async function waitOut(seconds: bigint) {
  if (FAST) {
    await test.increaseTime({ seconds: Number(seconds) });
    await test.mine({ blocks: 1 });
    log(`   ...fast-forwarded ${seconds}s of chain time`);
    return;
  }
  for (let left = Number(seconds); left > 0; left -= 15) {
    log(`   ...${left}s left in the delay`);
    await new Promise((r) => setTimeout(r, Math.min(15, left) * 1000));
  }
  await test.mine({ blocks: 1 }); // new block so block.timestamp catches up with real time
}

function check(ok: boolean, what: string) {
  if (!ok) throw new Error(`REPLAY CHECK FAILED: ${what}`);
}

async function startAnvil(): Promise<ChildProcess> {
  const anvil = spawn(tool("anvil"), ["--port", "8545", "--silent"], { stdio: "ignore" });
  for (let i = 0; i < 50; i++) {
    try { await pub.getChainId(); return anvil; } catch { await new Promise((r) => setTimeout(r, 200)); }
  }
  anvil.kill();
  throw new Error("Anvil did not start on port 8545 (is another node already running there?)");
}

async function main() {
  log("Building contracts...");
  execFileSync(tool("forge"), ["build", "--quiet"], { cwd: CONTRACTS, stdio: "inherit" });
  const anvil = await startAnvil();
  try {
    log(`Anvil running on http://127.0.0.1:8545 (chain ${foundry.id})${FAST ? "  [fast mode]" : ""}\n`);
    const singleton = await deploy(Safe);
    const factory = await deploy(Factory);
    const fakeToken = await deploy(FakeToken);
    const backdoor = await deploy(Backdoor);
    const looksLikeTransfer = encodeFunctionData({
      abi: FakeToken.abi, functionName: "transfer", args: [backdoor, 0n],
    });

    // ---------------- A: no protection
    const safeA = await newSafe(factory, singleton, 1n);
    log("=== A: Safe WITHOUT SignerShield ===");
    log(`Safe ${safeA} holds ${await eth(safeA)}`);
    log(`2 of 3 owners sign what their screen shows as transfer(...) — really a DELEGATECALL`);
    check((await execSafeTx(safeA, fakeToken, looksLikeTransfer, 1)) === null, "A: attack tx should execute");
    log(`Safe code (masterCopy) is now the attacker's backdoor: ${(await masterCopy(safeA)) === backdoor.toLowerCase()}`);
    await write(safeA, Backdoor.abi, "sweepETH", [attacker.address], attacker);
    log(`Attacker calls sweepETH -> Safe now holds ${await eth(safeA)}  ❌ DRAINED\n`);
    check((await pub.getBalance({ address: safeA })) === 0n, "A: Safe should be drained");

    // ---------------- B: with SignerShield
    const safeB = await newSafe(factory, singleton, 2n);
    const guard = await deploy(Guard, [safeB, DELAY]);
    check((await execSafeTx(safeB, safeB, encodeFunctionData({ abi: Safe.abi, functionName: "setGuard", args: [guard] }), 0)) === null, "B: setGuard");
    log("=== B: Safe WITH SignerShield ===");
    log(`Safe ${safeB} holds ${await eth(safeB)}, guard ${guard}, delay ${DELAY}s`);
    const high = await pub.readContract({ address: guard, abi: Guard.abi, functionName: "isHighRisk", args: [fakeToken, 0n, looksLikeTransfer, 1] });
    log(`⚠️  HIGH RISK: ${high} — this transaction DELEGATECALLs an unknown contract and can replace your wallet's code`);

    let blocked = await execSafeTx(safeB, fakeToken, looksLikeTransfer, 1);
    log(`1. Signed and submitted right away -> BLOCKED (${blocked})`);
    check(blocked === "NotScheduled", "B1");

    const nonce = await pub.readContract({ address: safeB, abi: Safe.abi, functionName: "nonce" });
    await write(guard, Guard.abi, "schedule", [fakeToken, 0n, looksLikeTransfer, 1, nonce], owner0);
    log(`2. A tricked owner schedules it -> ${DELAY}s delay starts`);
    blocked = await execSafeTx(safeB, fakeToken, looksLikeTransfer, 1);
    log(`3. Submitted during the delay -> BLOCKED (${blocked})`);
    check(blocked === "StillDelayed", "B3");

    const key = await pub.readContract({ address: guard, abi: Guard.abi, functionName: "txKey", args: [fakeToken, 0n, looksLikeTransfer, 1, nonce] });
    await write(guard, Guard.abi, "veto", [key], owner2);
    log(`4. One honest owner (${owner2.address.slice(0, 10)}…) vetoes it`);
    await waitOut(DELAY);
    blocked = await execSafeTx(safeB, fakeToken, looksLikeTransfer, 1);
    log(`5. Submitted after the delay -> BLOCKED (${blocked})`);
    check(blocked === "TxVetoed", "B5");

    log(`Safe code unchanged: ${(await masterCopy(safeB)) === singleton.toLowerCase()}`);
    log(`Safe still holds ${await eth(safeB)}  ✅ SAFE`);
    check((await pub.getBalance({ address: safeB })) === parseEther("10"), "B: funds intact");
  } finally {
    anvil.kill();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
