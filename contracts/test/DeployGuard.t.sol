// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {MultiSendCallOnly} from "@safe/libraries/MultiSendCallOnly.sol";
import {SafeTestBase} from "./SafeTestBase.sol";
import {SignerShieldGuard} from "../src/SignerShieldGuard.sol";
import {DeployGuard} from "../script/DeployGuard.s.sol";

contract DeployGuardTest is SafeTestBase {
    DeployGuard script = new DeployGuard();
    uint256 deployerPk = 0xD3;
    address multiSend = address(new MultiSendCallOnly());

    function setUp() public {
        _deploySafe();
        vm.deal(vm.addr(deployerPk), 1 ether);
    }

    function _one(address a) internal pure returns (address[] memory r) {
        r = new address[](1);
        r[0] = a;
    }

    function _keys(uint256 a, uint256 b) internal pure returns (uint256[] memory r) {
        r = new uint256[](2);
        (r[0], r[1]) = (a, b);
    }

    function test_DeploysAllowlistsAndAttaches() public {
        // Keys given in either order: the script sorts them by owner address.
        SignerShieldGuard guard = script.deploy(address(safe), 120, _one(multiSend), _keys(keys[1], keys[0]), deployerPk);
        assertEq(_guardOf(address(safe)), address(guard));
        assertEq(guard.safe(), address(safe));
        assertEq(guard.delay(), 120);
        assertTrue(guard.trustedDelegate(multiSend));
    }

    function test_DeployOnlyWithoutOwnerKeys() public {
        SignerShieldGuard guard = script.deploy(address(safe), 120, new address[](0), new uint256[](0), deployerPk);
        assertEq(guard.safe(), address(safe));
        assertEq(_guardOf(address(safe)), address(0));
    }

    function test_RefusesBadInput() public {
        vm.expectRevert("SAFE_ADDRESS has no code");
        script.deploy(makeAddr("nothing"), 120, new address[](0), new uint256[](0), deployerPk);

        vm.expectRevert("OWNER_PKS: key is not a Safe owner");
        script.deploy(address(safe), 120, new address[](0), _keys(keys[0], 0xBAD), deployerPk);

        vm.expectRevert("OWNER_PKS: duplicate key");
        script.deploy(address(safe), 120, new address[](0), _keys(keys[0], keys[0]), deployerPk);

        vm.expectRevert("GUARD_DELAY must be 1s..30 days");
        script.deploy(address(safe), 0, new address[](0), new uint256[](0), deployerPk);
    }

    function test_RefusesSafeThatAlreadyHasAGuard() public {
        script.deploy(address(safe), 120, new address[](0), _keys(keys[0], keys[1]), deployerPk);
        vm.expectRevert("Safe already has a guard: replacing it must go through that guard's delay");
        script.deploy(address(safe), 120, new address[](0), _keys(keys[0], keys[1]), deployerPk);
    }
}
