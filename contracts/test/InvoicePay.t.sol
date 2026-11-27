// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {InvoicePay} from "../src/InvoicePay.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";
import {Signing} from "./Signing.sol";

/// @notice Unit tests for InvoicePay against the local MockUSD8. No network needed.
///         Run with: make test   (or: forge test --no-match-path 'test/fork/*')
contract InvoicePayTest is Test {
    MockUSD8 token;
    InvoicePay invoicePay;

    address merchant;
    uint256 merchantKey;
    address payer;
    uint256 payerKey;
    address agent = makeAddr("agent");
    address relayer = makeAddr("relayer");

    uint256 constant PRICE = 5e6; // 5 tUSD8
    uint256 constant CAP = 20e6; // 20 tUSD8
    uint256 constant DUE = 100 days; // far-future due date, relative to setUp time

    function setUp() public {
        (merchant, merchantKey) = makeAddrAndKey("merchant");
        (payer, payerKey) = makeAddrAndKey("payer");
        token = new MockUSD8();
        invoicePay = new InvoicePay(IERC20(address(token)));
        token.mint(payer, 100e6);
        vm.prank(payer);
        token.approve(address(invoicePay), 100e6);
    }

    function _quote(bytes32 invoiceId, uint256 amount, uint256 dueAt, uint256 nonce)
        internal
        view
        returns (Signing.Quote memory)
    {
        return Signing.Quote({
            invoiceId: invoiceId,
            merchant: merchant,
            amount: amount,
            dueAt: dueAt,
            memoHash: keccak256("consulting, November"),
            nonce: nonce
        });
    }

    function _signed(bytes32 invoiceId, uint256 amount, uint256 dueAt, uint256 nonce)
        internal
        view
        returns (Signing.Quote memory q, bytes memory sig)
    {
        q = _quote(invoiceId, amount, dueAt, nonce);
        sig = Signing.signQuote(vm, merchantKey, invoicePay.domainSeparator(), q);
    }

    function _authAgent() internal {
        vm.prank(payer);
        invoicePay.authorizeAgent(agent, merchant, CAP, uint64(block.timestamp + 30 days));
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

    // ---------- happy paths ----------

    function test_pay_movesFundsAndRecords() public {
        (Signing.Quote memory q, bytes memory sig) = _signed(keccak256("inv-1"), PRICE, DUE, 1);

        vm.expectEmit(true, true, true, true, address(invoicePay));
        emit InvoicePay.InvoicePaid(q.invoiceId, payer, merchant, PRICE, address(0));
        vm.prank(payer);
        invoicePay.pay(_toQuote(q), sig, payer);

        assertEq(token.balanceOf(merchant), PRICE);
        assertEq(token.balanceOf(address(invoicePay)), 0);
        assertTrue(invoicePay.isPaid(q.invoiceId));
        InvoicePay.Payment memory p = invoicePay.paymentOf(q.invoiceId);
        assertEq(p.payer, payer);
        assertEq(p.merchant, merchant);
        assertEq(p.amount, PRICE);
        assertTrue(invoicePay.quoteNonceUsed(merchant, 1));
    }

    function test_agentPaysWithinCap() public {
        _authAgent();
        (Signing.Quote memory q, bytes memory sig) = _signed(keccak256("inv-1"), PRICE, DUE, 1);

        vm.prank(agent);
        invoicePay.pay(_toQuote(q), sig, payer);

        assertEq(token.balanceOf(merchant), PRICE);
        InvoicePay.AgentAuth memory auth = invoicePay.agentAuth(payer, agent, merchant);
        assertEq(auth.spent, PRICE);
        assertEq(auth.spendCap, CAP);
    }

    function test_payWithAuthorization_relayerSubmits() public {
        uint256 deadline = block.timestamp + 1 hours;
        (Signing.Quote memory q, bytes memory sig) = _signed(keccak256("inv-1"), PRICE, DUE, 1);
        Signing.Auth memory a = Signing.Auth({
            from: payer,
            to: address(invoicePay),
            value: PRICE,
            validAfter: 0,
            validBefore: deadline,
            nonce: invoicePay.authorizationNonce(q.invoiceId)
        });
        (uint8 v, bytes32 r, bytes32 s) = Signing.signReceive(vm, payerKey, token.DOMAIN_SEPARATOR(), a);

        vm.prank(relayer);
        invoicePay.payWithAuthorization(_toQuote(q), sig, payer, payer, 0, deadline, v, r, s);

        assertEq(token.balanceOf(merchant), PRICE);
        assertEq(token.balanceOf(payer), 95e6);
        assertTrue(invoicePay.isPaid(q.invoiceId));
    }

    function test_agentPayWithAuthorization_tracksSpend() public {
        _authAgent();
        uint256 deadline = block.timestamp + 1 hours;
        (Signing.Quote memory q, bytes memory sig) = _signed(keccak256("inv-1"), PRICE, DUE, 1);
        Signing.Auth memory a = Signing.Auth({
            from: payer,
            to: address(invoicePay),
            value: PRICE,
            validAfter: 0,
            validBefore: deadline,
            nonce: invoicePay.authorizationNonce(q.invoiceId)
        });
        (uint8 v, bytes32 r, bytes32 s) = Signing.signReceive(vm, payerKey, token.DOMAIN_SEPARATOR(), a);

        vm.prank(relayer);
        invoicePay.payWithAuthorization(_toQuote(q), sig, payer, agent, 0, deadline, v, r, s);

        assertEq(token.balanceOf(merchant), PRICE);
        assertEq(invoicePay.agentAuth(payer, agent, merchant).spent, PRICE);
    }

    // ---------- the 1-wei hole is closed ----------

    function test_tamperedAmount_revertsInvalidSignature() public {
        // Merchant signed 5 tUSD8. Attacker edits the quote to 1 wei and replays it.
        (Signing.Quote memory q, bytes memory sig) = _signed(keccak256("inv-1"), PRICE, DUE, 1);
        q.amount = 1;

        vm.prank(payer);
        vm.expectRevert(abi.encodeWithSelector(InvoicePay.InvalidQuoteSignature.selector, q.invoiceId));
        invoicePay.pay(_toQuote(q), sig, payer);
        assertFalse(invoicePay.isPaid(q.invoiceId));
    }

    function test_tamperedMerchant_revertsInvalidSignature() public {
        (Signing.Quote memory q, bytes memory sig) = _signed(keccak256("inv-1"), PRICE, DUE, 1);
        q.merchant = makeAddr("other-merchant");

        vm.prank(payer);
        vm.expectRevert(abi.encodeWithSelector(InvoicePay.InvalidQuoteSignature.selector, q.invoiceId));
        invoicePay.pay(_toQuote(q), sig, payer);
    }

    function test_wrongSigner_revertsInvalidSignature() public {
        Signing.Quote memory q = _quote(keccak256("inv-1"), PRICE, DUE, 1);
        (, uint256 otherKey) = makeAddrAndKey("attacker");
        bytes memory sig = Signing.signQuote(vm, otherKey, invoicePay.domainSeparator(), q);

        vm.prank(payer);
        vm.expectRevert(abi.encodeWithSelector(InvoicePay.InvalidQuoteSignature.selector, q.invoiceId));
        invoicePay.pay(_toQuote(q), sig, payer);
    }

    // ---------- expiry, replay, nonce ----------

    function test_expiredQuote_reverts() public {
        (Signing.Quote memory q, bytes memory sig) = _signed(keccak256("inv-1"), PRICE, block.timestamp - 1, 1);

        vm.prank(payer);
        vm.expectRevert(abi.encodeWithSelector(InvoicePay.QuoteExpired.selector, q.invoiceId));
        invoicePay.pay(_toQuote(q), sig, payer);
    }

    function test_doublePayment_revertsAlreadyPaid() public {
        (Signing.Quote memory q, bytes memory sig) = _signed(keccak256("inv-1"), PRICE, DUE, 1);
        vm.prank(payer);
        invoicePay.pay(_toQuote(q), sig, payer);

        vm.prank(payer);
        vm.expectRevert(abi.encodeWithSelector(InvoicePay.AlreadyPaid.selector, q.invoiceId));
        invoicePay.pay(_toQuote(q), sig, payer);
    }

    function test_reusedNonce_revertsQuoteNonceUsed() public {
        // Same merchant nonce on a DIFFERENT invoice id: the quote is fresh, but the
        // nonce was already consumed by the first payment.
        (Signing.Quote memory q1, bytes memory sig1) = _signed(keccak256("inv-1"), PRICE, DUE, 1);
        vm.prank(payer);
        invoicePay.pay(_toQuote(q1), sig1, payer);

        (Signing.Quote memory q2, bytes memory sig2) = _signed(keccak256("inv-2"), PRICE, DUE, 1);
        vm.prank(payer);
        vm.expectRevert(abi.encodeWithSelector(InvoicePay.QuoteNonceUsed.selector, merchant, 1));
        invoicePay.pay(_toQuote(q2), sig2, payer);
    }

    function test_zeroAmountQuote_reverts() public {
        (Signing.Quote memory q, bytes memory sig) = _signed(keccak256("inv-1"), 0, DUE, 1);
        vm.prank(payer);
        vm.expectRevert(InvoicePay.ZeroAmount.selector);
        invoicePay.pay(_toQuote(q), sig, payer);
    }

    // ---------- agent authorization rules ----------

    function test_unauthorizedAgent_reverts() public {
        (Signing.Quote memory q, bytes memory sig) = _signed(keccak256("inv-1"), PRICE, DUE, 1);
        vm.prank(agent); // never authorized
        vm.expectRevert(abi.encodeWithSelector(InvoicePay.AgentNotAuthorized.selector, payer, agent, merchant));
        invoicePay.pay(_toQuote(q), sig, payer);
    }

    function test_agentOverCap_reverts() public {
        _authAgent();
        // First payment 5, second 5, third 5, fourth 5 = 20 (cap). Fifth 5 exceeds it.
        for (uint256 i = 0; i < 4; i++) {
            (Signing.Quote memory q, bytes memory sig) =
                _signed(keccak256(abi.encode("inv", i)), PRICE, DUE, i + 1);
            vm.prank(agent);
            invoicePay.pay(_toQuote(q), sig, payer);
        }
        (Signing.Quote memory q5, bytes memory sig5) = _signed(keccak256("inv-5"), PRICE, DUE, 5);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(InvoicePay.SpendCapExceeded.selector, payer, agent, merchant));
        invoicePay.pay(_toQuote(q5), sig5, payer);
    }

    function test_agentExpired_reverts() public {
        vm.prank(payer);
        invoicePay.authorizeAgent(agent, merchant, CAP, uint64(block.timestamp + 1 days));
        vm.warp(block.timestamp + 2 days);

        (Signing.Quote memory q, bytes memory sig) = _signed(keccak256("inv-1"), PRICE, DUE, 1);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(InvoicePay.AgentExpired.selector, payer, agent, merchant));
        invoicePay.pay(_toQuote(q), sig, payer);
    }

    function test_revokedAgent_reverts() public {
        _authAgent();
        vm.prank(payer);
        invoicePay.revokeAgent(agent, merchant);

        (Signing.Quote memory q, bytes memory sig) = _signed(keccak256("inv-1"), PRICE, DUE, 1);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(InvoicePay.AgentWasRevoked.selector, payer, agent, merchant));
        invoicePay.pay(_toQuote(q), sig, payer);
    }

    function test_payerCanStillPayAfterRevokingAgent() public {
        _authAgent();
        vm.prank(payer);
        invoicePay.revokeAgent(agent, merchant);

        (Signing.Quote memory q, bytes memory sig) = _signed(keccak256("inv-1"), PRICE, DUE, 1);
        vm.prank(payer);
        invoicePay.pay(_toQuote(q), sig, payer);
        assertTrue(invoicePay.isPaid(q.invoiceId));
    }

    function test_updateSpendCap_letsAgentContinue() public {
        _authAgent();
        for (uint256 i = 0; i < 4; i++) {
            (Signing.Quote memory q, bytes memory sig) =
                _signed(keccak256(abi.encode("inv", i)), PRICE, DUE, i + 1);
            vm.prank(agent);
            invoicePay.pay(_toQuote(q), sig, payer);
        }
        vm.prank(payer);
        invoicePay.updateSpendCap(agent, merchant, 30e6);
        (Signing.Quote memory q5, bytes memory sig5) = _signed(keccak256("inv-5"), PRICE, DUE, 5);
        vm.prank(agent);
        invoicePay.pay(_toQuote(q5), sig5, payer);
        assertEq(invoicePay.agentAuth(payer, agent, merchant).spent, 25e6);
    }

    function test_authorizeAgent_rejectsZeroCapAndPastExpiry() public {
        vm.prank(payer);
        vm.expectRevert(InvoicePay.InvalidSpendCap.selector);
        invoicePay.authorizeAgent(agent, merchant, 0, uint64(block.timestamp + 1 days));
        vm.prank(payer);
        vm.expectRevert(InvoicePay.InvalidExpiry.selector);
        invoicePay.authorizeAgent(agent, merchant, CAP, uint64(block.timestamp));
    }

    function test_quoteSigner_recoversMerchant() public {
        (Signing.Quote memory q, bytes memory sig) = _signed(keccak256("inv-1"), PRICE, DUE, 1);
        assertEq(invoicePay.quoteSigner(_toQuote(q), sig), merchant);
    }

    function test_constructor_rejectsZeroToken() public {
        vm.expectRevert(InvoicePay.ZeroAddress.selector);
        new InvoicePay(IERC20(address(0)));
    }

    function testFuzz_pay(bytes32 invoiceId, uint256 amount, uint256 nonce) public {
        amount = bound(amount, 1, 100e6);
        nonce = bound(nonce, 1, type(uint256).max);
        vm.assume(invoiceId != bytes32(0));
        (Signing.Quote memory q, bytes memory sig) = _signed(invoiceId, amount, DUE, nonce);
        vm.prank(payer);
        invoicePay.pay(_toQuote(q), sig, payer);
        assertEq(token.balanceOf(merchant), amount);
        assertEq(invoicePay.paymentOf(invoiceId).amount, amount);
    }
}
