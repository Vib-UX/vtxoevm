// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {SwapGate} from "../contracts/SwapGate.sol";

contract MockToken {
    mapping(address => mapping(address => uint256)) public allowance;

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }
}

contract EchoRouter {
    uint256 public calls;
    bytes public last;

    function execute(bytes calldata commands, bytes[] calldata, uint256) external {
        calls += 1;
        last = commands;
    }
}

contract SwapGateTest is Test {
    MockToken token;
    EchoRouter router;
    SwapGate gate;
    bytes32 constant ACTION = keccak256("action");
    uint256 constant MAX = 1_000_000;

    function setUp() public {
        token = new MockToken();
        router = new EchoRouter();
        gate = new SwapGate(address(router), address(token), address(0xBEEF), MAX, ACTION);
    }

    function test_selectorMatchesUniversalRouterExecute() public view {
        assertEq(gate.EXECUTE(), bytes4(keccak256("execute(bytes,bytes[],uint256)")));
    }

    function test_swapUnderMax() public {
        bytes memory data = _executeData(hex"01");
        gate.execute(100, data);
        assertEq(router.calls(), 1);
        assertEq(token.allowance(address(gate), gate.PERMIT2()), 100);
    }

    function test_swapOverMaxRevertsBeforeTheRouter() public {
        bytes memory data = _executeData(hex"01");
        vm.expectRevert(abi.encodeWithSelector(SwapGate.OverMax.selector, MAX + 1, MAX));
        gate.execute(MAX + 1, data);
        assertEq(router.calls(), 0);
    }

    function test_badSelectorReverts() public {
        vm.expectRevert(abi.encodeWithSelector(SwapGate.BadSelector.selector, bytes4(0x12345678)));
        gate.execute(1, hex"12345678");
        assertEq(router.calls(), 0);
    }

    function test_zeroAmountReverts() public {
        vm.expectRevert(SwapGate.ZeroAmount.selector);
        gate.execute(0, _executeData(hex""));
    }

    function test_zeroAddressCannotDeploy() public {
        vm.expectRevert(SwapGate.ZeroAddress.selector);
        new SwapGate(address(0), address(token), address(0xBEEF), MAX, ACTION);
    }

    function _executeData(bytes memory commands) internal pure returns (bytes memory) {
        bytes[] memory inputs = new bytes[](0);
        return abi.encodeWithSelector(
            bytes4(keccak256("execute(bytes,bytes[],uint256)")), commands, inputs, uint256(1)
        );
    }
}
