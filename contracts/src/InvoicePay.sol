// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/// @notice EIP-3009 (USDC-style) signed transfers. tUSD8 on Aevum implements this.
interface IERC3009 {
    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;
}

/// @title InvoicePay
/// @notice Stablecoin invoices that an AI agent can pay on a payer's behalf, gasless.
///         A merchant signs an invoice quote (EIP-712: invoice id, amount, due date,
///         memo hash, nonce). The contract pays EXACTLY the quoted amount, never what
///         the caller asks for: this closes the hole in the starter kit's Checkout,
///         where anyone could mark any order paid for 1 wei.
///
///         The payer authorizes an agent per merchant with a spend cap and an expiry,
///         and can revoke it at any time. Every payment is checked against that
///         authorization (cap, expiry, revocation) and recorded on chain, so the
///         agent is a scoped session key, not an open wallet.
///
///         Two ways to pay, mirroring Checkout:
///          1. `pay`: the payer (or their authorized agent) approves this contract,
///             then calls `pay`. The caller pays gas.
///          2. `payWithAuthorization`: the payer signs an EIP-3009 message off-chain
///             and anyone (the agent, a relayer) submits it. The payer needs no gas.
contract InvoicePay is EIP712 {
    using SafeERC20 for IERC20;

    /// @notice A merchant-signed invoice quote. The merchant picks `nonce` (unique per
    ///         merchant); the contract refuses to settle the same nonce twice.
    struct Quote {
        bytes32 invoiceId;
        address merchant;
        uint256 amount;
        uint256 dueAt;
        bytes32 memoHash;
        uint256 nonce;
    }

    struct Payment {
        address payer;
        address merchant;
        uint64 paidAt;
        uint256 amount;
    }

    struct AgentAuth {
        uint256 spendCap;
        uint256 spent;
        uint64 expiry;
        bool revoked;
    }

    bytes32 public constant QUOTE_TYPEHASH = keccak256(
        "InvoiceQuote(bytes32 invoiceId,address merchant,uint256 amount,uint256 dueAt,bytes32 memoHash,uint256 nonce)"
    );

    IERC20 public immutable token;

    mapping(bytes32 invoiceId => Payment) private _payments;
    mapping(address merchant => mapping(uint256 nonce => bool used)) private _usedQuoteNonces;
    mapping(address payer => mapping(address agent => mapping(address merchant => AgentAuth))) private _agents;

    event InvoicePaid(
        bytes32 indexed invoiceId, address indexed payer, address indexed merchant, uint256 amount, address agent
    );
    event AgentAuthorized(
        address indexed payer, address indexed agent, address indexed merchant, uint256 spendCap, uint64 expiry
    );
    event AgentRevoked(address indexed payer, address indexed agent, address indexed merchant);
    event SpendCapUpdated(address indexed payer, address indexed agent, address indexed merchant, uint256 spendCap);

    error AlreadyPaid(bytes32 invoiceId);
    error ZeroAmount();
    error ZeroAddress();
    error QuoteExpired(bytes32 invoiceId);
    error InvalidQuoteSignature(bytes32 invoiceId);
    error QuoteNonceUsed(address merchant, uint256 nonce);
    error AgentNotAuthorized(address payer, address agent, address merchant);
    error AgentExpired(address payer, address agent, address merchant);
    error AgentWasRevoked(address payer, address agent, address merchant);
    error SpendCapExceeded(address payer, address agent, address merchant);
    error InvalidSpendCap();
    error InvalidExpiry();

    constructor(IERC20 token_) EIP712("InvoicePay", "1") {
        if (address(token_) == address(0)) revert ZeroAddress();
        token = token_;
    }

    // ---------- agent authorization (payer side) ----------

    /// @notice Trust `agent` to pay invoices from `merchant` for you, up to `spendCap`
    ///         total, until `expiry`. The agent never holds your funds: it can only
    ///         move them through this contract, within the cap, before expiry.
    function authorizeAgent(address agent, address merchant, uint256 spendCap, uint64 expiry) external {
        if (agent == address(0) || merchant == address(0)) revert ZeroAddress();
        if (spendCap == 0) revert InvalidSpendCap();
        if (expiry <= block.timestamp) revert InvalidExpiry();
        _agents[msg.sender][agent][merchant] =
            AgentAuth({spendCap: spendCap, spent: 0, expiry: expiry, revoked: false});
        emit AgentAuthorized(msg.sender, agent, merchant, spendCap, expiry);
    }

    /// @notice Raise or lower an agent's cap. Spent so far is kept.
    function updateSpendCap(address agent, address merchant, uint256 spendCap) external {
        if (spendCap == 0) revert InvalidSpendCap();
        AgentAuth storage auth = _agents[msg.sender][agent][merchant];
        if (auth.expiry == 0) revert AgentNotAuthorized(msg.sender, agent, merchant);
        auth.spendCap = spendCap;
        emit SpendCapUpdated(msg.sender, agent, merchant, spendCap);
    }

    /// @notice Cut an agent off immediately. Payments already made stay made.
    function revokeAgent(address agent, address merchant) external {
        AgentAuth storage auth = _agents[msg.sender][agent][merchant];
        if (auth.expiry == 0) revert AgentNotAuthorized(msg.sender, agent, merchant);
        auth.revoked = true;
        emit AgentRevoked(msg.sender, agent, merchant);
    }

    function agentAuth(address payer, address agent, address merchant) external view returns (AgentAuth memory) {
        return _agents[payer][agent][merchant];
    }

    /// @notice This contract's EIP-712 domain separator (name "InvoicePay", version "1").
    ///         The merchant wallet signs quotes against it.
    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    // ---------- payments ----------

    /// @notice Pay a merchant-signed invoice with tokens the payer approved to this contract.
    /// @dev `payer` is who funds it. If the caller is not the payer, the caller must be an
    ///      agent the payer authorized for this merchant, within cap and expiry.
    function pay(Quote calldata quote, bytes calldata merchantSig, address payer) external {
        address agent = msg.sender == payer ? address(0) : msg.sender;
        _checkAgent(payer, agent, quote.merchant, quote.amount);
        _validateQuote(quote, merchantSig);
        _record(quote, payer, agent);
        token.safeTransferFrom(payer, quote.merchant, quote.amount);
    }

    /// @notice Pay a merchant-signed invoice with an EIP-3009 `ReceiveWithAuthorization`
    ///         signed by the payer. Anyone (the agent, a relayer) may submit it; the payer
    ///         needs no native gas. `agent` is the recorded decision-maker and must be the
    ///         payer or an agent the payer authorized for this merchant.
    /// @dev The signed nonce must be `authorizationNonce(invoiceId)`. That ties the
    ///      signature to this invoice, so a relayer can't reuse it to pay anything else.
    ///      `to` in the signed message must be this contract.
    function payWithAuthorization(
        Quote calldata quote,
        bytes calldata merchantSig,
        address payer,
        address agent,
        uint256 validAfter,
        uint256 validBefore,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external {
        _checkAgent(payer, agent, quote.merchant, quote.amount);
        _validateQuote(quote, merchantSig);
        _record(quote, payer, agent);
        _receiveAndForward(quote, payer, validAfter, validBefore, v, r, s);
    }

    function _receiveAndForward(
        Quote calldata quote,
        address payer,
        uint256 validAfter,
        uint256 validBefore,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) private {
        bytes32 nonce = authorizationNonce(quote.invoiceId);
        IERC3009(address(token)).receiveWithAuthorization(
            payer, address(this), quote.amount, validAfter, validBefore, nonce, v, r, s
        );
        token.safeTransfer(quote.merchant, quote.amount);
    }

    /// @notice The EIP-3009 nonce a payer must sign to pay `invoiceId` through this contract.
    function authorizationNonce(bytes32 invoiceId) public view returns (bytes32) {
        return keccak256(abi.encode(address(this), invoiceId));
    }

    function paymentOf(bytes32 invoiceId) external view returns (Payment memory) {
        return _payments[invoiceId];
    }

    function isPaid(bytes32 invoiceId) external view returns (bool) {
        return _payments[invoiceId].payer != address(0);
    }

    function quoteNonceUsed(address merchant, uint256 nonce) external view returns (bool) {
        return _usedQuoteNonces[merchant][nonce];
    }

    /// @notice Recover the merchant who signed `quote`. Used by the web UI and the agent
    ///         to verify an invoice before anyone signs or pays.
    function quoteSigner(Quote calldata quote, bytes calldata merchantSig) external view returns (address) {
        return ECDSA.recover(_hashTypedDataV4(_quoteHash(quote)), merchantSig);
    }

    function _quoteHash(Quote calldata quote) private pure returns (bytes32) {
        return keccak256(
            abi.encode(
                QUOTE_TYPEHASH, quote.invoiceId, quote.merchant, quote.amount, quote.dueAt, quote.memoHash, quote.nonce
            )
        );
    }

    function _validateQuote(Quote calldata quote, bytes calldata merchantSig) private view {
        if (quote.amount == 0) revert ZeroAmount();
        if (quote.merchant == address(0)) revert ZeroAddress();
        if (_payments[quote.invoiceId].payer != address(0)) revert AlreadyPaid(quote.invoiceId);
        if (quote.dueAt < block.timestamp) revert QuoteExpired(quote.invoiceId);
        if (_usedQuoteNonces[quote.merchant][quote.nonce]) {
            revert QuoteNonceUsed(quote.merchant, quote.nonce);
        }
        address signer = ECDSA.recover(_hashTypedDataV4(_quoteHash(quote)), merchantSig);
        if (signer != quote.merchant) revert InvalidQuoteSignature(quote.invoiceId);
    }

    function _checkAgent(address payer, address agent, address merchant, uint256 amount) private view {
        if (agent == address(0) || agent == payer) return;
        AgentAuth storage auth = _agents[payer][agent][merchant];
        if (auth.expiry == 0 || auth.spendCap == 0) revert AgentNotAuthorized(payer, agent, merchant);
        if (auth.revoked) revert AgentWasRevoked(payer, agent, merchant);
        if (block.timestamp > auth.expiry) revert AgentExpired(payer, agent, merchant);
        if (auth.spent + amount > auth.spendCap) revert SpendCapExceeded(payer, agent, merchant);
    }

    function _record(Quote calldata quote, address payer, address agent) private {
        _usedQuoteNonces[quote.merchant][quote.nonce] = true;
        _payments[quote.invoiceId] = Payment({
            payer: payer, merchant: quote.merchant, paidAt: uint64(block.timestamp), amount: quote.amount
        });
        if (agent != address(0) && agent != payer) {
            _agents[payer][agent][quote.merchant].spent += quote.amount;
        }
        emit InvoicePaid(quote.invoiceId, payer, quote.merchant, quote.amount, agent);
    }
}
