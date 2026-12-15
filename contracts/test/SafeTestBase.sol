// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Safe} from "@safe/Safe.sol";
import {SafeProxyFactory} from "@safe/proxies/SafeProxyFactory.sol";
import {Enum} from "@safe/common/Enum.sol";

/// @dev Deploys a real Safe v1.4.1 (singleton + proxy factory) with 3 owners / threshold 2,
///      and signs + executes Safe transactions with 2 of the owners.
abstract contract SafeTestBase is Test {
    Safe internal safe;
    address[3] internal owners;
    uint256[3] internal keys;

    function _deploySafe() internal {
        for (uint256 i; i < 3; i++) {
            (owners[i], keys[i]) = makeAddrAndKey(string.concat("owner", vm.toString(i)));
        }
        address[] memory list = new address[](3);
        for (uint256 i; i < 3; i++) list[i] = owners[i];

        Safe singleton = new Safe();
        SafeProxyFactory factory = new SafeProxyFactory();
        bytes memory init =
            abi.encodeCall(Safe.setup, (list, 2, address(0), "", address(0), address(0), 0, payable(address(0))));
        safe = Safe(payable(address(factory.createProxyWithNonce(address(singleton), init, 0))));
        vm.deal(address(safe), 10 ether);
    }

    /// @dev Signs with owners 0 and 1 (Safe requires signatures sorted by signer address) and executes.
    function _exec(address to, uint256 value, bytes memory data, Enum.Operation op) internal returns (bool) {
        bytes memory sigs = _sigs(to, value, data, op);
        return safe.execTransaction(to, value, data, op, 0, 0, 0, address(0), payable(address(0)), sigs);
    }

    /// @dev Like _exec but expects execTransaction to revert with `err`. (expectRevert only applies to
    ///      the very next external call, so the signing calls must happen before it.)
    function _execReverts(bytes memory err, address to, uint256 value, bytes memory data, Enum.Operation op) internal {
        bytes memory sigs = _sigs(to, value, data, op);
        vm.expectRevert(err);
        safe.execTransaction(to, value, data, op, 0, 0, 0, address(0), payable(address(0)), sigs);
    }

    function _sigs(address to, uint256 value, bytes memory data, Enum.Operation op) internal view returns (bytes memory) {
        bytes32 h = safe.getTransactionHash(to, value, data, op, 0, 0, 0, address(0), address(0), safe.nonce());
        (uint256 k1, uint256 k2) = owners[0] < owners[1] ? (keys[0], keys[1]) : (keys[1], keys[0]);
        return abi.encodePacked(_sign(k1, h), _sign(k2, h));
    }

    function _sign(uint256 key, bytes32 h) private pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, h);
        return abi.encodePacked(r, s, v);
    }

    function _guardOf(address s) internal view returns (address) {
        // keccak256("guard_manager.guard.address"), from GuardManager.sol
        return address(uint160(uint256(vm.load(s, 0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8))));
    }
}
