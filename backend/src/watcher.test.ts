import { describe, expect, test, vi } from "vitest";
import { getAddress, keccak256, toHex, type Address } from "viem";
import { formatAlert, type GuardStatus } from "./alert";
import { analyze } from "./analyze";
import { BYBIT } from "./cases.fixture";
import { fetchPending, type PendingTx } from "./safeService";
import { parseSafeTx, safeTxHash } from "./safeTx";
import { createWatcher, type ChainReader } from "./watcher";

const addr = (s: string) => getAddress(keccak256(toHex(s)).slice(0, 42)) as Address;
const SAFE = addr("safe");
const GUARD = addr("guard");
const CHAIN = 11155111;

const bybitTx = { to: BYBIT.to, value: "0", data: BYBIT.data, operation: 1, nonce: "5" };
const transferTx = { to: addr("bob"), value: "1000", data: "0x", operation: 0, nonce: "6" };
const pending = (tx: Record<string, unknown>, hash = safeTxHash(parseSafeTx(tx), SAFE, CHAIN)): PendingTx => ({
  tx, serviceHash: hash, confirmations: 1, confirmationsRequired: 2,
});

function setup(opts: { guard?: Address | null; status?: GuardStatus; txs?: PendingTx[] } = {}) {
  const sent: string[] = [];
  const chain: ChainReader = {
    nonce: async () => 5n,
    guard: async () => (opts.guard === undefined ? GUARD : opts.guard),
    guardStatus: async () => opts.status ?? { willDelay: true, readyAt: 0n, vetoed: false, now: 1000n },
  };
  const send = vi.fn(async (html: string) => void sent.push(html));
  const fetchPendingFn = vi.fn(async () => opts.txs ?? [pending(bybitTx), pending(transferTx)]);
  const w = createWatcher(
    { chainId: CHAIN, network: "Sepolia", safe: SAFE, trustedDelegates: [], trustedSpenders: [], online: false },
    { chain, fetchPending: fetchPendingFn, send },
  );
  return { w, sent, send, fetchPendingFn };
}

describe("watcher", () => {
  test("alerts once per pending tx, starting from the Safe's current nonce", async () => {
    const { w, sent, fetchPendingFn } = setup();
    expect(await w.tick()).toBe(2);
    expect(fetchPendingFn).toHaveBeenCalledWith(5n);
    expect(sent[0]).toMatch(/HIGH RISK transaction pending/);
    expect(sent[0]).toMatch(/transfer\(to=0xbDd077f651EBe7f7b3cE16fe5F2b025BE2969516, amount=0\)/);
    expect(sent[0]).toMatch(/DELEGATECALLs an unknown contract/);
    expect(sent[0]).toMatch(/will <b>BLOCK<\/b> it until an owner schedules it/);
    expect(sent[0]).toContain(safeTxHash(parseSafeTx(bybitTx), SAFE, CHAIN));
    expect(sent[0]).toMatch(/hardware wallet must show this exact hash/);
    expect(sent[1]).toMatch(/Low-risk transaction pending/);
    expect(await w.tick()).toBe(0); // nothing new
  });

  test("hash mismatch between the service and our own computation is called out", async () => {
    const fake = `0x${"ab".repeat(32)}` as const;
    const { w, sent } = setup({ txs: [pending(transferTx, fake)] });
    await w.tick();
    expect(sent[0]).toMatch(/HASH MISMATCH/);
    expect(sent[0]).toMatch(/Do NOT sign/);
  });

  test("high-risk tx on a Safe without the guard", async () => {
    const { w, sent } = setup({ guard: null, txs: [pending(bybitTx)] });
    await w.tick();
    expect(sent[0]).toMatch(/No SignerShield guard attached/);
  });

  test.each([
    [{ willDelay: true, readyAt: 0n, vetoed: true, now: 0n }, /VETOED/],
    [{ willDelay: true, readyAt: 1600n, vetoed: false, now: 1000n }, /executable in ~10 min/],
    [{ willDelay: true, readyAt: 900n, vetoed: false, now: 1000n }, /delay has passed/],
    [{ willDelay: false, readyAt: 0n, vetoed: false, now: 1000n }, /executes instantly/],
  ])("guard status line %#", async (status, line) => {
    const { w, sent } = setup({ status, txs: [pending(bybitTx)] });
    await w.tick();
    expect(sent[0]).toMatch(line);
  });

  test("a failed Telegram send is retried on the next poll", async () => {
    const { w, send } = setup({ txs: [pending(transferTx)] });
    send.mockRejectedValueOnce(new Error("telegram down"));
    await expect(w.tick()).rejects.toThrow("telegram down");
    expect(await w.tick()).toBe(1);
  });

  test("a tx that fails validation still produces an alert", async () => {
    const { w, sent } = setup({ txs: [{ tx: { to: "0xnot-an-address", nonce: "5" }, serviceHash: `0x${"cd".repeat(32)}`, confirmations: 0, confirmationsRequired: 2 }] });
    await w.tick();
    expect(sent[0]).toMatch(/failed validation[\s\S]*to: not an address/);
  });
});

describe("alert formatting", () => {
  test("HTML from untrusted names is escaped", async () => {
    const report = await analyze(transferTx, { chainId: CHAIN, safe: SAFE });
    report.decoded = { source: "signature-db", signature: "steal(<b>all</b>)", note: "" };
    const html = formatAlert({ report, serviceHash: report.safeTxHash, confirmations: 0, confirmationsRequired: 2, guard: null, network: "Sepolia" });
    expect(html).toContain("steal(&lt;b&gt;all&lt;/b&gt;)");
    expect(html).not.toContain("<b>all</b>");
  });
});

describe("Safe Transaction Service client", () => {
  const ok = (results: unknown) => vi.fn(async () => new Response(JSON.stringify({ results })));
  const item = { safe: SAFE, safeTxHash: `0x${"11".repeat(32)}`, to: SAFE, value: "0", data: null, operation: 0, nonce: "5", safeTxGas: "0", baseGas: "0", gasPrice: "0", gasToken: null, refundReceiver: null, confirmations: [{}, {}], confirmationsRequired: 2 };

  test("requests pending txs from the current nonce with the API key", async () => {
    const f = ok([item]);
    const [p] = await fetchPending(CHAIN, "KEY", SAFE, 5n, f as any);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://api.safe.global/tx-service/sep/api/v2/safes/${SAFE}/multisig-transactions/?executed=false&nonce__gte=5&ordering=nonce&limit=50`);
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer KEY");
    expect(p).toMatchObject({ confirmations: 2, confirmationsRequired: 2, tx: { data: "0x", gasToken: undefined } });
  });

  test("rejects responses for another Safe, bad hashes, and HTTP errors", async () => {
    await expect(fetchPending(CHAIN, "K", SAFE, 0n, ok([{ ...item, safe: addr("other") }]) as any)).rejects.toThrow(/different Safe/);
    await expect(fetchPending(CHAIN, "K", SAFE, 0n, ok([{ ...item, safeTxHash: "0x12" }]) as any)).rejects.toThrow(/safeTxHash/);
    await expect(fetchPending(CHAIN, "K", SAFE, 0n, vi.fn(async () => new Response("", { status: 401 })) as any)).rejects.toThrow(/HTTP 401/);
    await expect(fetchPending(CHAIN, "K", SAFE, 0n, ok("nope") as any)).rejects.toThrow(/unexpected response/);
  });
});
