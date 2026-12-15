// Server components: each loads its own data at request time (wrap in <Suspense>).
import { getPauseReadiness, getQueue, getSafeOverview, type QueueItem } from "@signershield/backend";
import Link from "next/link";
import { connection } from "next/server";
import type { ReactNode } from "react";
import { formatEther, type Address, type Hex } from "viem";
import { CHAIN, short } from "@/lib/chain";
import { setup } from "@/lib/server";
import { Countdown } from "./Countdown";
import { TxActions } from "./TxActions";

export function Card({ title, children, right }: { title: string; children: ReactNode; right?: ReactNode }) {
  return (
    <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
      <div className="mb-4 flex items-center justify-between gap-4">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-zinc-400">{title}</h2>
        {right}
      </div>
      {children}
    </section>
  );
}

export function Problem({ error }: { error: unknown }) {
  return (
    <div role="alert" className="rounded-lg border border-red-500/40 bg-red-950/40 p-4 text-sm text-red-200">
      <p className="font-semibold">Can&apos;t load this.</p>
      <p className="mt-1 font-mono break-all">{error instanceof Error ? error.message.split("\n")[0] : String(error)}</p>
    </div>
  );
}

export const Loading = ({ what }: { what: string }) => <p className="animate-pulse text-sm text-zinc-500">Loading {what}…</p>;

async function load<T>(fn: (s: ReturnType<typeof setup>) => Promise<T>): Promise<{ data: T } | { error: unknown }> {
  await connection(); // fresh chain data on every request
  try {
    return { data: await fn(setup()) };
  } catch (error) {
    return { error };
  }
}

const Mono = ({ children }: { children: ReactNode }) => <span className="font-mono text-zinc-200">{children}</span>;

export async function Overview() {
  const r = await load(({ client, cfg }) => getSafeOverview(client, cfg.safe));
  if ("error" in r) return <Card title="Safe"><Problem error={r.error} /></Card>;
  const o = r.data;
  return (
    <Card title="Safe">
      <dl className="grid gap-4 sm:grid-cols-4">
        <div className="sm:col-span-2">
          <dt className="text-xs text-zinc-500">Address ({CHAIN.name})</dt>
          <dd className="font-mono text-sm break-all text-zinc-100">{o.safe}</dd>
        </div>
        <div>
          <dt className="text-xs text-zinc-500">Approvals needed</dt>
          <dd className="text-2xl font-semibold">{o.threshold} <span className="text-base text-zinc-500">of {o.owners.length}</span></dd>
        </div>
        <div>
          <dt className="text-xs text-zinc-500">Balance · next nonce</dt>
          <dd className="text-lg font-semibold">{formatEther(BigInt(o.balanceWei))} ETH · {o.nonce}</dd>
        </div>
        <div className="sm:col-span-2">
          <dt className="text-xs text-zinc-500">Owners</dt>
          <dd className="mt-1 flex flex-wrap gap-2">
            {o.owners.map((a) => <span key={a} className="rounded bg-zinc-800 px-2 py-0.5 font-mono text-xs">{short(a)}</span>)}
          </dd>
        </div>
        <div className="sm:col-span-2">
          <dt className="text-xs text-zinc-500">Protection</dt>
          <dd className="mt-1">
            {o.isSignerShield ? (
              <span className="rounded-md bg-emerald-500/15 px-2 py-1 text-sm font-semibold text-emerald-300">
                🛡 SignerShield active · {Math.round(o.guardDelaySeconds! / 60)} min delay on high-risk txs
              </span>
            ) : o.guard ? (
              <span className="rounded-md bg-amber-500/15 px-2 py-1 text-sm font-semibold text-amber-300">Unknown guard {short(o.guard)}</span>
            ) : (
              <span className="rounded-md bg-red-500/15 px-2 py-1 text-sm font-semibold text-red-300">⚠ No guard: high-risk txs execute instantly</span>
            )}
          </dd>
        </div>
      </dl>
    </Card>
  );
}

export function RiskBadge({ risk }: { risk: "HIGH" | "LOW" }) {
  return risk === "HIGH"
    ? <span className="rounded bg-red-500/20 px-2 py-0.5 text-xs font-bold tracking-wide text-red-300">HIGH RISK</span>
    : <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-xs font-bold tracking-wide text-emerald-300">LOW</span>;
}

