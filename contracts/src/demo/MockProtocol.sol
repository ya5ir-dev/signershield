// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// DEMO ONLY: a protocol contract with an owner, a PAUSER_ROLE and an emergency pause,
// used to show the dashboard's pause-readiness panel. Never deploy to a real network.
contract MockProtocol {
    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");
    address public owner;
    bool public paused;
    mapping(bytes32 => mapping(address => bool)) internal roles;

    constructor(address _owner, address pauser) {
        owner = _owner;
        if (pauser != address(0)) roles[PAUSER_ROLE][pauser] = true;
    }

    function hasRole(bytes32 role, address account) external view returns (bool) {
        return roles[role][account];
    }

    function pause() external {
        require(msg.sender == owner || roles[PAUSER_ROLE][msg.sender], "not allowed");
        paused = true;
    }
}
