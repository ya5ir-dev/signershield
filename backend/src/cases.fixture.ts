// Shared test cases: risk.test.ts checks our verdicts and wording; parity.test.ts checks the
// on-chain guard reaches the same verdict for every one of them.
import { encodeFunctionData, encodePacked, maxUint256, parseEther, size, zeroAddress, type Address, type Hex } from "viem";
import { ADMIN_ABI, ERC20_ABI, GUARD_ABI, MULTISEND_ABI, SAFE_ABI } from "./abis";
import type { Call } from "./decode";

export type Addrs = { safe: Address; guard: Address; token: Address; bob: Address; spender: Address; multiSend: Address; unknown: Address };
export type Case = { name: string; call: Call; high: boolean; reason?: RegExp };

const fn = (abi: any, functionName: string, args: unknown[]) => encodeFunctionData({ abi, functionName, args } as any) as Hex;
const call = (to: Address, data: Hex = "0x", operation = 0, value = 0n): Call => ({ to, data, operation, value });
const packed = (c: Call) => encodePacked(["uint8", "address", "uint256", "uint256", "bytes"], [c.operation, c.to, c.value, BigInt(size(c.data)), c.data]);
/** multiSend(bytes) calldata for these calls, optionally followed by raw (e.g. garbage) bytes. */
export const multiSendOf = (calls: Call[], raw: Hex = "0x"): Hex =>
  fn(MULTISEND_ABI, "multiSend", ["0x" + calls.map((c) => packed(c).slice(2)).join("") + raw.slice(2)]);

// The real Bybit attack (Feb 21 2025): a DELEGATECALL to 0x9622…7242 with transfer(0xbDd0…9516, 0).
// The "transfer" overwrote the Safe's masterCopy with the attacker's contract.
export const BYBIT = {
  to: "0x96221423681A6d52E184D440a8eFCEbB105C7242" as Address,
  data: "0xa9059cbb000000000000000000000000bdd077f651ebe7f7b3ce16fe5f2b025be29695160000000000000000000000000000000000000000000000000000000000000000" as Hex,
};

export function cases(a: Addrs): Case[] {
  const self = (name: string, args: unknown[], reason: RegExp): Case => ({
    name: `Safe.${name}`, call: call(a.safe, fn(SAFE_ABI, name, args)), high: true, reason,
  });
  const admin = (name: string, args: unknown[]): Case => ({
    name: `admin ${name}`, call: call(a.token, fn(ADMIN_ABI, name, args)), high: true, reason: new RegExp(`Calls ${name} on`),
  });
  const transfer = call(a.token, fn(ERC20_ABI, "transfer", [a.bob, 5n]));
  const changeThreshold = call(a.safe, fn(SAFE_ABI, "changeThreshold", [1n]));
  return [
    // ---- LOW: must pass instantly
    { name: "ETH transfer", call: call(a.bob, "0x", 0, parseEther("1")), high: false },
    { name: "ERC-20 transfer", call: transfer, high: false },
    { name: "ERC-20 transferFrom", call: call(a.token, fn(ERC20_ABI, "transferFrom", [a.safe, a.bob, 5n])), high: false },
    { name: "finite approve", call: call(a.token, fn(ERC20_ABI, "approve", [a.bob, 100n])), high: false },
    { name: "unlimited approve to trusted spender", call: call(a.token, fn(ERC20_ABI, "approve", [a.spender, maxUint256])), high: false },
    { name: "ETH sent to the Safe itself", call: call(a.safe, "0x", 0, 1n), high: false },
    { name: "short calldata", call: call(a.token, "0x1234"), high: false },
    { name: "MultiSend of transfers", call: call(a.multiSend, multiSendOf([call(a.bob, "0x", 0, 1n), transfer]), 1), high: false },
    { name: "trusted delegate, not multiSend", call: call(a.multiSend, "0xdeadbeef", 1), high: false },

    // ---- HIGH: must be delayed
    { name: "real Bybit calldata", call: call(BYBIT.to, BYBIT.data, 1), high: true, reason: /DELEGATECALLs an unknown contract/ },
    { name: "delegatecall to unknown", call: call(a.unknown, "0x", 1), high: true, reason: /replace your wallet's code/ },
    self("addOwnerWithThreshold", [a.bob, 2n], /Adds a new owner .* threshold to 2/),
    self("removeOwner", [a.bob, a.spender, 1n], /Removes owner/),
    self("swapOwner", [a.bob, a.spender, a.unknown], /Replaces owner/),
    self("changeThreshold", [1n], /approvals are needed to 1/),
    self("enableModule", [a.unknown], /WITHOUT owner signatures/),
    self("disableModule", [a.bob, a.unknown], /Disables module/),
    self("setGuard", [zeroAddress], /REMOVES the transaction guard/),
    self("setFallbackHandler", [a.unknown], /fallback handler/),
    { name: "Safe.setGuard(other)", call: call(a.safe, fn(SAFE_ABI, "setGuard", [a.unknown])), high: true, reason: /Replaces the transaction guard/ },
    { name: "unknown Safe self-call", call: call(a.safe, "0x12345678"), high: true, reason: /Calls the Safe itself/ },
    { name: "guard allowlist change", call: call(a.guard, fn(GUARD_ABI, "setTrustedDelegate", [a.unknown, true])), high: true, reason: /SignerShield's own settings/ },
    admin("upgradeTo", [a.unknown]),
    admin("upgradeToAndCall", [a.unknown, "0x"]),
    admin("transferOwnership", [a.bob]),
    admin("grantRole", [`0x${"00".repeat(32)}`, a.bob]),
    admin("setImplementation", [a.unknown]),
    admin("changeAdmin", [a.bob]),
    { name: "unlimited approve to unknown", call: call(a.token, fn(ERC20_ABI, "approve", [a.bob, maxUint256])), high: true, reason: /UNLIMITED allowance/ },
    { name: "MultiSend hiding changeThreshold", call: call(a.multiSend, multiSendOf([transfer, changeThreshold]), 1), high: true, reason: /^Batch item 2: Changes how many/ },
    { name: "MultiSend with nested delegatecall", call: call(a.multiSend, multiSendOf([call(a.unknown, "0x", 1)]), 1), high: true, reason: /^Batch item 1: DELEGATECALLs/ },
    { name: "MultiSend truncated", call: call(a.multiSend, multiSendOf([transfer], "0x00ffff"), 1), high: true, reason: /could not be decoded/ },
  ];
}
