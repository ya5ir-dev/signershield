// Turns calldata into a function name + arguments, independently of any wallet UI.
import { decodeFunctionData, getAddress, hexToBigInt, slice, toFunctionSignature, type Address, type Hex } from "viem";
import { REGISTRY } from "./abis";
import type { Operation } from "./safeTx";

export type Decoded =
  | { source: "local"; name: string; signature: string; args: Record<string, string> }
  | { source: "signature-db"; signature: string; note: string }
  | { source: "none"; selector: Hex | null };

export type Call = { to: Address; value: bigint; data: Hex; operation: Operation | number };

/** Decodes with our own ABI registry only. Returns null if the selector is unknown or args don't fit. */
export function decodeLocal(data: Hex): Extract<Decoded, { source: "local" }> | null {
  if (data.length < 10) return null;
  const fn = REGISTRY.get(slice(data, 0, 4));
  if (!fn) return null;
  try {
    const { args = [] } = decodeFunctionData({ abi: [fn], data });
    const named: Record<string, string> = {};
    fn.inputs.forEach((p, i) => (named[p.name ?? `arg${i}`] = String(args[i])));
    return { source: "local", name: fn.name, signature: toFunctionSignature(fn), args: named };
  } catch {
    return null; // selector matches but arguments are malformed
  }
}

/** Local registry first; if `online`, falls back to public signature databases (name only, unverified). */
export async function decode(data: Hex, online = false): Promise<Decoded> {
  if (data.length < 10) return { source: "none", selector: null };
  const local = decodeLocal(data);
  if (local) return local;
  const selector = slice(data, 0, 4);
  if (online) {
    const signature = await lookupSignature(selector);
    if (signature) {
      return { source: "signature-db", signature, note: "from a public database: anyone can register names, treat as a hint" };
    }
  }
  return { source: "none", selector };
}

const SIGNATURE_RE = /^[A-Za-z_$][\w$]*\(.*\)$/;

/** openchain.xyz, then 4byte.directory. Never used for risk decisions, only for display. */
export async function lookupSignature(selector: Hex): Promise<string | null> {
  if (!/^0x[0-9a-f]{8}$/.test(selector)) return null;
  const sources: [string, (j: any) => unknown][] = [
    [
      `https://api.openchain.xyz/signature-database/v1/lookup?function=${selector}&filter=true`,
      (j) => j?.result?.function?.[selector]?.[0]?.name,
    ],
    [
      `https://www.4byte.directory/api/v1/signatures/?hex_signature=${selector}&ordering=created_at`,
      (j) => j?.results?.[0]?.text_signature,
    ],
  ];
  for (const [url, pick] of sources) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) continue;
      const sig = pick(await res.json());
      if (typeof sig === "string" && sig.length < 300 && SIGNATURE_RE.test(sig)) return sig;
    } catch {
      // network error or bad JSON: try the next source
    }
  }
  return null;
}

/**
 * Parses MultiSend's packed batch: [op:1][to:20][value:32][len:32][data:len] repeated.
 * Strict like the guard: throws on any entry that runs past the end.
 */
export function parseMultiSend(transactions: Hex): Call[] {
  const bytes = (transactions.length - 2) / 2;
  const at = (start: number, len: number) => {
    if (start + len > bytes) throw new Error("MultiSend batch is truncated");
    return slice(transactions, start, start + len);
  };
  const calls: Call[] = [];
  for (let i = 0; i < bytes; ) {
    const operation = Number(hexToBigInt(at(i, 1)));
    const to = getAddress(at(i + 1, 20));
    const value = hexToBigInt(at(i + 21, 32));
    const len = hexToBigInt(at(i + 53, 32));
    if (len > BigInt(bytes)) throw new Error("MultiSend batch is truncated");
    const data = len === 0n ? "0x" : at(i + 85, Number(len));
    calls.push({ operation, to, value, data });
    i += 85 + Number(len);
  }
  return calls;
}

/** Extracts the packed batch from multiSend(bytes) calldata, or null if it isn't one. */
export function multiSendBatch(data: Hex): Hex | null {
  const d = decodeLocal(data);
  return d?.name === "multiSend" ? (d.args.transactions as Hex) : null;
}
