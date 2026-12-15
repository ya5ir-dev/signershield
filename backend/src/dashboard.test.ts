// Dashboard data layer against the real contracts: runs the same scenario `npm run seed -w demo` builds.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import type { Address } from "viem";
import { localChain, owners } from "../../demo/lib";
import { SEED_DELAY, seedDashboard } from "../../demo/seed-dashboard";
import { getPauseReadiness, getQueue, getSafeOverview } from "./dashboard";

const ready =
  existsSync(join(homedir(), ".foundry", "bin", process.platform === "win32" ? "anvil.exe" : "anvil")) &&
  existsSync(join(import.meta.dirname, "..", "..", "contracts", "out", "MockProtocol.sol"));

const chain = ready ? localChain(8547) : null;
let anvil: ChildProcess;
let s: Awaited<ReturnType<typeof seedDashboard>>;
const pub = () => chain!.pub as any;
const cfg = () => ({ chainId: 31337, safe: s.safe, trustedDelegates: [s.multiSend], trustedSpenders: [], watched: s.watched });

beforeAll(async () => {
  if (!chain) return;
  anvil = await chain.startAnvil();
  s = await seedDashboard(chain);
}, 60_000);
afterAll(() => anvil?.kill());

test.skipIf(!ready)("overview: owners, threshold, nonce and the attached SignerShield guard", async () => {
  const o = await getSafeOverview(pub(), s.safe);
  expect(o.owners.map((a) => a.toLowerCase()).sort()).toEqual(owners.map((a) => a.address.toLowerCase()).sort());
  expect(o).toMatchObject({ threshold: 2, nonce: "2", balanceWei: (10n ** 19n).toString(), guardDelaySeconds: Number(SEED_DELAY), isSignerShield: true });
  expect(o.guard?.toLowerCase()).toBe(s.guard.toLowerCase());
});

test.skipIf(!ready)("queue: scheduled txs recovered from chain, with risk, countdown and veto status", async () => {
  const q = await getQueue(pub(), cfg());
  expect(q).toHaveLength(3);
  expect(q.every((i) => i.report.risk === "HIGH" && i.tx.nonce === "2" && !i.inService)).toBe(true);

  const byName = (n: string) => q.find((i) => i.report.decoded.source === "local" && i.report.decoded.name === n)!;
  const upgrade = byName("upgradeTo");
  expect(BigInt(upgrade.guard!.now)).toBeGreaterThanOrEqual(BigInt(upgrade.guard!.readyAt)); // ready to execute

  const bybit = byName("transfer");
  expect(bybit.tx.operation).toBe(1);
  expect(bybit.report.reasons[0]).toMatch(/DELEGATECALLs an unknown contract/);
  expect(BigInt(bybit.guard!.readyAt) - BigInt(bybit.guard!.now)).toBeGreaterThan(0n); // still counting down

  const threshold = byName("changeThreshold");
  expect(threshold.guard?.vetoed).toBe(true);
  expect(threshold.scheduledBy?.toLowerCase()).toBe(owners[1].address.toLowerCase());
  expect(JSON.parse(JSON.stringify(q))).toEqual(q); // serializable for the browser
});

test.skipIf(!ready)("queue merges Safe-service proposals with on-chain schedules by txKey", async () => {
  const [base] = await getQueue(pub(), cfg());
  const realFetch = globalThis.fetch;
  const service = JSON.stringify({
    results: [{
      safe: s.safe, safeTxHash: base.report.safeTxHash, ...base.tx, safeTxGas: "0", baseGas: "0", gasPrice: "0",
      gasToken: null, refundReceiver: null, confirmations: [{}], confirmationsRequired: 2,
    }],
  });
  // Fake only the Safe service; RPC calls to Anvil still go through.
  vi.stubGlobal("fetch", (url: any, init: any) =>
    String(url).includes("api.safe.global") ? Promise.resolve(new Response(service)) : realFetch(url, init));
  let q;
  try {
    q = await getQueue(pub(), { ...cfg(), safeApiKey: "test", serviceUrl: "https://api.safe.global/tx-service/sep" });
  } finally {
    vi.unstubAllGlobals();
  }
  expect(q).toHaveLength(3);
  expect(q.find((i) => i.id === base.id)).toMatchObject({ inService: true, confirmations: 1, confirmationsRequired: 2 });
});

test.skipIf(!ready)("pause readiness flags missing pause, renounced admin and missing PAUSER_ROLE", async () => {
  const [healthy, renounced, noPause] = await getPauseReadiness(pub(), s.safe, s.watched as Address[]);
  expect(healthy).toMatchObject({ hasCode: true, paused: false, safeIsOwner: true, safeIsPauser: true, warnings: [] });
  expect(renounced.warnings.join(" ")).toMatch(/renounced[\s\S]*PAUSER_ROLE/);
  expect(noPause.warnings.join(" ")).toMatch(/No paused\(\) function/);
  const [empty] = await getPauseReadiness(pub(), s.safe, ["0x000000000000000000000000000000000000dEaD"]);
  expect(empty.warnings).toEqual(["No contract at this address."]);
});
