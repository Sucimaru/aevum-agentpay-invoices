// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {InvoicePay} from "../../src/InvoicePay.sol";
import {Signing} from "../Signing.sol";

interface ITUSD8 is IERC20 {
    function DOMAIN_SEPARATOR() external view returns (bytes32);
    function authorizationState(address, bytes32) external view returns (bool);
}

/// @notice Runs InvoicePay against the REAL tUSD8 on a local fork of Aevum testnet.
///         No funds needed: `deal` writes a balance into the fork only.
///         Run with: make test-fork   (or: forge test --match-path 'test/fork/*' --fork-url aevum --evm-version shanghai)
contract InvoicePayForkTest is Test {
    ITUSD8 constant TUSD8 = ITUSD8(0x456569838f1d43009A91ebA4263147Afd7233483);

    InvoicePay invoicePay;
    address merchant;
    uint256 merchantKey;
    address payer;
    uint256 payerKey;
    address agent = makeAddr("agent");
    address relayer = makeAddr("relayer");

    uint256 constant PRICE = 5e6; // 5 tUSD8
    uint256 constant CAP = 20e6; // 20 tUSD8

    function setUp() public {
        assertEq(block.chainid, 44005, "run with --fork-url aevum");
        (merchant, merchantKey) = makeAddrAndKey("merchant");
        (payer, payerKey) = makeAddrAndKey("payer");
        invoicePay = new InvoicePay(TUSD8);
        deal(address(TUSD8), payer, 100e6);
        vm.startPrank(payer);
        TUSD8.approve(address(invoicePay), 100e6);
        invoicePay.authorizeAgent(agent, merchant, CAP, uint64(block.timestamp + 30 days));
        vm.stopPrank();
    }

    function _signed(bytes32 invoiceId, uint256 amount, uint256 dueAt, uint256 nonce)
        internal
        view
        returns (Signing.Quote memory q, bytes memory sig)
    {
        q = Signing.Quote({
            invoiceId: invoiceId,
            merchant: merchant,
            amount: amount,
            dueAt: dueAt,
            memoHash: keccak256("fork invoice"),
            nonce: nonce
        });
        sig = Signing.signQuote(vm, merchantKey, invoicePay.domainSeparator(), q);
    }

    function _toQuote(Signing.Quote memory q) internal pure returns (InvoicePay.Quote memory) {
        return InvoicePay.Quote({
            invoiceId: q.invoiceId,
            merchant: q.merchant,
            amount: q.amount,
            dueAt: q.dueAt,
            memoHash: q.memoHash,
            nonce: q.nonce
        });
    }

    function test_realTusd8_agentPays() public {
        (Signing.Quote memory q, bytes memory sig) =
            _signed(keccak256("fork-inv-1"), PRICE, block.timestamp + 7 days, 1);

        vm.prank(agent);
        invoicePay.pay(_toQuote(q), sig, payer);

        assertEq(TUSD8.balanceOf(merchant), PRICE);
        assertEq(TUSD8.balanceOf(payer), 95e6);
        assertTrue(invoicePay.isPaid(q.invoiceId));
        assertEq(invoicePay.agentAuth(payer, agent, merchant).spent, PRICE);
    }

    function test_realTusd8_agentPaysGasless() public {
        uint256 deadline = block.timestamp + 1 hours;
        (Signing.Quote memory q, bytes memory sig) =
            _signed(keccak256("fork-inv-2"), PRICE, block.timestamp + 7 days, 2);
        Signing.Auth memory a = Signing.Auth({
            from: payer,
            to: address(invoicePay),
            value: PRICE,
            validAfter: 0,
            validBefore: deadline,
            nonce: invoicePay.authorizationNonce(q.invoiceId)
        });
        (uint8 v, bytes32 r, bytes32 s) = Signing.signReceive(vm, payerKey, TUSD8.DOMAIN_SEPARATOR(), a);

        vm.prank(relayer);
        invoicePay.payWithAuthorization(_toQuote(q), sig, payer, agent, 0, deadline, v, r, s);

        assertEq(TUSD8.balanceOf(merchant), PRICE);
        assertEq(TUSD8.balanceOf(payer), 95e6);
        assertTrue(TUSD8.authorizationState(payer, invoicePay.authorizationNonce(q.invoiceId)));
        assertEq(invoicePay.agentAuth(payer, agent, merchant).spent, PRICE);
    }

    function test_realTusd8_tamperedQuoteReverts() public {
        (Signing.Quote memory q, bytes memory sig) =
            _signed(keccak256("fork-inv-3"), PRICE, block.timestamp + 7 days, 3);
        q.amount = 1; // attacker edits the quoted amount after the merchant signed

        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(InvoicePay.InvalidQuoteSignature.selector, q.invoiceId));
        invoicePay.pay(_toQuote(q), sig, payer);
        assertFalse(invoicePay.isPaid(q.invoiceId));
    }
}
