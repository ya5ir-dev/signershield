// One poll of the watcher: fetch pending txs, analyze each new one, send one alert per tx.
// Dependencies are passed in so tests can fake the chain, the Safe service and Telegram.
import { getAddress, isAddress, parseAbi, type Address, type PublicClient } from "viem";
import { formatAlert, type GuardStatus } from "./alert";
import { analyze } from "./analyze";
import type { PendingTx } from "./safeService";
import { parseSafeTx, type SafeTx } from "./safeTx";

export type ChainReader = {
  nonce(): Promise<bigint>;
  guard(): Promise<Address | null>;
  guardStatus(guard: Address, tx: SafeTx): Promise<GuardStatus>;
};

export type WatcherConfig = {
  chainId: number;
  network: string;
  safe: Address;
  trustedDelegates: Address[];
  trustedSpenders: Address[];
  online: boolean;
};

export type WatcherDeps = {
  chain: ChainReader;
  fetchPending(fromNonce: bigint): Promise<PendingTx[]>;
  send(html: string): Promise<void>;
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function createWatcher(cfg: WatcherConfig, deps: WatcherDeps) {
  // shortcut: remembered in memory only, so a restart re-alerts txs that are still pending. Persist if that gets noisy.
  const alerted = new Set<string>();

  return {
    alerted,
    /** Returns how many alerts were sent. Throws if the chain or the service can't be reached. */
    async tick(): Promise<number> {
      const nonce = await deps.chain.nonce();
      const guard = await deps.chain.guard();
      let sent = 0;
      for (const p of await deps.fetchPending(nonce)) {
        const id = p.serviceHash.toLowerCase();
        if (alerted.has(id)) continue;
        let html: string;
        try {
          const report = await analyze(
            p.tx,
            { ...cfg, guard: guard ?? undefined },
            { online: cfg.online },
          );
          const status = guard ? await deps.chain.guardStatus(guard, parseSafeTx(p.tx)) : null;
          html = formatAlert({ report, serviceHash: p.serviceHash, confirmations: p.confirmations, confirmationsRequired: p.confirmationsRequired, guard: status, network: cfg.network });
        } catch (e) {
          // The service handed us a tx we can't even validate: that itself is worth an alert.
          html = `🚨 <b>Pending transaction failed validation</b>\nService hash <code>${esc(id)}</code>\n${esc(e instanceof Error ? e.message : String(e))}\nDo not sign it until it is understood.`;
        }
        await deps.send(html); // throws on failure: the tx stays un-alerted and is retried next tick
        alerted.add(id);
        sent++;
      }
      return sent;
    },
  };
}

const SAFE_ABI = parseAbi(["function nonce() view returns (uint256)"]);
const GUARD_ABI = parseAbi([
  "function isHighRisk(address to, uint256 value, bytes data, uint8 operation) view returns (bool)",
  "function txKey(address to, uint256 value, bytes data, uint8 operation, uint256 nonce) view returns (bytes32)",
  "function scheduled(bytes32 key) view returns (uint64 readyAt, bool vetoed)",
]);
// keccak256("guard_manager.guard.address"), from Safe's GuardManager.sol
export const GUARD_SLOT = "0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8";

/** Real chain reads via viem. */
export function viemChainReader(client: PublicClient, safe: Address): ChainReader {
  return {
    nonce: () => client.readContract({ address: safe, abi: SAFE_ABI, functionName: "nonce" }),
    async guard() {
      const word = await client.getStorageAt({ address: safe, slot: GUARD_SLOT });
      const a = `0x${(word ?? "0x").slice(-40).padStart(40, "0")}`;
      return isAddress(a) && BigInt(a) !== 0n ? getAddress(a) : null;
    },
    async guardStatus(guard, tx) {
      const args = [tx.to, tx.value, tx.data, tx.operation] as const;
      let high: boolean;
      try {
        high = await client.readContract({ address: guard, abi: GUARD_ABI, functionName: "isHighRisk", args });
      } catch {
        high = true; // the guard reverts on it: it can never execute instantly
      }
      const key = await client.readContract({ address: guard, abi: GUARD_ABI, functionName: "txKey", args: [...args, tx.nonce] });
      const [readyAt, vetoed] = await client.readContract({ address: guard, abi: GUARD_ABI, functionName: "scheduled", args: [key] });
      const now = (await client.getBlock()).timestamp;
      return { willDelay: high || tx.gasPrice !== 0n, readyAt, vetoed, now };
    },
  };
}
