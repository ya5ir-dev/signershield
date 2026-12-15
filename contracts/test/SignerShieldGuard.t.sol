// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Safe} from "@safe/Safe.sol";
import {Enum} from "@safe/common/Enum.sol";
import {MultiSendCallOnly} from "@safe/libraries/MultiSendCallOnly.sol";
import {SafeTestBase} from "./SafeTestBase.sol";
import {SignerShieldGuard} from "../src/SignerShieldGuard.sol";

contract Token {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amt) external {
        balanceOf[to] += amt;
    }

    function transfer(address to, uint256 amt) external returns (bool) {
        balanceOf[msg.sender] -= amt;
        balanceOf[to] += amt;
        return true;
    }

    function approve(address spender, uint256 amt) external returns (bool) {
        allowance[msg.sender][spender] = amt;
        return true;
    }
}

/// @dev Stand-in for "unknown contract": when delegatecalled it writes into the Safe's storage.
contract Unknown {
    function poke() external {
        assembly {
            sstore(100, 1)
        }
    }
}

contract SignerShieldGuardTest is SafeTestBase {
    uint256 constant DELAY = 120;
    SignerShieldGuard guard;
    MultiSendCallOnly multiSend;
    Token token;
    Unknown unknown;
    address bob = makeAddr("bob");
    address stranger = makeAddr("stranger");

    bytes pokeData = abi.encodeCall(Unknown.poke, ());
    Enum.Operation constant CALL = Enum.Operation.Call;
    Enum.Operation constant DELEGATE = Enum.Operation.DelegateCall;

    function setUp() public {
        _deploySafe();
        guard = new SignerShieldGuard(address(safe), DELAY);
        multiSend = new MultiSendCallOnly();
        token = new Token();
        unknown = new Unknown();
        token.mint(address(safe), 1000e18);

        // Configure the allowlist *before* attaching the guard (afterwards it would need the delay).
        _exec(address(guard), 0, abi.encodeCall(guard.setTrustedDelegate, (address(multiSend), true)), CALL);
        _exec(address(safe), 0, abi.encodeCall(safe.setGuard, (address(guard))), CALL);
        assertEq(_guardOf(address(safe)), address(guard));
    }

    // ---- helpers

    function _schedule(address to, bytes memory data, Enum.Operation op) internal returns (bytes32 key) {
        uint256 n = safe.nonce();
        vm.prank(owners[0]); // prank covers only the next call, so read the nonce first
        key = guard.schedule(to, 0, data, op, n);
    }

    function _blocked(bytes4 err, address to, bytes memory data, Enum.Operation op) internal {
        _execReverts(abi.encodeWithSelector(err, _key(to, data, op)), to, 0, data, op);
    }

    function _key(address to, bytes memory data, Enum.Operation op) internal view returns (bytes32) {
        return guard.txKey(to, 0, data, op, safe.nonce());
    }

    // ---- low risk passes instantly

    function test_EthTransferIsInstant() public {
        _exec(bob, 1 ether, "", CALL);
        assertEq(bob.balance, 1 ether);
    }

    function test_Erc20TransferIsInstant() public {
        _exec(address(token), 0, abi.encodeCall(Token.transfer, (bob, 5e18)), CALL);
        assertEq(token.balanceOf(bob), 5e18);
    }

    function test_FiniteApproveIsInstant() public {
        _exec(address(token), 0, abi.encodeCall(Token.approve, (bob, 100e18)), CALL);
        assertEq(token.allowance(address(safe), bob), 100e18);
    }

    function test_MultiSendOfTransfersIsInstant() public {
        bytes memory batch = abi.encodePacked(
            _packed(bob, 1 ether, ""), _packed(address(token), 0, abi.encodeCall(Token.transfer, (bob, 1e18)))
        );
        _exec(address(multiSend), 0, abi.encodeCall(MultiSendCallOnly.multiSend, (batch)), DELEGATE);
        assertEq(bob.balance, 1 ether);
        assertEq(token.balanceOf(bob), 1e18);
    }

    // ---- delegatecall to unknown contract (Bybit pattern)

    function test_DelegatecallUnknownRevertsIfNotScheduled() public {
        _blocked(SignerShieldGuard.NotScheduled.selector, address(unknown), pokeData, DELEGATE);
    }

    function test_DelegatecallRevertsWhileDelayed() public {
        bytes32 key = _schedule(address(unknown), pokeData, DELEGATE);
        vm.warp(block.timestamp + DELAY - 1);
        bytes memory err = abi.encodeWithSelector(SignerShieldGuard.StillDelayed.selector, key, block.timestamp + 1);
        _execReverts(err, address(unknown), 0, pokeData, DELEGATE);
    }

    function test_DelegatecallSucceedsAfterDelay() public {
        _schedule(address(unknown), pokeData, DELEGATE);
        vm.warp(block.timestamp + DELAY);
        _exec(address(unknown), 0, pokeData, DELEGATE);
        assertEq(uint256(vm.load(address(safe), bytes32(uint256(100)))), 1);
    }

    function test_SingleOwnerVetoBlocksForever() public {
        bytes32 key = _schedule(address(unknown), pokeData, DELEGATE);
        vm.prank(owners[2]); // owner 2 is not even one of the signers
        guard.veto(key);
        vm.warp(block.timestamp + 365 days);
        _blocked(SignerShieldGuard.TxVetoed.selector, address(unknown), pokeData, DELEGATE);
    }

    // ---- control changes on the Safe are delayed

    function test_ControlChangesAreDelayed() public {
        bytes[4] memory calls = [
            abi.encodeCall(safe.setGuard, (address(0))),
            abi.encodeCall(safe.addOwnerWithThreshold, (bob, 2)),
            abi.encodeCall(safe.changeThreshold, (1)),
            abi.encodeCall(safe.enableModule, (bob))
        ];
        for (uint256 i; i < calls.length; i++) {
            _blocked(SignerShieldGuard.NotScheduled.selector, address(safe), calls[i], CALL);
        }
    }

    function test_SafeCanAlwaysRemoveGuardViaDelayedPath() public {
        bytes memory data = abi.encodeCall(safe.setGuard, (address(0)));
        _schedule(address(safe), data, CALL);
        vm.warp(block.timestamp + DELAY);
        _exec(address(safe), 0, data, CALL);
        assertEq(_guardOf(address(safe)), address(0));
        // Guard gone: the formerly blocked delegatecall now runs instantly.
        _exec(address(unknown), 0, pokeData, DELEGATE);
    }

    function test_AllowlistChangeIsDelayed() public {
        bytes memory data = abi.encodeCall(guard.setTrustedDelegate, (address(unknown), true));
        _blocked(SignerShieldGuard.NotScheduled.selector, address(guard), data, CALL);
    }

    function test_MultiSendHidingControlChangeIsDelayed() public {
        bytes memory batch = abi.encodePacked(
            _packed(bob, 1 ether, ""), _packed(address(safe), 0, abi.encodeCall(safe.changeThreshold, (1)))
        );
        bytes memory data = abi.encodeCall(MultiSendCallOnly.multiSend, (batch));
        _blocked(SignerShieldGuard.NotScheduled.selector, address(multiSend), data, DELEGATE);
    }

    function test_UnlimitedApproveToUnknownIsDelayed() public {
        bytes memory data = abi.encodeCall(Token.approve, (bob, type(uint256).max));
        _blocked(SignerShieldGuard.NotScheduled.selector, address(token), data, CALL);
    }

    function test_AdminSelectorsAreHighRiskOnAnyTarget() public view {
        bytes[6] memory calls = [
            abi.encodeWithSignature("upgradeTo(address)", bob),
            abi.encodeWithSignature("upgradeToAndCall(address,bytes)", bob, ""),
            abi.encodeWithSignature("transferOwnership(address)", bob),
            abi.encodeWithSignature("grantRole(bytes32,address)", bytes32(0), bob),
            abi.encodeWithSignature("setImplementation(address)", bob),
            abi.encodeWithSignature("changeAdmin(address)", bob)
        ];
        for (uint256 i; i < calls.length; i++) {
            assertTrue(guard.isHighRisk(address(token), 0, calls[i], CALL));
        }
    }

    function test_GasRefundsRejected() public {
        vm.expectRevert(SignerShieldGuard.RefundsNotAllowed.selector);
        guard.checkTransaction(bob, 0, "", CALL, 0, 0, 1, address(0), payable(bob), "", address(0));
    }

    // ---- access control and replay

    function test_NonOwnersCannotScheduleOrVeto() public {
        uint256 n = safe.nonce();
        vm.startPrank(stranger);
        vm.expectRevert(SignerShieldGuard.NotOwner.selector);
        guard.schedule(address(unknown), 0, pokeData, DELEGATE, n);
        vm.expectRevert(SignerShieldGuard.NotOwner.selector);
        guard.veto(bytes32(0));
        vm.stopPrank();
    }

    function test_CannotRescheduleToResetTimer() public {
        _schedule(address(unknown), pokeData, DELEGATE);
        uint256 n = safe.nonce();
        vm.prank(owners[1]);
        vm.expectRevert(SignerShieldGuard.AlreadyScheduled.selector);
        guard.schedule(address(unknown), 0, pokeData, DELEGATE, n);
    }

    function test_ScheduledTxCannotRunAtDifferentNonce() public {
        _schedule(address(unknown), pokeData, DELEGATE);
        vm.warp(block.timestamp + DELAY);
        _exec(bob, 1, "", CALL); // bumps the Safe nonce
        _blocked(SignerShieldGuard.NotScheduled.selector, address(unknown), pokeData, DELEGATE);
    }

    // MultiSend packed entry: [op:1][to:20][value:32][len:32][data]
    function _packed(address to, uint256 value, bytes memory data) internal pure returns (bytes memory) {
        return abi.encodePacked(uint8(0), to, value, data.length, data);
    }
}
