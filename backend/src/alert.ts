// Formats a Report (+ what the chain says about it) as a Telegram HTML message.
import type { Report } from "./analyze";
import type { Decoded } from "./decode";

/** What the on-chain guard says about this tx (null = no SignerShield guard attached). */
export type GuardStatus = null | {
  willDelay: boolean;
  readyAt: bigint; // 0 = not scheduled
  vetoed: boolean;
  now: bigint; // latest block timestamp
};

export type AlertInput = {
  report: Report;
  serviceHash: string; // safeTxHash as claimed by the Safe Transaction Service
  confirmations: number;
  confirmationsRequired: number;
  guard: GuardStatus;
  network: string;
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

function describe(d: Decoded): string {
  if (d.source === "local") return `${d.name}(${Object.entries(d.args).map(([k, v]) => `${k}=${v.length > 42 ? short(v) : v}`).join(", ")})`;
  if (d.source === "signature-db") return `${d.signature} (unverified name)`;
  return d.selector ? `unknown function ${d.selector}` : "plain ETH transfer";
}

function guardLine(g: GuardStatus, high: boolean): string {
  if (!g) return high ? "🚨 <b>No SignerShield guard attached</b>: nothing stops this once enough owners sign." : "Guard: none attached.";
  if (!g.willDelay) return "Guard: low risk, executes instantly.";
  if (g.vetoed) return "🛑 Guard: <b>VETOED</b>. This transaction can never execute.";
  if (g.readyAt === 0n) return "⏳ Guard: will <b>BLOCK</b> it until an owner schedules it and the delay passes. Any owner can veto.";
  if (g.now < g.readyAt) {
    const mins = Number((g.readyAt - g.now + 59n) / 60n);
    return `⏳ Guard: scheduled, executable in ~${mins} min. <b>Veto now if this is not expected.</b>`;
  }
  return "⚠️ Guard: scheduled and the delay has passed: it can execute now.";
}

export function formatAlert(a: AlertInput): string {
  const r = a.report;
  const high = r.risk === "HIGH";
  const hashOk = a.serviceHash.toLowerCase() === r.safeTxHash.toLowerCase();
  const lines = [
    high ? "⚠️ <b>HIGH RISK transaction pending</b>" : "✅ <b>Low-risk transaction pending</b>",
    `Safe ${esc(short(r.safe))} on ${esc(a.network)} · nonce ${r.nonce} · ${a.confirmations}/${a.confirmationsRequired} signatures`,
    "",
    `<b>What it does:</b> ${esc(describe(r.decoded))}`,
    `${r.operation} to <code>${esc(r.to)}</code>${r.value !== "0" ? `, value ${esc(r.value)} wei` : ""}`,
  ];
  if (r.batch) {
    lines.push(`Batch of ${r.batch.length}:`);
    r.batch.forEach((b, i) => lines.push(`  ${i + 1}. ${esc(b.operation)} ${esc(short(b.to))}: ${esc(describe(b.decoded))}`));
  }
  if (r.reasons.length) lines.push("", ...r.reasons.map((x) => `• ${esc(x)}`));
  lines.push("", guardLine(a.guard, high), "");
  lines.push(`🔑 <b>Hash check:</b> <code>${esc(r.safeTxHash)}</code>`);
  lines.push(
    hashOk
      ? "Computed independently by SignerShield. Your hardware wallet must show this exact hash, or don't sign."
      : `🚨 <b>HASH MISMATCH</b>: the Safe service reports <code>${esc(a.serviceHash)}</code>. The transaction data and its hash disagree. Do NOT sign.`,
  );
  return lines.join("\n");
}
