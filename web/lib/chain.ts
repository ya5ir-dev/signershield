// Client-safe settings (NEXT_PUBLIC_* only) shared by server and browser code.
import { parseAbi } from "viem";
import { foundry, mainnet, sepolia } from "viem/chains";

const id = Number(process.env.NEXT_PUBLIC_CHAIN_ID ?? foundry.id);
export const CHAIN = id === sepolia.id ? sepolia : id === mainnet.id ? mainnet : foundry;
export const RPC_URL = process.env.NEXT_PUBLIC_RPC_URL || CHAIN.rpcUrls.default.http[0];
export const IS_LOCAL = CHAIN.id === foundry.id;

export const GUARD_WRITE_ABI = parseAbi([
  "function schedule(address to, uint256 value, bytes data, uint8 operation, uint256 nonce) returns (bytes32)",
  "function veto(bytes32 key)",
]);

export const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
