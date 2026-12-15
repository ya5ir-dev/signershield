// A Safe transaction, validated, plus its EIP-712 hash computed locally.
// EIP-712 = Ethereum's standard for hashing structured data. The resulting "safeTxHash" is exactly what
// owners sign (and what a hardware wallet shows), so recomputing it independently lets a signer check
// that their device is signing the transaction we decoded, not something a compromised UI swapped in.
import { getAddress, hashTypedData, isAddress, isHex, zeroAddress, type Address, type Hex } from "viem";

export type Operation = 0 | 1; // 0 = CALL, 1 = DELEGATECALL

export type SafeTx = {
  to: Address;
  value: bigint;
  data: Hex;
  operation: Operation;
  safeTxGas: bigint;
  baseGas: bigint;
  gasPrice: bigint;
  gasToken: Address;
  refundReceiver: Address;
  nonce: bigint;
};

const UINT256_MAX = 2n ** 256n - 1n;

function addr(v: unknown, field: string, fallback?: Address): Address {
  if (v === undefined && fallback) return fallback;
  if (typeof v !== "string" || !isAddress(v, { strict: false })) throw new Error(`${field}: not an address`);
  return getAddress(v);
}

function uint(v: unknown, field: string, fallback?: bigint): bigint {
  if (v === undefined && fallback !== undefined) return fallback;
  let n: bigint;
  try {
    if (typeof v === "bigint") n = v;
    else if (typeof v === "number" && Number.isSafeInteger(v)) n = BigInt(v);
    else if (typeof v === "string" && /^(0x[0-9a-fA-F]+|\d+)$/.test(v)) n = BigInt(v);
    else throw 0;
  } catch {
    throw new Error(`${field}: not an unsigned integer`);
  }
  if (n < 0n || n > UINT256_MAX) throw new Error(`${field}: out of uint256 range`);
  return n;
}

/** Validates untrusted input (e.g. from the Safe Transaction Service or a CLI) into a SafeTx. */
export function parseSafeTx(input: unknown): SafeTx {
  if (typeof input !== "object" || input === null) throw new Error("transaction must be an object");
  const t = input as Record<string, unknown>;
  const data = t.data ?? "0x";
  if (typeof data !== "string" || !isHex(data, { strict: true }) || data.length % 2 !== 0) throw new Error("data: not even-length hex");
  const operation = uint(t.operation, "operation", 0n);
  if (operation > 1n) throw new Error("operation: must be 0 (CALL) or 1 (DELEGATECALL)");
  return {
    to: addr(t.to, "to"),
    value: uint(t.value, "value", 0n),
    data: data.toLowerCase() as Hex,
    operation: Number(operation) as Operation,
    safeTxGas: uint(t.safeTxGas, "safeTxGas", 0n),
    baseGas: uint(t.baseGas, "baseGas", 0n),
    gasPrice: uint(t.gasPrice, "gasPrice", 0n),
    gasToken: addr(t.gasToken, "gasToken", zeroAddress),
    refundReceiver: addr(t.refundReceiver, "refundReceiver", zeroAddress),
    nonce: uint(t.nonce, "nonce"),
  };
}

/** Same value as Safe v1.4.1's getTransactionHash(...) for this Safe on this chain. */
export function safeTxHash(tx: SafeTx, safe: Address, chainId: number): Hex {
  return hashTypedData({
    domain: { chainId, verifyingContract: safe },
    types: {
      SafeTx: [
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "data", type: "bytes" },
        { name: "operation", type: "uint8" },
        { name: "safeTxGas", type: "uint256" },
        { name: "baseGas", type: "uint256" },
        { name: "gasPrice", type: "uint256" },
        { name: "gasToken", type: "address" },
        { name: "refundReceiver", type: "address" },
        { name: "nonce", type: "uint256" },
      ],
    },
    primaryType: "SafeTx",
    message: tx,
  });
}
