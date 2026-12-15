import { Suspense } from "react";
import { Card, Loading, Overview, PauseReadiness, Queue } from "@/components/sections";

export default function Home() {
  return (
    <>
      <Suspense fallback={<Card title="Safe"><Loading what="Safe" /></Card>}>
        <Overview />
      </Suspense>
      <Suspense fallback={<Card title="Queue"><Loading what="queue" /></Card>}>
        <Queue />
      </Suspense>
      <Suspense fallback={<Card title="Pause readiness"><Loading what="watched contracts" /></Card>}>
        <PauseReadiness />
      </Suspense>
    </>
  );
}
