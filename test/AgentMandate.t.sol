// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {AgentMandate} from "../contracts/AgentMandate.sol";

contract AgentMandateTest is Test {
    bytes32 constant PAYMENT = keccak256("payment");
    bytes32 constant ACTION = keccak256("action");
    uint256 constant CAP = 50_000;

    AgentMandate mandate;

    function setUp() public {
        mandate = new AgentMandate(PAYMENT, CAP, ACTION);
    }

    function test_storesThePayment() public view {
        assertEq(mandate.paymentHash(), PAYMENT);
        assertEq(mandate.capSats(), CAP);
        assertEq(mandate.actionHash(), ACTION);
        assertEq(mandate.deployer(), address(this));
        assertEq(mandate.remaining(), CAP);
    }

    function test_spendUnderCap() public {
        bytes32 invoice = keccak256("invoice");
        uint256 left = mandate.spend(invoice, 1_000);
        assertEq(left, CAP - 1_000);
        assertEq(mandate.spentSats(), 1_000);
        assertTrue(mandate.used(invoice));
    }

    function test_spendOverCapRevertsAndKeepsTheBalance() public {
        vm.expectRevert(abi.encodeWithSelector(AgentMandate.OverCap.selector, CAP + 1, CAP));
        mandate.spend(keccak256("too-big"), CAP + 1);
        assertEq(mandate.spentSats(), 0);
    }

    function test_secondSpendThatCrossesTheCapReverts() public {
        mandate.spend(keccak256("a"), 40_000);
        vm.expectRevert(abi.encodeWithSelector(AgentMandate.OverCap.selector, 20_000, 10_000));
        mandate.spend(keccak256("b"), 20_000);
        assertEq(mandate.spentSats(), 40_000);
    }

    function test_replayReverts() public {
        bytes32 invoice = keccak256("once");
        mandate.spend(invoice, 1);
        vm.expectRevert(abi.encodeWithSelector(AgentMandate.AlreadyUsed.selector, invoice));
        mandate.spend(invoice, 1);
    }

    function test_zeroSpendReverts() public {
        vm.expectRevert(AgentMandate.ZeroAmount.selector);
        mandate.spend(keccak256("zero"), 0);
    }

    function test_zeroCapCannotDeploy() public {
        vm.expectRevert(AgentMandate.ZeroAmount.selector);
        new AgentMandate(PAYMENT, 0, ACTION);
    }

    function test_preview() public view {
        (bool ok, uint256 left) = mandate.preview(CAP);
        assertTrue(ok);
        assertEq(left, CAP);
        (ok, left) = mandate.preview(CAP + 1);
        assertFalse(ok);
        assertEq(left, CAP);
        (ok,) = mandate.preview(0);
        assertFalse(ok);
    }
}
