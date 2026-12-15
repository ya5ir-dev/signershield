// The v1 rulebook, mirroring SignerShieldGuard.isHighRisk(), plus plain-English reasons.
// Any HIGH verdict here should be a tx the on-chain guard delays; parity.test.ts checks that.
import { hexToBigInt, isAddressEqual, maxUint256, size, slice, zeroAddress, type Address, type Hex } from "viem";
import { ADMIN_SELECTORS, APPROVE, MULTI_SEND } from "./abis";
import { decodeLocal, multiSendBatch, parseMultiSend, type Call } from "./decode";
import type { SafeTx } from "./safeTx";

export type RiskContext = {
  safe: Address;
  guard?: Address; // the SignerShield guard attached to the Safe, if any
  trustedDelegates?: Address[];
  trustedSpenders?: Address[];
};

export type Risk = { level: "HIGH" | "LOW"; reasons: string[] };

const short = (a: Address) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const has = (list: Address[] | undefined, a: Address) => !!list?.some((x) => isAddressEqual(x, a));

export function assessRisk(tx: SafeTx, ctx: RiskContext): Risk {
  const reasons: string[] = [];
  if (tx.gasPrice !== 0n) {
    reasons.push(
      `Pays a gas refund (gasPrice ${tx.gasPrice}) to ${short(tx.refundReceiver)}: refunds can quietly move funds, and SignerShield rejects them outright.`,
    );
  }
  reasons.push(...assessCall(tx, ctx));
  return { level: reasons.length ? "HIGH" : "LOW", reasons };
}

/** Reasons this single call is high risk; empty array = low risk. */
export function assessCall(call: Call, ctx: RiskContext): string[] {
  if (call.operation === 1) return assessDelegatecall(call, ctx);
  if (call.operation !== 0) return [`Uses an invalid operation type (${call.operation}): the transaction cannot run safely.`];

  const hasData = size(call.data) > 0;
  if (isAddressEqual(call.to, ctx.safe) && hasData) return [describeSelfCall(call.data)];
  if (ctx.guard && isAddressEqual(call.to, ctx.guard) && hasData) {
    const d = decodeLocal(call.data);
    const what = d ? `${d.name}(${Object.values(d.args).join(", ")})` : "an unknown function";
    return [`Changes SignerShield's own settings (${what}): allowlist changes must wait out the delay.`];
  }
  if (size(call.data) < 4) return [];

  const selector = slice(call.data, 0, 4);
  if (ADMIN_SELECTORS.has(selector)) {
    const d = decodeLocal(call.data);
    const name = d?.name ?? selector;
    const target = d && Object.values(d.args).find((v) => /^0x[0-9a-fA-F]{40}$/.test(v));
    return [
      `Calls ${name} on ${short(call.to)}${target ? ` (new address ${short(target as Address)})` : ""}: this changes who controls that contract or what code it runs.`,
    ];
  }
  if (selector === APPROVE && size(call.data) >= 68) {
    const spenderWord = hexToBigInt(slice(call.data, 4, 36));
    if (spenderWord >= 2n ** 160n) return ["Malformed approve(): the spender address is invalid."]; // guard reverts too
    const spender = `0x${spenderWord.toString(16).padStart(40, "0")}` as Address;
    const amount = hexToBigInt(slice(call.data, 36, 68));
    if (amount === maxUint256 && !has(ctx.trustedSpenders, spender)) {
      return [`Gives ${short(spender)} UNLIMITED allowance on token ${short(call.to)}: that address could take every token of this kind from the Safe, now or later.`];
    }
  }
  return [];
}

function assessDelegatecall(call: Call, ctx: RiskContext): string[] {
  if (!has(ctx.trustedDelegates, call.to)) {
    return [
      `DELEGATECALLs an unknown contract (${short(call.to)}): it runs that contract's code inside your Safe and can replace your wallet's code or move all its funds.`,
    ];
  }
  if (size(call.data) < 4 || slice(call.data, 0, 4) !== MULTI_SEND) return [];
  let calls: Call[];
  try {
    const batch = multiSendBatch(call.data);
    if (!batch) throw new Error("bad multiSend arguments");
    calls = parseMultiSend(batch);
  } catch {
    return ["MultiSend batch could not be decoded: SignerShield blocks batches it cannot fully read."];
  }
  return calls.flatMap((c, i) => assessCall(c, ctx).map((r) => `Batch item ${i + 1}: ${r}`));
}

function describeSelfCall(data: Hex): string {
  const d = decodeLocal(data);
  const a = d?.args ?? {};
  switch (d?.name) {
    case "addOwnerWithThreshold":
      return `Adds a new owner ${short(a.owner as Address)} and sets the approval threshold to ${a.threshold}.`;
    case "removeOwner":
      return `Removes owner ${short(a.owner as Address)} and sets the approval threshold to ${a.threshold}.`;
    case "swapOwner":
      return `Replaces owner ${short(a.oldOwner as Address)} with ${short(a.newOwner as Address)}.`;
    case "changeThreshold":
      return `Changes how many owner approvals are needed to ${a.threshold}.`;
    case "enableModule":
      return `Enables module ${short(a.module as Address)}: modules can move funds WITHOUT owner signatures and are not checked by SignerShield.`;
    case "disableModule":
      return `Disables module ${short(a.module as Address)}.`;
    case "setGuard":
      return isAddressEqual(a.guard as Address, zeroAddress)
        ? "REMOVES the transaction guard: SignerShield would stop protecting this Safe."
        : `Replaces the transaction guard with ${short(a.guard as Address)}: SignerShield would stop protecting this Safe.`;
    case "setFallbackHandler":
      return `Changes the fallback handler to ${short(a.handler as Address)}: it handles any call the Safe doesn't recognise.`;
    default:
      return `Calls the Safe itself (${d?.name ?? slice(data, 0, 4)}): this can change the wallet's own settings.`;
  }
}
