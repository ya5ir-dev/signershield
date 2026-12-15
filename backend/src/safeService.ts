// Safe Transaction Service client: where owners' proposed-but-not-executed transactions live.
// Its responses are untrusted input: every field is validated, and we recompute the hash ourselves.
import { getAddress, isAddress, isHex, type Address } from "viem";

export const SERVICE_URLS: Record<number, string> = {
  1: "https://api.safe.global/tx-service/eth",
  11155111: "https://api.safe.global/tx-service/sep",
};

export type PendingTx = {
  tx: Record<string, unknown>; // fed to parseSafeTx, which validates every field
  serviceHash: string;
  confirmations: number;
  confirmationsRequired: number;
};

/** Pending (not executed) multisig txs with nonce >= fromNonce, oldest first. */
export async function fetchPending(
  chainId: number,
  apiKey: string,
  safe: Address,
  fromNonce: bigint,
  fetchFn: typeof fetch = fetch,
  base: string | undefined = SERVICE_URLS[chainId], // override for a self-hosted service
): Promise<PendingTx[]> {
  if (!base) throw new Error(`no Safe Transaction Service URL for chain ${chainId}`);
  const url = `${base}/api/v2/safes/${getAddress(safe)}/multisig-transactions/?executed=false&nonce__gte=${fromNonce}&ordering=nonce&limit=50`;
  const res = await fetchFn(url, {
    headers: { Accept: "application/json", Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Safe Transaction Service: HTTP ${res.status}`);
  const body = (await res.json()) as { results?: unknown };
  if (!Array.isArray(body.results)) throw new Error("Safe Transaction Service: unexpected response");

  return body.results.map((r: any): PendingTx => {
    if (typeof r?.safe !== "string" || !isAddress(r.safe) || getAddress(r.safe) !== getAddress(safe)) {
      throw new Error("Safe Transaction Service: tx for a different Safe");
    }
    if (typeof r.safeTxHash !== "string" || !isHex(r.safeTxHash) || r.safeTxHash.length !== 66) {
      throw new Error("Safe Transaction Service: bad safeTxHash");
    }
    return {
      tx: {
        to: r.to, value: r.value, data: r.data ?? "0x", operation: r.operation, nonce: r.nonce,
        safeTxGas: r.safeTxGas, baseGas: r.baseGas, gasPrice: r.gasPrice,
        gasToken: r.gasToken ?? undefined, refundReceiver: r.refundReceiver ?? undefined,
      },
      serviceHash: r.safeTxHash,
      confirmations: Array.isArray(r.confirmations) ? r.confirmations.length : 0,
      confirmationsRequired: Number.isSafeInteger(r.confirmationsRequired) ? r.confirmationsRequired : 0,
    };
  });
}
