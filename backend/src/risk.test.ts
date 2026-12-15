import { describe, expect, test, vi, afterEach } from "vitest";
import { getAddress, keccak256, toHex, type Address } from "viem";
import { analyze, parseContext } from "./analyze";
import { BYBIT, cases, multiSendOf, type Addrs } from "./cases.fixture";
import { decode, decodeLocal, parseMultiSend } from "./decode";
import { assessCall, assessRisk } from "./risk";
import { parseSafeTx } from "./safeTx";

const addr = (label: string) => getAddress(keccak256(toHex(label)).slice(0, 42)) as Address;
const A: Addrs = {
  safe: addr("safe"), guard: addr("guard"), token: addr("token"), bob: addr("bob"),
  spender: addr("spender"), multiSend: addr("multiSend"), unknown: addr("unknown"),
};
const ctx = { safe: A.safe, guard: A.guard, trustedDelegates: [A.multiSend], trustedSpenders: [A.spender] };

describe("risk rules", () => {
  for (const c of cases(A)) {
    test(`${c.high ? "HIGH" : "LOW "} ${c.name}`, () => {
      const reasons = assessCall(c.call, ctx);
      expect(reasons.length > 0).toBe(c.high);
      if (c.reason) expect(reasons.join("\n")).toMatch(c.reason);
    });
  }

  test("gas refunds are HIGH even for a plain transfer", () => {
    const tx = parseSafeTx({ to: A.bob, value: "1", nonce: 0, gasPrice: "1", refundReceiver: A.unknown });
    const r = assessRisk(tx, ctx);
    expect(r.level).toBe("HIGH");
    expect(r.reasons[0]).toMatch(/gas refund/);
  });

  test("without a trusted MultiSend, any batch is an unknown delegatecall", () => {
    const c = cases(A).find((x) => x.name === "MultiSend of transfers")!;
    expect(assessCall(c.call, { safe: A.safe })[0]).toMatch(/DELEGATECALLs an unknown contract/);
  });
});

describe("decoder", () => {
  test("decodes the Bybit calldata as the innocent-looking transfer it pretended to be", () => {
    expect(decodeLocal(BYBIT.data)).toEqual({
      source: "local", name: "transfer", signature: "transfer(address,uint256)",
      args: { to: "0xbDd077f651EBe7f7b3cE16fe5F2b025BE2969516", amount: "0" },
    });
  });

  test("parses MultiSend batches and rejects truncated ones", () => {
    const calls = parseMultiSend(`0x${"00"}${A.bob.slice(2)}${"00".repeat(31)}05${"00".repeat(32)}`);
    expect(calls).toEqual([{ operation: 0, to: A.bob, value: 5n, data: "0x" }]);
    expect(() => parseMultiSend(`0x00${A.bob.slice(2)}`)).toThrow(/truncated/);
  });

  test("unknown selector: offline gives none, online uses the signature database", async () => {
    expect(await decode("0x12345678")).toEqual({ source: "none", selector: "0x12345678" });
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ result: { function: { "0x12345678": [{ name: "doThing(uint256)" }] } } })));
    vi.stubGlobal("fetch", fetchMock);
    expect(await decode("0x12345678", true)).toMatchObject({ source: "signature-db", signature: "doThing(uint256)" });
  });

  test("signature database answers that don't look like a signature are ignored", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ result: { function: { "0x12345678": [{ name: "<script>" }] } } }))));
    expect(await decode("0x12345678", true)).toEqual({ source: "none", selector: "0x12345678" });
  });

  afterEach(() => vi.unstubAllGlobals());
});

describe("analyze + input validation", () => {
  test("full report for a batch hiding a control change", async () => {
    const c = cases(A).find((x) => x.name === "MultiSend hiding changeThreshold")!;
    const r = await analyze({ ...c.call, nonce: 7 }, { ...ctx, chainId: 11155111 });
    expect(r.risk).toBe("HIGH");
    expect(r.operation).toBe("DELEGATECALL");
    expect(r.decoded).toMatchObject({ name: "multiSend" });
    expect(r.batch?.map((b) => b.decoded.source === "local" && b.decoded.name)).toEqual(["transfer", "changeThreshold"]);
    expect(r.safeTxHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(JSON.parse(JSON.stringify(r))).toEqual(r); // plain JSON, no bigints
  });

  test.each([
    [{ to: "0xnope", nonce: 0 }, /to: not an address/],
    [{ to: A.bob, nonce: -1 }, /nonce/],
    [{ to: A.bob, nonce: 0, operation: 2 }, /operation/],
    [{ to: A.bob, nonce: 0, data: "0xabc" }, /data/],
    [{ to: A.bob, nonce: 0, value: "1e18" }, /value/],
    [{ to: A.bob }, /nonce/],
  ])("rejects bad tx %#", (tx, err) => {
    expect(() => parseSafeTx(tx)).toThrow(err);
  });

  test("rejects bad context", () => {
    expect(() => parseContext({ chainId: 1, safe: "nope" })).toThrow(/safe/);
    expect(() => parseContext({ chainId: 1, safe: A.safe, trustedDelegates: "x" })).toThrow(/array/);
  });

  test("multiSendOf helper builds what parseMultiSend reads back", () => {
    const data = multiSendOf([{ to: A.bob, value: 1n, data: "0xabcd", operation: 0 }]);
    const inner = decodeLocal(data)!;
    expect(inner.source === "local" && parseMultiSend(inner.args.transactions as `0x${string}`)).toEqual([
      { to: A.bob, value: 1n, data: "0xabcd", operation: 0 },
    ]);
  });
});
