// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title SwapGate
/// @notice The only call a Bloxchain agent is allowed to make.
///         Amounts above `maxAmount` revert here. Amounts inside the max approve
///         Permit2 for that exact amount and forward `execute` calldata to the
///         Universal Router. The router can pull at most the approved amount.
contract SwapGate {
    address public constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    bytes4 public constant EXECUTE = 0x3593564c;

    address public immutable router;
    address public immutable tokenIn;
    address public immutable tokenOut;
    uint256 public immutable maxAmount;
    bytes32 public immutable actionHash;

    uint256 private locked = 1;

    error ZeroAmount();
    error ZeroAddress();
    error OverMax(uint256 amount, uint256 max);
    error BadSelector(bytes4 given);
    error ApproveFailed();
    error SwapFailed(bytes reason);
    error Reentered();

    event SwapSettled(address indexed caller, uint256 amount, bytes32 actionHash);

    constructor(
        address router_,
        address tokenIn_,
        address tokenOut_,
        uint256 maxAmount_,
        bytes32 actionHash_
    ) {
        if (router_ == address(0) || tokenIn_ == address(0) || tokenOut_ == address(0)) {
            revert ZeroAddress();
        }
        if (maxAmount_ == 0) revert ZeroAmount();
        router = router_;
        tokenIn = tokenIn_;
        tokenOut = tokenOut_;
        maxAmount = maxAmount_;
        actionHash = actionHash_;
    }

    /// @param amount Token units the agent is asking to swap. Must be <= maxAmount.
    /// @param data Universal Router `execute(bytes,bytes[],uint256)` calldata.
    function execute(uint256 amount, bytes calldata data) external {
        if (locked != 1) revert Reentered();
        if (amount == 0) revert ZeroAmount();
        if (amount > maxAmount) revert OverMax(amount, maxAmount);
        if (data.length < 4 || bytes4(data) != EXECUTE) revert BadSelector(bytes4(data));

        locked = 2;
        (bool approved, bytes memory approveRet) =
            tokenIn.call(abi.encodeWithSelector(bytes4(0x095ea7b3), PERMIT2, amount));
        if (!approved || (approveRet.length >= 32 && !abi.decode(approveRet, (bool)))) {
            revert ApproveFailed();
        }
        (bool ok, bytes memory reason) = router.call(data);
        locked = 1;
        if (!ok) revert SwapFailed(reason);
        emit SwapSettled(msg.sender, amount, actionHash);
    }
}
