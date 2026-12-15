// Server-only: builds the dashboard config from env vars. SAFE_API_KEY never reaches the browser.
import type { DashboardConfig } from "@signershield/backend";
import { createPublicClient, getAddress, http, isAddress, type Address, type PublicClient } from "viem";
import { CHAIN } from "./chain";

const list = (name: string): Address[] =>
  (process.env[name] ?? "").split(",").map((s) => s.trim()).filter(Boolean).map((s) => {
    if (!isAddress(s)) throw new Error(`${name}: "${s}" is not an address`);
    return getAddress(s);
  });

export type Setup = { client: PublicClient; cfg: DashboardConfig };

/** Throws a readable error if something required is missing. */
export function setup(): Setup {
  const safe = process.env.SAFE_ADDRESS?.trim();
  if (!safe || !isAddress(safe)) throw new Error("SAFE_ADDRESS is missing or invalid in web/.env.local");
  const rpc = process.env.RPC_URL || process.env.NEXT_PUBLIC_RPC_URL;
  if (!rpc) throw new Error("RPC_URL is missing in web/.env.local");
  const fromBlock = process.env.SCHEDULE_FROM_BLOCK?.trim();
  if (fromBlock && !/^\d+$/.test(fromBlock)) throw new Error("SCHEDULE_FROM_BLOCK must be a block number");
  return {
    client: createPublicClient({ chain: CHAIN, transport: http(rpc) }) as PublicClient,
    cfg: {
      chainId: CHAIN.id,
      safe: getAddress(safe),
      safeApiKey: process.env.SAFE_API_KEY?.trim() || undefined,
      serviceUrl: process.env.SAFE_SERVICE_URL?.trim() || undefined,
      trustedDelegates: list("TRUSTED_DELEGATES"),
      trustedSpenders: list("TRUSTED_SPENDERS"),
      watched: list("WATCHED_CONTRACTS"),
      scheduleFromBlock: fromBlock ? BigInt(fromBlock) : undefined,
    },
  };
}
