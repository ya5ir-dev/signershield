"use client";
import { useEffect, useState } from "react";

/** Counts down to `readyAt` (chain seconds). `now` is the chain time when the page was rendered. */
export function Countdown({ readyAt, now }: { readyAt: string; now: string }) {
  const [left, setLeft] = useState(Number(readyAt) - Number(now));
  useEffect(() => {
    const start = Date.now();
    const initial = Number(readyAt) - Number(now);
    const t = setInterval(() => setLeft(initial - Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(t);
  }, [readyAt, now]);

  if (left <= 0) return <span className="font-semibold text-amber-300">Delay over: can execute now</span>;
  const h = Math.floor(left / 3600), m = Math.floor((left % 3600) / 60), s = left % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    <span className="font-mono text-lg font-semibold tabular-nums text-cyan-300" aria-label={`${left} seconds left`}>
      {h > 0 && `${h}:`}{pad(m)}:{pad(s)}
    </span>
  );
}
