// Data for the dashboard: Safe overview, the transaction queue (pending in the Safe service + scheduled
// on the guard), and pause readiness of watched protocol contracts. Read-only.
import {
  decodeFunctionData, getAddress, isAddressEqual, keccak256, parseAbi, parseAbiItem, toHex, zeroAddress,
  type Address, type Hex, type PublicClient,
} from "viem";
import { analyze, type Report } from "./analyze";
import { fetchPending, SERVICE_URLS } from "./safeService";
import { parseSafeTx } from "./safeTx";
import { viemChainReader } from "./watcher";

export type DashboardConfig = {
  chainId: number;
  safe: Address;
  safeApiKey?: string; // without it, only on-chain scheduled txs are shown
  serviceUrl?: string; // self-hosted Safe Transaction Service; default: api.safe.global for chainId
  trustedDelegates: Address[];
  trustedSpenders: Address[];
  watched: Address[];
  scheduleFromBlock?: bigint; // where to start scanning the guard's Scheduled events
};

export type SafeOverview = {
  safe: Address; owners: Address[]; threshold: number; nonce: string; balanceWei: string;
  guard: Address | null; guardDelaySeconds: number | null; isSignerShield: boolean;
};

export type QueueItem = {
  id: string; // guard txKey when a guard is attached, otherwise the safeTxHash
  tx: { to: Address; value: string; data: Hex; operation: number; nonce: string };
  report: Report;
  guard: { willDelay: boolean; vetoed: boolean; readyAt: string; now: string } | null; // bigints as strings for JSON
  inService: boolean; // proposed in the Safe Transaction Service
  confirmations: number | null;
  confirmationsRequired: number | null;
  scheduledBy: Address | null;
};

export type PauseReport = {
  address: Address; hasCode: boolean; paused: boolean | null; owner: Address | null;
  safeIsOwner: boolean; safeIsPauser: boolean | null; warnings: string[];
};

const SAFE_ABI = parseAbi([
  "function getOwners() view returns (address[])",
  "function getThreshold() view returns (uint256)",
]);
const GUARD_ABI = parseAbi([
  "function delay() view returns (uint256)",
  "function safe() view returns (address)",
  "function txKey(address to, uint256 value, bytes data, uint8 operation, uint256 nonce) view returns (bytes32)",
  "function schedule(address to, uint256 value, bytes data, uint8 operation, uint256 nonce) returns (bytes32)",
]);
const PROTOCOL_ABI = parseAbi([
  "function paused() view returns (bool)",
  "function owner() view returns (address)",
  "function hasRole(bytes32 role, address account) view returns (bool)",
]);
const SCHEDULED_EVENT = parseAbiItem("event Scheduled(bytes32 indexed txKey, address indexed by, uint64 readyAt)");
export const PAUSER_ROLE = keccak256(toHex("PAUSER_ROLE"));

const tryRead = async <T>(p: Promise<T>): Promise<T | null> => p.catch(() => null);

export async function getSafeOverview(client: PublicClient, safe: Address): Promise<SafeOverview> {
  const reader = viemChainReader(client, safe);
  const [owners, threshold, nonce, balance, guard] = await Promise.all([
    client.readContract({ address: safe, abi: SAFE_ABI, functionName: "getOwners" }),
    client.readContract({ address: safe, abi: SAFE_ABI, functionName: "getThreshold" }),
    reader.nonce(),
    client.getBalance({ address: safe }),
    reader.guard(),
  ]);
  let delay: bigint | null = null;
  let isSignerShield = false;
  if (guard) {
    const [d, s] = await Promise.all([
      tryRead(client.readContract({ address: guard, abi: GUARD_ABI, functionName: "delay" })),
      tryRead(client.readContract({ address: guard, abi: GUARD_ABI, functionName: "safe" })),
    ]);
    delay = d;
    isSignerShield = d !== null && s !== null && isAddressEqual(s, safe);
  }
  return {
    safe, owners: [...owners], threshold: Number(threshold), nonce: nonce.toString(), balanceWei: balance.toString(),
    guard, guardDelaySeconds: delay === null ? null : Number(delay), isSignerShield,
  };
}

