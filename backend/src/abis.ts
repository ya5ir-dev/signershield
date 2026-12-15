// Local ABI registry: the functions we decode without trusting any outside service.
import { parseAbi, toFunctionSelector, type AbiFunction } from "viem";

export const SAFE_ABI = parseAbi([
  "function addOwnerWithThreshold(address owner, uint256 threshold)",
  "function removeOwner(address prevOwner, address owner, uint256 threshold)",
  "function swapOwner(address prevOwner, address oldOwner, address newOwner)",
  "function changeThreshold(uint256 threshold)",
  "function enableModule(address module)",
  "function disableModule(address prevModule, address module)",
  "function setGuard(address guard)",
  "function setFallbackHandler(address handler)",
]);

export const GUARD_ABI = parseAbi([
  "function setTrustedDelegate(address target, bool trusted)",
  "function setTrustedSpender(address spender, bool trusted)",
]);

// "Changes admin or code" on any contract. Must match the selectors in SignerShieldGuard.sol.
export const ADMIN_ABI = parseAbi([
  "function upgradeTo(address newImplementation)",
  "function upgradeToAndCall(address newImplementation, bytes data)",
  "function transferOwnership(address newOwner)",
  "function grantRole(bytes32 role, address account)",
  "function setImplementation(address newImplementation)",
  "function changeAdmin(address newAdmin)",
]);

export const ERC20_ABI = parseAbi([
  "function transfer(address to, uint256 amount)",
  "function transferFrom(address from, address to, uint256 amount)",
  "function approve(address spender, uint256 amount)",
]);

export const MULTISEND_ABI = parseAbi(["function multiSend(bytes transactions)"]);

const ALL: AbiFunction[] = [...SAFE_ABI, ...GUARD_ABI, ...ADMIN_ABI, ...ERC20_ABI, ...MULTISEND_ABI];

/** 4-byte selector (e.g. "0xa9059cbb") -> ABI entry */
export const REGISTRY = new Map(ALL.map((f) => [toFunctionSelector(f), f]));

export const sel = (abi: readonly AbiFunction[], name: string) => toFunctionSelector(abi.find((f) => f.name === name)!);
export const ADMIN_SELECTORS = new Set(ADMIN_ABI.map((f) => toFunctionSelector(f)));
export const APPROVE = sel(ERC20_ABI, "approve");
export const MULTI_SEND = sel(MULTISEND_ABI, "multiSend");
