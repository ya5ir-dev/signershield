import Link from "next/link";
import { Suspense } from "react";
import { Card, Loading, TxDetail } from "@/components/sections";

export default function TxPage({ params }: PageProps<"/tx/[id]">) {
  return (
    <>
      <Link href="/" className="text-sm text-zinc-400 hover:text-zinc-100">← Back to queue</Link>
      <Suspense fallback={<Card title="Transaction"><Loading what="transaction" /></Card>}>
        <TxDetail params={params} />
      </Suspense>
    </>
  );
}