/** Pending txs (Safe service) + txs scheduled on the guard, for nonces not yet executed. */
export async function getQueue(client: PublicClient, cfg: DashboardConfig): Promise<QueueItem[]> {
  const reader = viemChainReader(client, cfg.safe);
  const [nonce, guard] = await Promise.all([reader.nonce(), reader.guard()]);
  const ctx = { ...cfg, guard: guard ?? undefined };

  type Raw = { tx: Record<string, unknown>; inService: boolean; confirmations: number | null; confirmationsRequired: number | null; scheduledBy: Address | null };
  const raws: Raw[] = [];

  if (cfg.safeApiKey) {
    for (const p of await fetchPending(cfg.chainId, cfg.safeApiKey, cfg.safe, nonce, fetch, cfg.serviceUrl ?? SERVICE_URLS[cfg.chainId])) {
      raws.push({ tx: p.tx, inService: true, confirmations: p.confirmations, confirmationsRequired: p.confirmationsRequired, scheduledBy: null });
    }
  }

  if (guard) {
    const logs = await client.getLogs({
      address: guard, event: SCHEDULED_EVENT, fromBlock: cfg.scheduleFromBlock ?? 0n, toBlock: "latest",
    });
    for (const log of logs) {
      // The event only has the key; the full tx is in the schedule(...) call that emitted it.
      const t = await client.getTransaction({ hash: log.transactionHash! });
      if (!t.to || !isAddressEqual(t.to, guard)) continue; // scheduled via another contract: can't recover details
      try {
        const { args } = decodeFunctionData({ abi: GUARD_ABI, data: t.input });
        const [to, value, data, operation, n] = args as [Address, bigint, Hex, number, bigint];
        if (n < nonce) continue; // that nonce is already used
        raws.push({ tx: { to, value, data, operation, nonce: n }, inService: false, confirmations: null, confirmationsRequired: null, scheduledBy: getAddress(log.args.by!) });
      } catch {
        continue;
      }
    }
  }

  const byId = new Map<string, QueueItem>();
  for (const r of raws) {
    const tx = parseSafeTx(r.tx);
    const report = await analyze(r.tx, { ...ctx, chainId: cfg.chainId });
    const id = guard
      ? await client.readContract({ address: guard, abi: GUARD_ABI, functionName: "txKey", args: [tx.to, tx.value, tx.data, tx.operation, tx.nonce] })
      : report.safeTxHash;
    const status = guard ? await reader.guardStatus(guard, tx) : null;
    const prev = byId.get(id);
    byId.set(id, {
      id,
      tx: { to: tx.to, value: tx.value.toString(), data: tx.data, operation: tx.operation, nonce: tx.nonce.toString() },
      report,
      guard: status && { ...status, readyAt: status.readyAt.toString(), now: status.now.toString() },
      inService: r.inService || !!prev?.inService,
      confirmations: r.confirmations ?? prev?.confirmations ?? null,
      confirmationsRequired: r.confirmationsRequired ?? prev?.confirmationsRequired ?? null,
      scheduledBy: r.scheduledBy ?? prev?.scheduledBy ?? null,
    });
  }
  return [...byId.values()].sort((a, b) => Number(BigInt(a.tx.nonce) - BigInt(b.tx.nonce)) || (a.report.risk === "HIGH" ? -1 : 1));
}

/** Can the Safe hit the emergency brake on each watched contract? */
export async function getPauseReadiness(client: PublicClient, safe: Address, watched: Address[]): Promise<PauseReport[]> {
  return Promise.all(
    watched.map(async (address): Promise<PauseReport> => {
      const code = await client.getCode({ address });
      if (!code || code === "0x") {
        return { address, hasCode: false, paused: null, owner: null, safeIsOwner: false, safeIsPauser: null, warnings: ["No contract at this address."] };
      }
      const [paused, owner, safeIsPauser] = await Promise.all([
        tryRead(client.readContract({ address, abi: PROTOCOL_ABI, functionName: "paused" })),
        tryRead(client.readContract({ address, abi: PROTOCOL_ABI, functionName: "owner" })),
        tryRead(client.readContract({ address, abi: PROTOCOL_ABI, functionName: "hasRole", args: [PAUSER_ROLE, safe] })),
      ]);
      const safeIsOwner = !!owner && isAddressEqual(owner, safe);
      const warnings: string[] = [];
      if (paused === null) warnings.push("No paused() function found: there may be no emergency pause at all.");
      if (owner && isAddressEqual(owner, zeroAddress)) warnings.push("Ownership was renounced: nobody can pause or fix this contract.");
      else if (owner && !safeIsOwner) warnings.push(`Admin is ${owner}, not this Safe.`);
      if (safeIsPauser === false && !safeIsOwner) warnings.push("This Safe does not hold PAUSER_ROLE: it cannot pause in an emergency.");
      if (paused === true) warnings.push("Currently PAUSED.");
      return { address, hasCode: true, paused, owner, safeIsOwner, safeIsPauser, warnings };
    }),
  );
}
