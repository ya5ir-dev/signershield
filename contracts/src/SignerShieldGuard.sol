// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Enum} from "@safe/common/Enum.sol";
import {BaseGuard} from "@safe/base/GuardManager.sol";

interface ISafe {
    function isOwner(address owner) external view returns (bool);
    function nonce() external view returns (uint256);
}

/// @title SignerShieldGuard
/// @notice Safe Transaction Guard: low-risk txs pass instantly; high-risk txs must be
///         scheduled, wait `delay`, and not be vetoed by any single owner.
/// @dev One instance per Safe. The Safe calls checkTransaction before every execTransaction.
///      Modules bypass guards in Safe v1.4.1, which is why enableModule is high risk.
contract SignerShieldGuard is BaseGuard {
    struct Entry {
        uint64 readyAt;
        bool vetoed;
    }

    address public immutable safe;
    uint256 public immutable delay;

    mapping(bytes32 => Entry) public scheduled;
    mapping(address => bool) public trustedDelegate; // allowed DELEGATECALL targets (e.g. MultiSendCallOnly)
    mapping(address => bool) public trustedSpender; // allowed unlimited-approve spenders

    // Function selectors the rulebook treats as "changes admin or code" on any target.
    bytes4 constant UPGRADE_TO = bytes4(keccak256("upgradeTo(address)"));
    bytes4 constant UPGRADE_TO_AND_CALL = bytes4(keccak256("upgradeToAndCall(address,bytes)"));
    bytes4 constant TRANSFER_OWNERSHIP = bytes4(keccak256("transferOwnership(address)"));
    bytes4 constant GRANT_ROLE = bytes4(keccak256("grantRole(bytes32,address)"));
    bytes4 constant SET_IMPLEMENTATION = bytes4(keccak256("setImplementation(address)"));
    bytes4 constant CHANGE_ADMIN = bytes4(keccak256("changeAdmin(address)"));
    bytes4 constant APPROVE = bytes4(keccak256("approve(address,uint256)"));
    bytes4 constant MULTI_SEND = bytes4(keccak256("multiSend(bytes)"));

    event Scheduled(bytes32 indexed txKey, address indexed by, uint64 readyAt);
    event Vetoed(bytes32 indexed txKey, address indexed by);
    event TrustedDelegateSet(address indexed target, bool trusted);
    event TrustedSpenderSet(address indexed spender, bool trusted);

    error NotOwner();
    error NotSafe();
    error AlreadyScheduled();
    error NotScheduled(bytes32 txKey);
    error StillDelayed(bytes32 txKey, uint64 readyAt);
    error TxVetoed(bytes32 txKey);
    error RefundsNotAllowed();

    constructor(address _safe, uint256 _delay) {
        safe = _safe;
        delay = _delay;
    }

    modifier onlyOwner() {
        if (!ISafe(safe).isOwner(msg.sender)) revert NotOwner();
        _;
    }

    // ---------------------------------------------------------------- schedule / veto

    function txKey(address to, uint256 value, bytes memory data, Enum.Operation operation, uint256 nonce)
        public
        view
        returns (bytes32)
    {
        return keccak256(abi.encode(safe, to, value, keccak256(data), operation, nonce));
    }

    function schedule(address to, uint256 value, bytes calldata data, Enum.Operation operation, uint256 nonce)
        external
        onlyOwner
        returns (bytes32 key)
    {
        key = txKey(to, value, data, operation, nonce);
        if (scheduled[key].readyAt != 0) revert AlreadyScheduled(); // no resetting someone else's timer
        uint64 readyAt = uint64(block.timestamp + delay);
        scheduled[key].readyAt = readyAt;
        emit Scheduled(key, msg.sender, readyAt);
    }

    function veto(bytes32 key) external onlyOwner {
        scheduled[key].vetoed = true;
        emit Vetoed(key, msg.sender);
    }

    // ---------------------------------------------------------------- allowlists (Safe-only)
    // The Safe calling this guard is itself HIGH risk, so these changes are always delayed.

    function setTrustedDelegate(address target, bool trusted) external {
        if (msg.sender != safe) revert NotSafe();
        trustedDelegate[target] = trusted;
        emit TrustedDelegateSet(target, trusted);
    }

    function setTrustedSpender(address spender, bool trusted) external {
        if (msg.sender != safe) revert NotSafe();
        trustedSpender[spender] = trusted;
        emit TrustedSpenderSet(spender, trusted);
    }

    // ---------------------------------------------------------------- Guard hooks

    function checkTransaction(
        address to,
        uint256 value,
        bytes memory data, // memory, not calldata: 11 params otherwise hit "stack too deep"
        Enum.Operation operation,
        uint256,
        uint256,
        uint256 gasPrice,
        address,
        address payable,
        bytes memory,
        address
    ) external view override {
        // Gas refunds can pay arbitrary ETH/tokens to refundReceiver: a quiet drain path we don't need.
        if (gasPrice != 0) revert RefundsNotAllowed();
        // External self-call turns `data` back into calldata so isHighRisk can slice it.
        if (!this.isHighRisk(to, value, data, operation)) return;

        // Safe v1.4.1 increments its nonce *before* calling the guard, so the executing tx used nonce - 1.
        bytes32 key = txKey(to, value, data, operation, ISafe(safe).nonce() - 1);
        Entry memory s = scheduled[key];
        if (s.vetoed) revert TxVetoed(key);
        if (s.readyAt == 0) revert NotScheduled(key);
        if (block.timestamp < s.readyAt) revert StillDelayed(key, s.readyAt);
    }

    function checkAfterExecution(bytes32, bool) external view override {}

    // ---------------------------------------------------------------- risk rules

    function isHighRisk(address to, uint256, /* value: never high risk on its own in v1 */ bytes calldata data, Enum.Operation operation)
        public
        view
        returns (bool)
    {
        if (operation == Enum.Operation.DelegateCall) {
            if (!trustedDelegate[to]) return true; // Bybit pattern
            // A trusted MultiSend runs each inner call *as the Safe*: check every one of them.
            if (data.length >= 4 && bytes4(data[:4]) == MULTI_SEND) return _batchHighRisk(data);
            return false;
        }

        // Any call into the Safe itself or into this guard changes control (owners, threshold,
        // modules, guard, fallback handler, allowlists). Plain ETH sends (no data) are fine.
        if ((to == safe || to == address(this)) && data.length > 0) return true;

        if (data.length < 4) return false;
        bytes4 sel = bytes4(data[:4]);
        if (
            sel == UPGRADE_TO || sel == UPGRADE_TO_AND_CALL || sel == TRANSFER_OWNERSHIP || sel == GRANT_ROLE
                || sel == SET_IMPLEMENTATION || sel == CHANGE_ADMIN
        ) return true;

        if (sel == APPROVE && data.length >= 68) {
            (address spender, uint256 amount) = abi.decode(data[4:68], (address, uint256));
            return amount == type(uint256).max && !trustedSpender[spender];
        }
        return false;
    }

    /// @dev Parses MultiSend's packed batch: [op:1][to:20][value:32][len:32][data:len] repeated.
    ///      Calldata slices are bounds-checked, so a malformed batch reverts (fails closed).
    function _batchHighRisk(bytes calldata data) internal view returns (bool) {
        uint256 off = 4 + uint256(bytes32(data[4:36]));
        uint256 len = uint256(bytes32(data[off:off + 32]));
        bytes calldata txs = data[off + 32:off + 32 + len];

        uint256 i;
        while (i < txs.length) {
            Enum.Operation op = Enum.Operation(uint8(txs[i]));
            address to = address(bytes20(txs[i + 1:i + 21]));
            uint256 value = uint256(bytes32(txs[i + 21:i + 53]));
            uint256 dlen = uint256(bytes32(txs[i + 53:i + 85]));
            if (isHighRisk(to, value, txs[i + 85:i + 85 + dlen], op)) return true;
            i += 85 + dlen;
        }
        return false;
    }
}
