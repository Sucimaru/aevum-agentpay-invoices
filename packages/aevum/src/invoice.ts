import { keccak256, parseAbi, toHex, type Address, type Hex } from "viem";

/** EIP-712 domain of InvoicePay (name "InvoicePay", version "1"). */
export function invoicePayDomain(chainId: number, verifyingContract: Address) {
  return { name: "InvoicePay", version: "1", chainId, verifyingContract } as const;
}

/** A merchant-signed invoice quote. `nonce` is picked by the merchant, unique per merchant. */
export interface InvoiceQuote {
  invoiceId: Hex;
  merchant: Address;
  amount: bigint;
  dueAt: bigint;
  memoHash: Hex;
  nonce: bigint;
}

/**
 * An invoice as the app stores it: the merchant-signed quote plus the human-readable
 * memo. The contract only ever sees the quote; the memo lives here so the invoice
 * reads like an invoice, not a hash.
 */
export interface StoredInvoice {
  invoiceId: Hex;
  merchant: Address;
  amount: string; // tUSD8, decimal string ("5.00")
  dueAt: number; // unix seconds
  memo: string;
  memoHash: Hex;
  nonce: string; // uint256 decimal string
  signature: Hex; // merchant's EIP-712 signature over the quote
  chainId: number;
  createdAt: number; // unix ms
}

export function quoteOf(inv: StoredInvoice): InvoiceQuote {
  return {
    invoiceId: inv.invoiceId,
    merchant: inv.merchant,
    amount: BigInt(Math.round(Number(inv.amount) * 1_000_000)),
    dueAt: BigInt(inv.dueAt),
    memoHash: inv.memoHash,
    nonce: BigInt(inv.nonce),
  };
}

export function memoHash(memo: string): Hex {
  return keccak256(toHex(memo));
}

/** EIP-712 types for the message a merchant signs to issue an invoice quote. */
export const invoiceQuoteTypes = {
  InvoiceQuote: [
    { name: "invoiceId", type: "bytes32" },
    { name: "merchant", type: "address" },
    { name: "amount", type: "uint256" },
    { name: "dueAt", type: "uint256" },
    { name: "memoHash", type: "bytes32" },
    { name: "nonce", type: "uint256" },
  ],
} as const;

/**
 * Typed data for `signTypedData` (viem / wagmi). Pass the result straight to the wallet.
 *
 *   const sig = await walletClient.signTypedData({ account, ...invoiceQuoteTypedData(...) })
 */
export function invoiceQuoteTypedData(chainId: number, verifyingContract: Address, message: InvoiceQuote) {
  return {
    domain: invoicePayDomain(chainId, verifyingContract),
    types: invoiceQuoteTypes,
    primaryType: "InvoiceQuote" as const,
    message,
  };
}

/** ABI of contracts/src/InvoicePay.sol. */
export const invoicePayAbi = parseAbi([
  "function token() view returns (address)",
  "function domainSeparator() view returns (bytes32)",
  "function authorizeAgent(address agent, address merchant, uint256 spendCap, uint64 expiry)",
  "function updateSpendCap(address agent, address merchant, uint256 spendCap)",
  "function revokeAgent(address agent, address merchant)",
  "function agentAuth(address payer, address agent, address merchant) view returns ((uint256 spendCap, uint256 spent, uint64 expiry, bool revoked))",
  "function pay((bytes32 invoiceId, address merchant, uint256 amount, uint256 dueAt, bytes32 memoHash, uint256 nonce) quote, bytes merchantSig, address payer)",
  "function payWithAuthorization((bytes32 invoiceId, address merchant, uint256 amount, uint256 dueAt, bytes32 memoHash, uint256 nonce) quote, bytes merchantSig, address payer, address agent, uint256 validAfter, uint256 validBefore, uint8 v, bytes32 r, bytes32 s)",
  "function authorizationNonce(bytes32 invoiceId) view returns (bytes32)",
  "function paymentOf(bytes32 invoiceId) view returns ((address payer, address merchant, uint64 paidAt, uint256 amount))",
  "function isPaid(bytes32 invoiceId) view returns (bool)",
  "function quoteNonceUsed(address merchant, uint256 nonce) view returns (bool)",
  "function quoteSigner((bytes32 invoiceId, address merchant, uint256 amount, uint256 dueAt, bytes32 memoHash, uint256 nonce) quote, bytes merchantSig) view returns (address)",
  "event InvoicePaid(bytes32 indexed invoiceId, address indexed payer, address indexed merchant, uint256 amount, address agent)",
  "event AgentAuthorized(address indexed payer, address indexed agent, address indexed merchant, uint256 spendCap, uint64 expiry)",
  "event AgentRevoked(address indexed payer, address indexed agent, address indexed merchant)",
  "event SpendCapUpdated(address indexed payer, address indexed agent, address indexed merchant, uint256 spendCap)",
  "error AlreadyPaid(bytes32 invoiceId)",
  "error ZeroAmount()",
  "error ZeroAddress()",
  "error QuoteExpired(bytes32 invoiceId)",
  "error InvalidQuoteSignature(bytes32 invoiceId)",
  "error QuoteNonceUsed(address merchant, uint256 nonce)",
  "error AgentNotAuthorized(address payer, address agent, address merchant)",
  "error AgentExpired(address payer, address agent, address merchant)",
  "error AgentWasRevoked(address payer, address agent, address merchant)",
  "error SpendCapExceeded(address payer, address agent, address merchant)",
  "error InvalidSpendCap()",
  "error InvalidExpiry()",
]);

export const invoicePaidEvent = invoicePayAbi.find(
  (e) => e.type === "event" && e.name === "InvoicePaid",
) as Extract<(typeof invoicePayAbi)[number], { type: "event"; name: "InvoicePaid" }>;
