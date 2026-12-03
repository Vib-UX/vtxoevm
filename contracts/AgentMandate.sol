// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title AgentMandate
/// @notice Spending mandate deployed on Tachi after a Lightning L402 payment.
///         SatVM contracts do not hold native bitcoin. `capSats` is the accounting
///         limit paid for by that payment: a spend at or under the remainder is
///         recorded, and a spend over it reverts. Gas for the deploy is paid from
///         the sender's Tachi virtual outputs, outside this contract.
contract AgentMandate {
    bytes32 public immutable paymentHash;
    uint256 public immutable capSats;
    bytes32 public immutable actionHash;
    address public immutable deployer;

    uint256 public spentSats;
    mapping(bytes32 ref => bool used) public used;

    error ZeroAmount();
    error OverCap(uint256 sats, uint256 remaining);
    error AlreadyUsed(bytes32 ref);

    event Spent(bytes32 indexed ref, uint256 sats, uint256 remaining);

    constructor(bytes32 paymentHash_, uint256 capSats_, bytes32 actionHash_) {
        if (capSats_ == 0) revert ZeroAmount();
        paymentHash = paymentHash_;
        capSats = capSats_;
        actionHash = actionHash_;
        deployer = msg.sender;
    }

    function remaining() public view returns (uint256) {
        return capSats - spentSats;
    }

    /// @notice Whether `sats` would fit in the remaining cap. Writes nothing.
    function preview(uint256 sats) external view returns (bool ok, uint256 left) {
        left = remaining();
        ok = sats > 0 && sats <= left;
    }

    /// @notice Record a spend against the sat cap.
    /// @param ref Invoice hash, or the action hash committed at deploy.
    function spend(bytes32 ref, uint256 sats) external returns (uint256 left) {
        if (sats == 0) revert ZeroAmount();
        if (used[ref]) revert AlreadyUsed(ref);
        left = remaining();
        if (sats > left) revert OverCap(sats, left);
        used[ref] = true;
        spentSats += sats;
        left = remaining();
        emit Spent(ref, sats, left);
    }
}
