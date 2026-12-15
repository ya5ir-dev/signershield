// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {Safe} from "@safe/Safe.sol";
import {Enum} from "@safe/common/Enum.sol";
import {Guard} from "@safe/base/GuardManager.sol";
import {SignerShieldGuard} from "../src/SignerShieldGuard.sol";

/// @notice Deploys a SignerShieldGuard for an existing Safe and (optionally) attaches it.
///
///   Env (put them in .env; TEST KEYS ONLY):
///     SAFE_ADDRESS        the Safe to protect (required)
///     DEPLOYER_PK         pays gas for deploy + submitting Safe txs (required)
///     GUARD_DELAY         seconds, default 86400 (24h). Fixed forever once deployed.
///     TRUSTED_DELEGATES   comma list of DELEGATECALL targets to allowlist, e.g. Safe's MultiSendCallOnly
///     OWNER_PKS           comma list of owner keys (>= threshold) to sign + attach now.
///                         Leave empty to only deploy: the script prints the Safe txs for owners to submit.
///
///   forge script script/DeployGuard.s.sol --rpc-url $SEPOLIA_RPC_URL --broadcast
///
/// Order matters: allowlist entries are set *before* setGuard, because afterwards every change to the
/// guard is high risk and must wait out the delay.
contract DeployGuard is Script {
    Safe internal safe; // storage, not a parameter: keeps _execAsOwners under the stack limit

    function run() external returns (SignerShieldGuard) {
        return deploy(
            vm.envAddress("SAFE_ADDRESS"),
            vm.envOr("GUARD_DELAY", uint256(1 days)),
            vm.envOr("TRUSTED_DELEGATES", ",", new address[](0)),
            vm.envOr("OWNER_PKS", ",", new uint256[](0)),
            vm.envUint("DEPLOYER_PK")
        );
    }

    function deploy(address safeAddr, uint256 delay, address[] memory trusted, uint256[] memory ownerPks, uint256 deployerPk)
        public
        returns (SignerShieldGuard guard)
    {
        require(safeAddr.code.length > 0, "SAFE_ADDRESS has no code");
        require(Safe(payable(safeAddr)).getThreshold() > 0, "SAFE_ADDRESS is not an initialized Safe");
        require(_guardOf(safeAddr) == address(0), "Safe already has a guard: replacing it must go through that guard's delay");
        require(delay > 0 && delay <= 30 days, "GUARD_DELAY must be 1s..30 days");
        for (uint256 i; i < trusted.length; i++) require(trusted[i].code.length > 0, "TRUSTED_DELEGATES entry has no code");
        safe = Safe(payable(safeAddr));
        if (ownerPks.length > 0) ownerPks = _sortedOwnerKeys(ownerPks); // validate before spending any gas

        vm.startBroadcast(deployerPk);
        guard = new SignerShieldGuard(safeAddr, delay);
        require(guard.supportsInterface(type(Guard).interfaceId), "guard interface check failed");
        console.log("Guard deployed:", address(guard), "delay (s):", delay);
        _attach(guard, trusted, ownerPks);
        vm.stopBroadcast();
    }

    /// @dev With owner keys (already validated + sorted): runs the setup Safe txs now. Without: prints them.
    function _attach(SignerShieldGuard guard, address[] memory trusted, uint256[] memory ownerPks) internal {
        (address[] memory targets, bytes[] memory calls) = _setupCalls(guard, trusted);

        if (ownerPks.length == 0) {
            console.log("Not attached. Have the owners submit these Safe txs IN THIS ORDER (operation CALL, value 0):");
            for (uint256 i; i < calls.length; i++) {
                console.log("  to:", targets[i]);
                console.log("  data:", vm.toString(calls[i]));
            }
            return;
        }

        for (uint256 i; i < calls.length; i++) {
            require(_execAsOwners(ownerPks, targets[i], calls[i]), "Safe tx failed");
        }
        require(_guardOf(address(safe)) == address(guard), "guard not attached");
        console.log("Attached to Safe:", address(safe));
    }

    /// @dev Allowlist entries first, setGuard last.
    function _setupCalls(SignerShieldGuard guard, address[] memory trusted)
        internal
        view
        returns (address[] memory targets, bytes[] memory calls)
    {
        uint256 n = trusted.length;
        targets = new address[](n + 1);
        calls = new bytes[](n + 1);
        for (uint256 i; i < n; i++) {
            targets[i] = address(guard);
            calls[i] = abi.encodeCall(guard.setTrustedDelegate, (trusted[i], true));
        }
        targets[n] = guard.safe();
        calls[n] = abi.encodeCall(Safe(payable(guard.safe())).setGuard, (address(guard)));
    }

    function _execAsOwners(uint256[] memory pks, address to, bytes memory data) internal returns (bool) {
        bytes memory sigs =
            _sign(pks, safe.getTransactionHash(to, 0, data, Enum.Operation.Call, 0, 0, 0, address(0), address(0), safe.nonce()));
        return safe.execTransaction(to, 0, data, Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), sigs);
    }

    function _sign(uint256[] memory pks, bytes32 h) internal pure returns (bytes memory sigs) {
        for (uint256 i; i < pks.length; i++) {
            (uint8 v, bytes32 r, bytes32 s) = vm.sign(pks[i], h);
            sigs = abi.encodePacked(sigs, r, s, v);
        }
    }

    /// @dev Checks every key belongs to an owner and there are enough of them; Safe needs signatures sorted by address.
    function _sortedOwnerKeys(uint256[] memory pks) internal view returns (uint256[] memory) {
        require(pks.length >= safe.getThreshold(), "OWNER_PKS: fewer keys than the Safe's threshold");
        for (uint256 i; i < pks.length; i++) {
            require(safe.isOwner(vm.addr(pks[i])), "OWNER_PKS: key is not a Safe owner");
            for (uint256 j = i; j > 0 && vm.addr(pks[j - 1]) > vm.addr(pks[j]); j--) {
                uint256 tmp = pks[j];
                pks[j] = pks[j - 1];
                pks[j - 1] = tmp;
            }
        }
        for (uint256 i = 1; i < pks.length; i++) require(vm.addr(pks[i - 1]) != vm.addr(pks[i]), "OWNER_PKS: duplicate key");
        return pks;
    }

    function _guardOf(address s) internal view returns (address) {
        // keccak256("guard_manager.guard.address"), from GuardManager.sol
        return address(uint160(uint256(vm.load(s, 0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8))));
    }
}
