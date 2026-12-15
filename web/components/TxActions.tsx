"use client";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { isAddressEqual, type Address, type Hex } from "viem";
import { useWaitForTransactionReceipt, useWriteContract, type BaseError } from "wagmi";
import { CHAIN, GUARD_WRITE_ABI } from "@/lib/chain";
import { useActingAccount } from "./Wallet";

type Props = {
  guard: Address;
  id: Hex;
  owners: Address[];
  tx: { to: Address; value: string; data: Hex; operation: number; nonce: string };
  canSchedule: boolean;
  canVeto: boolean;
};

/** Schedule / Veto buttons. Only a current Safe owner can use them (the guard checks this on-chain too). */
export function TxActions({ guard, id, owners, tx, canSchedule, canVeto }: Props) {
  const router = useRouter();
  const account = useActingAccount();
  const write = useWriteContract();
  const receipt = useWaitForTransactionReceipt({ hash: write.data });
  useEffect(() => {
    if (receipt.isSuccess) router.refresh();
  }, [receipt.isSuccess, router]);

  if (!canSchedule && !canVeto) return null;
  if (!account) return <p className="text-sm text-zinc-400">Connect an owner wallet to schedule or veto.</p>;
  if (!owners.some((o) => isAddressEqual(o, account))) {
    return <p className="text-sm text-zinc-400">The connected wallet is not an owner of this Safe.</p>;
  }

  const busy = write.isPending || receipt.isLoading;
  const send = (functionName: "schedule" | "veto") =>
    write.mutate({
      address: guard, abi: GUARD_WRITE_ABI, chainId: CHAIN.id, account, functionName,
      args: functionName === "veto"
        ? [id]
        : [tx.to, BigInt(tx.value), tx.data, tx.operation, BigInt(tx.nonce)],
    } as Parameters<typeof write.mutate>[0]);

  return (
    <div className="flex flex-wrap items-center gap-3">
      {canSchedule && (
        <button
          disabled={busy}
          onClick={() => send("schedule")}
          className="rounded-md border border-cyan-500/60 px-4 py-2 text-sm font-semibold text-cyan-200 hover:bg-cyan-500/10 disabled:opacity-50"
        >
          Schedule (start the delay)
        </button>
      )}
      {canVeto && (
        <button
          disabled={busy}
          onClick={() => {
            if (window.confirm("Veto this transaction? This is permanent: it can never execute at this nonce.")) send("veto");
          }}
          className="rounded-md bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-500 disabled:opacity-50"
        >
          Veto
        </button>
      )}
      {busy && <span className="text-sm text-zinc-400">Waiting for confirmation…</span>}
      {write.error && <span className="text-sm text-red-400">{(write.error as BaseError).shortMessage ?? write.error.message}</span>}
    </div>
  );
}
