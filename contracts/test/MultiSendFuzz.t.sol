// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Enum} from "@safe/common/Enum.sol";
import {MultiSendCallOnly} from "@safe/libraries/MultiSendCallOnly.sol";
import {SignerShieldGuard} from "../src/SignerShieldGuard.sol";

/// @dev Fuzz tests for the guard's MultiSend batch parser. The danger: a batch the guard reads as
///      "all low risk" while MultiSendCallOnly actually executes a high-risk call as the Safe.
contract MultiSendFuzzTest is Test {
    struct Entry {
        uint8 op;
        address to;
        uint256 value;
        bytes data;
    }

    address safe = makeAddr("safe");
    address bob = makeAddr("bob");
    address token = makeAddr("token");
    address unknown = makeAddr("unknown");
    SignerShieldGuard guard;
    address multiSend;
    Entry[] menu; // first LOW_COUNT entries are low risk, the rest high risk
    uint256 constant LOW_COUNT = 4;

    function setUp() public {
        guard = new SignerShieldGuard(safe, 120);
        multiSend = address(new MultiSendCallOnly());
        vm.prank(safe);
        guard.setTrustedDelegate(multiSend, true);

        menu.push(Entry(0, bob, 1 ether, ""));
        menu.push(Entry(0, token, 0, abi.encodeWithSignature("transfer(address,uint256)", bob, 1)));
        menu.push(Entry(0, token, 0, abi.encodeWithSignature("approve(address,uint256)", bob, 5)));
        menu.push(Entry(0, safe, 1, "")); // plain ETH to the Safe itself: low
        menu.push(Entry(0, safe, 0, abi.encodeWithSignature("changeThreshold(uint256)", 1)));
        menu.push(Entry(0, address(guard), 0, abi.encodeCall(guard.setTrustedSpender, (bob, true))));
        menu.push(Entry(0, token, 0, abi.encodeWithSignature("upgradeTo(address)", bob)));
        menu.push(Entry(0, token, 0, abi.encodeWithSignature("approve(address,uint256)", bob, type(uint256).max)));
        menu.push(Entry(1, unknown, 0, "")); // nested delegatecall
    }

    /// Well-formed batches: the batch is high risk exactly when at least one entry is.
    /// forge-config: default.fuzz.runs = 2000
    function testFuzz_BatchIsHighIffAnyEntryIsHigh(uint8[6] memory picks, uint8 count) public view {
        count = uint8(bound(count, 1, 6));
        bytes memory txs;
        bool expected;
        for (uint256 i; i < count; i++) {
            uint256 p = picks[i] % menu.length;
            txs = bytes.concat(txs, _pack(menu[p]));
            expected = expected || p >= LOW_COUNT;
        }
        assertEq(guard.isHighRisk(multiSend, 0, abi.encodeCall(MultiSendCallOnly.multiSend, (txs)), Enum.Operation.DelegateCall), expected);
    }

    /// Malformed batches and non-standard ABI encodings: whenever the guard says LOW (and doesn't
    /// revert), every call MultiSendCallOnly would really execute must be low risk on its own.
    /// forge-config: default.fuzz.runs = 5000
    function testFuzz_LowVerdictNeverHidesHighRiskCall(uint8[4] memory picks, uint8 count, bytes memory tail, uint8 junkWords)
        public
        view
    {
        count = uint8(bound(count, 0, 4));
        bytes memory txs;
        for (uint256 i; i < count; i++) txs = bytes.concat(txs, _pack(menu[picks[i] % menu.length]));
        txs = bytes.concat(txs, tail); // random garbage / truncated / fake entries at the end

        // Non-canonical ABI: the bytes argument's offset points past `junkWords` decoy words.
        junkWords = uint8(bound(junkWords, 0, 3));
        bytes memory decoys;
        for (uint256 i; i < junkWords; i++) decoys = bytes.concat(decoys, bytes32(uint256(0xdead)));
        bytes memory data = abi.encodePacked(
            MultiSendCallOnly.multiSend.selector, uint256(0x20 + 32 * junkWords), decoys, txs.length, txs
        );

        try guard.isHighRisk(multiSend, 0, data, Enum.Operation.DelegateCall) returns (bool high) {
            if (high) return; // flagged: delayed, fine
        } catch {
            return; // guard reverted: the Safe tx can't execute at all, fine (fails closed)
        }

        // Guard said LOW. Decode exactly as Solidity does for multiSend(bytes), then walk it the way
        // MultiSendCallOnly's assembly does, and check every call it would make.
        bytes memory decoded = this.decodeArg(data);
        (Entry[] memory executed, bool inBounds) = _executedEntries(decoded);
        assertTrue(inBounds, "guard said LOW but MultiSend would read past the batch");
        for (uint256 i; i < executed.length; i++) {
            if (executed[i].op != 0) return; // MultiSendCallOnly reverts the whole batch on non-CALL ops
            assertFalse(
                guard.isHighRisk(executed[i].to, executed[i].value, executed[i].data, Enum.Operation.Call),
                "guard said LOW but batch executes a high-risk call"
            );
        }
    }

    function decodeArg(bytes calldata data) external pure returns (bytes memory) {
        return abi.decode(data[4:], (bytes));
    }

    // ---- helpers

    function _pack(Entry memory e) internal pure returns (bytes memory) {
        return abi.encodePacked(e.op, e.to, e.value, e.data.length, e.data);
    }

    /// @dev Mirrors MultiSendCallOnly.multiSend's loop, including its quirk: it runs while
    ///      `i < length` with i starting at 0x20, so an entry starting in the last 32 bytes is skipped.
    function _executedEntries(bytes memory txs) internal pure returns (Entry[] memory out, bool inBounds) {
        out = new Entry[](txs.length / 85 + 1);
        uint256 n;
        uint256 length = txs.length;
        for (uint256 i = 0x20; i < length;) {
            uint256 pos = i - 0x20;
            if (pos + 85 > length) return (_trim(out, n), false);
            uint256 dlen = uint256(_word(txs, pos + 53));
            if (dlen > length || pos + 85 + dlen > length) return (_trim(out, n), false);
            out[n++] = Entry(
                uint8(txs[pos]), address(bytes20(_word(txs, pos + 1))), uint256(_word(txs, pos + 21)), _slice(txs, pos + 85, dlen)
            );
            i += 85 + dlen;
        }
        return (_trim(out, n), true);
    }

    function _word(bytes memory b, uint256 at) internal pure returns (bytes32 w) {
        assembly {
            w := mload(add(add(b, 0x20), at))
        }
    }

    function _slice(bytes memory b, uint256 start, uint256 len) internal pure returns (bytes memory s) {
        s = new bytes(len);
        for (uint256 i; i < len; i++) s[i] = b[start + i];
    }

    function _trim(Entry[] memory a, uint256 n) internal pure returns (Entry[] memory) {
        assembly {
            mstore(a, n)
        }
        return a;
    }
}
