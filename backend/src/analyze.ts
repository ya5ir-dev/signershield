// One entry point: Safe tx in, JSON report out (decoded call, risk, reasons, local safeTxHash).
import { getAddress, isAddress, type Address } from "viem";
import { decode, multiSendBatch, parseMultiSend, type Decoded } from "./decode";
import { assessRisk, type RiskContext } from "./risk";
import { parseSafeTx, safeTxHash } from "./safeTx";

export type AnalyzeContext = RiskContext & { chainId: number };

export type Report = {
  safe: Address;
  chainId: number;
  nonce: string;
  safeTxHash: string;
  to: Address;
  value: string;
  operation: "CALL" | "DELEGATECALL";
  decoded: Decoded;
  batch?: { to: Address; value: string; operation: string; decoded: Decoded }[];
  risk: "HIGH" | "LOW";
  reasons: string[];
};

export async function analyze(input: unknown, ctx: AnalyzeContext, opts = { online: false }): Promise<Report> {
  if (!Number.isSafeInteger(ctx.chainId) || ctx.chainId <= 0) throw new Error("chainId: must be a positive integer");
  const tx = parseSafeTx(input);
  const { level, reasons } = assessRisk(tx, ctx);

  let batch: Report["batch"];
  const packed = tx.operation === 1 ? multiSendBatch(tx.data) : null;
  if (packed) {
    try {
      batch = await Promise.all(
        parseMultiSend(packed).map(async (c) => ({
          to: c.to,
          value: c.value.toString(),
          operation: c.operation === 0 ? "CALL" : c.operation === 1 ? "DELEGATECALL" : `INVALID(${c.operation})`,
          decoded: await decode(c.data, opts.online),
        })),
      );
    } catch {
      // malformed batch: already reported as HIGH by assessRisk
    }
  }

  return {
    safe: ctx.safe,
    chainId: ctx.chainId,
    nonce: tx.nonce.toString(),
    safeTxHash: safeTxHash(tx, ctx.safe, ctx.chainId),
    to: tx.to,
    value: tx.value.toString(),
    operation: tx.operation === 0 ? "CALL" : "DELEGATECALL",
    decoded: await decode(tx.data, opts.online),
    batch,
    risk: level,
    reasons,
  };
}

/** Validates the context part of untrusted JSON input. */
export function parseContext(input: Record<string, unknown>): AnalyzeContext {
  const one = (v: unknown, f: string) => {
    if (typeof v !== "string" || !isAddress(v, { strict: false })) throw new Error(`${f}: not an address`);
    return getAddress(v);
  };
  const list = (v: unknown, f: string) => {
    if (v === undefined) return [];
    if (!Array.isArray(v)) throw new Error(`${f}: must be an array of addresses`);
    return v.map((x, i) => one(x, `${f}[${i}]`));
  };
  return {
    chainId: Number(input.chainId),
    safe: one(input.safe, "safe"),
    guard: input.guard === undefined ? undefined : one(input.guard, "guard"),
    trustedDelegates: list(input.trustedDelegates, "trustedDelegates"),
    trustedSpenders: list(input.trustedSpenders, "trustedSpenders"),
  };
}
