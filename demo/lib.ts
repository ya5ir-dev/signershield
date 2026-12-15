// Shared helpers for driving a real Safe v1.4.1 on a local Anvil chain (replay, dashboard seed, tests).
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  BaseError, ContractFunctionRevertedError, createPublicClient, createTestClient, createWalletClient,
  encodeFunctionData, http, parseEther, zeroAddress, type Abi, type Address, type Hex,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";

export const CONTRACTS = join(import.meta.dirname, "..", "contracts");
export const tool = (name: string) => {
  const local = join(homedir(), ".foundry", "bin", process.platform === "win32" ? `${name}.exe` : name);
  return existsSync(local) ? local : name;
};
export const buildContracts = () => execFileSync(tool("forge"), ["build", "--quiet"], { cwd: CONTRACTS, stdio: "inherit" });

export function artifact(file: string, name: string): { abi: Abi; bytecode: Hex } {
  const j = JSON.parse(readFileSync(join(CONTRACTS, "out", file, `${name}.json`), "utf8"));
  return { abi: j.abi, bytecode: j.bytecode.object };
}

// Anvil's well-known PUBLIC test mnemonic: its first accounts are pre-funded. Never use it on a real network.
export const ANVIL_MNEMONIC = "test test test test test test test test test test test junk";
export const accounts = [0, 1, 2, 3].map((i) => mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: i }));
export const [owner0, owner1, owner2, attacker] = accounts;
export const owners = [owner0, owner1, owner2];
type Account = (typeof accounts)[number];

export function localChain(port: number) {
  const url = `http://127.0.0.1:${port}`;
  const transport = http(url);
  const pub = createPublicClient({ chain: foundry, transport });
  const test = createTestClient({ chain: foundry, mode: "anvil", transport });
  const wallet = (acct: Account = owner0) => createWalletClient({ account: acct, chain: foundry, transport });
  const Safe = artifact("Safe.sol", "Safe");
  const Factory = artifact("SafeProxyFactory.sol", "SafeProxyFactory");
  const Guard = artifact("SignerShieldGuard.sol", "SignerShieldGuard");
  const SafeWithGuardErrors = [...Safe.abi, ...Guard.abi.filter((x) => x.type === "error")] as Abi;

  async function startAnvil(): Promise<ChildProcess> {
    const anvil = spawn(tool("anvil"), ["--port", String(port), "--silent"], { stdio: "ignore" });
    for (let i = 0; i < 50; i++) {
      try { await pub.getChainId(); return anvil; } catch { await new Promise((r) => setTimeout(r, 200)); }
    }
    anvil.kill();
    throw new Error(`Anvil did not start on port ${port} (is another node already running there?)`);
  }

  async function deploy(c: { abi: Abi; bytecode: Hex }, args: unknown[] = []): Promise<Address> {
    const hash = await wallet().deployContract({ abi: c.abi, bytecode: c.bytecode, args });
    return (await pub.waitForTransactionReceipt({ hash })).contractAddress!;
  }

  async function write(address: Address, abi: Abi, functionName: string, args: unknown[], acct: Account = owner0, value = 0n) {
    const { request, result } = await pub.simulateContract({ address, abi, functionName, args, account: acct, value });
    await pub.waitForTransactionReceipt({ hash: await wallet(acct).writeContract(request) });
    return result;
  }

  /** Deploys the Safe singleton + factory once; returns a function that creates 2-of-3 Safes holding 10 ETH. */
  async function safeFactory() {
    const singleton = await deploy(Safe);
    const factory = await deploy(Factory);
    return {
      singleton,
      async newSafe(salt: bigint): Promise<Address> {
        const init = encodeFunctionData({
          abi: Safe.abi, functionName: "setup",
          args: [owners.map((o) => o.address), 2n, zeroAddress, "0x", zeroAddress, zeroAddress, 0n, zeroAddress],
        });
        const safe = (await write(factory, Factory.abi, "createProxyWithNonce", [singleton, init, salt])) as Address;
        await pub.waitForTransactionReceipt({ hash: await wallet().sendTransaction({ to: safe, value: parseEther("10") }) });
        return safe;
      },
    };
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

  return { url, pub, test, wallet, Safe, Guard, startAnvil, deploy, write, safeFactory, execSafeTx };
}