export function Status({ item }: { item: QueueItem }) {
  const g = item.guard;
  if (!g) return <span className="text-sm text-zinc-400">No guard</span>;
  if (!g.willDelay) return <span className="text-sm text-emerald-300">Executes instantly</span>;
  if (g.vetoed) return <span className="font-semibold text-red-300">⛔ Vetoed: can never execute</span>;
  if (g.readyAt === "0") return <span className="text-sm text-amber-300">Blocked until scheduled</span>;
  return <Countdown readyAt={g.readyAt} now={g.now} />;
}

export function summary(item: QueueItem): string {
  const d = item.report.decoded;
  const what = d.source === "local" ? `${d.name}(…)` : d.source === "signature-db" ? d.signature : d.selector ?? "ETH transfer";
  return `${item.report.operation === "DELEGATECALL" ? "DELEGATECALL " : ""}${what} → ${short(item.tx.to)}`;
}

export async function Queue() {
  const r = await load(async ({ client, cfg }) => ({
    queue: await getQueue(client, cfg),
    overview: await getSafeOverview(client, cfg.safe),
    serviceOn: !!cfg.safeApiKey,
  }));
  if ("error" in r) return <Card title="Queue"><Problem error={r.error} /></Card>;
  const { queue, overview, serviceOn } = r.data;
  return (
    <Card
      title="Queue"
      right={<span className="text-xs text-zinc-500">{serviceOn ? "Safe service + on-chain schedules" : "On-chain schedules only (no SAFE_API_KEY)"}</span>}
    >
      {queue.length === 0 ? (
        <p className="text-sm text-zinc-400">Nothing pending or scheduled.</p>
      ) : (
        <ul className="divide-y divide-zinc-800">
          {queue.map((item) => (
            <li key={item.id} className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0 lg:flex-row lg:items-center">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <RiskBadge risk={item.report.risk} />
                  <span className="text-xs text-zinc-500">nonce {item.tx.nonce}</span>
                  {item.inService && item.confirmations !== null && (
                    <span className="text-xs text-zinc-500">· {item.confirmations}/{item.confirmationsRequired} signatures</span>
                  )}
                </div>
                <Link href={`/tx/${item.id}`} className="mt-1 block font-mono text-sm text-zinc-100 hover:text-cyan-300 hover:underline">
                  {summary(item)}
                </Link>
                {item.report.reasons[0] && <p className="mt-1 text-sm text-zinc-400">{item.report.reasons[0]}</p>}
              </div>
              <div className="flex flex-col items-start gap-2 lg:items-end">
                <Status item={item} />
                {overview.guard && (
                  <TxActions
                    guard={overview.guard}
                    id={item.id as Hex}
                    owners={overview.owners}
                    tx={item.tx}
                    canSchedule={!!item.guard?.willDelay && item.guard.readyAt === "0" && !item.guard.vetoed}
                    canVeto={!!item.guard?.willDelay && !item.guard.vetoed}
                  />
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export async function PauseReadiness() {
  const r = await load(async ({ client, cfg }) => ({ reports: await getPauseReadiness(client, cfg.safe, cfg.watched) }));
  if ("error" in r) return <Card title="Pause readiness"><Problem error={r.error} /></Card>;
  const { reports } = r.data;
  return (
    <Card title="Pause readiness">
      {reports.length === 0 ? (
        <p className="text-sm text-zinc-400">No watched contracts. Add them to WATCHED_CONTRACTS.</p>
      ) : (
        <ul className="grid gap-3 md:grid-cols-3">
          {reports.map((p) => (
            <li key={p.address} className={`rounded-lg border p-3 ${p.warnings.length ? "border-amber-500/40 bg-amber-950/20" : "border-emerald-500/30 bg-emerald-950/20"}`}>
              <p className="font-mono text-sm">{short(p.address)}</p>
              <p className="mt-1 text-sm font-semibold">{p.warnings.length ? "⚠ Not ready" : "✓ Safe can pause"}</p>
              <ul className="mt-2 space-y-1 text-xs text-zinc-300">
                {p.warnings.length ? p.warnings.map((w) => <li key={w}>{w}</li>) : <li>Owner: this Safe · PAUSER_ROLE held</li>}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export async function TxDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const r = await load(async ({ client, cfg }) => ({
    item: (await getQueue(client, cfg)).find((i) => i.id.toLowerCase() === id.toLowerCase()),
    overview: await getSafeOverview(client, cfg.safe),
  }));
  if ("error" in r) return <Problem error={r.error} />;
  const { item, overview } = r.data;
  if (!item) return <Card title="Transaction"><p className="text-sm text-zinc-400">Not in the queue any more (executed, replaced, or never scheduled).</p></Card>;
  const rep = item.report;
  const d = rep.decoded;
  return (
    <div className="grid gap-6">
      <Card title="Transaction" right={<RiskBadge risk={rep.risk} />}>
        <p className="font-mono text-lg text-zinc-100">{summary(item)}</p>
        {rep.reasons.length > 0 && (
          <ul className="mt-4 space-y-2">
            {rep.reasons.map((x) => <li key={x} className="rounded-md border-l-4 border-red-500 bg-red-950/30 px-3 py-2 text-sm text-red-100">{x}</li>)}
          </ul>
        )}
        {rep.risk === "LOW" && <p className="mt-3 text-sm text-emerald-300">Low risk: nothing here changes who controls the Safe or what code it runs.</p>}
        <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <Status item={item} />
          {overview.guard && (
            <TxActions
              guard={overview.guard} id={item.id as Hex} owners={overview.owners} tx={item.tx}
              canSchedule={!!item.guard?.willDelay && item.guard.readyAt === "0" && !item.guard.vetoed}
              canVeto={!!item.guard?.willDelay && !item.guard.vetoed}
            />
          )}
        </div>
      </Card>

      <Card title="Decoded independently">
        <dl className="grid gap-3 text-sm sm:grid-cols-[10rem_1fr]">
          <dt className="text-zinc-500">Operation</dt><dd><Mono>{rep.operation}</Mono></dd>
          <dt className="text-zinc-500">To</dt><dd className="break-all"><Mono>{rep.to}</Mono></dd>
          <dt className="text-zinc-500">Value</dt><dd><Mono>{formatEther(BigInt(rep.value))} ETH</Mono></dd>
          <dt className="text-zinc-500">Function</dt>
          <dd>
            {d.source === "local" ? <Mono>{d.signature}</Mono> : d.source === "signature-db" ? <Mono>{d.signature} (unverified)</Mono> : <Mono>{d.selector ?? "none (plain transfer)"}</Mono>}
          </dd>
          {d.source === "local" && Object.entries(d.args).map(([k, v]) => (
            <div key={k} className="contents"><dt className="pl-4 text-zinc-500">{k}</dt><dd className="break-all"><Mono>{v}</Mono></dd></div>
          ))}
          {rep.batch && (
            <>
              <dt className="text-zinc-500">Batch</dt>
              <dd>
                <ol className="list-decimal space-y-1 pl-5">
                  {rep.batch.map((b, i) => (
                    <li key={i}><Mono>{b.operation} {short(b.to)} · {b.decoded.source === "local" ? b.decoded.name : b.decoded.source === "signature-db" ? b.decoded.signature : b.decoded.selector ?? "ETH transfer"}</Mono></li>
                  ))}
                </ol>
              </dd>
            </>
          )}
          <dt className="text-zinc-500">Nonce</dt><dd><Mono>{rep.nonce}</Mono></dd>
          <dt className="text-zinc-500">Scheduled by</dt><dd><Mono>{item.scheduledBy ? short(item.scheduledBy as Address) : "—"}</Mono></dd>
        </dl>
      </Card>

      <Card title="Hash check">
        <p className="font-mono text-sm break-all text-cyan-200">{rep.safeTxHash}</p>
        <p className="mt-2 text-sm text-zinc-400">Computed here with EIP-712, without trusting any wallet UI. Your hardware wallet must show exactly this hash when you sign. If it doesn&apos;t, stop.</p>
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer text-zinc-500">Raw calldata</summary>
          <p className="mt-2 font-mono text-xs break-all text-zinc-400">{item.tx.data}</p>
        </details>
      </Card>
    </div>
  );
}
