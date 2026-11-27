import { keccak256, toHex, type Hex } from "viem";
import { memoHash, quoteOf, type StoredInvoice } from "@aevum-kit/aevum";

export { memoHash, quoteOf, type StoredInvoice };

export function newInvoiceId(): Hex {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return keccak256(toHex(bytes));
}

export function newQuoteNonce(): bigint {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return BigInt(`0x${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")}`);
}

/** Short, human-friendly label for a bytes32 invoice id. */
export function invoiceLabel(invoiceId: Hex): string {
  return `#${invoiceId.slice(2, 6).toUpperCase()}-${invoiceId.slice(-4).toUpperCase()}`;
}

export function dueLabel(dueAt: number, nowMs = Date.now()): string {
  const left = dueAt * 1000 - nowMs;
  if (left <= 0) return "expired";
  const hours = left / 3_600_000;
  if (hours < 1) return `${Math.max(1, Math.round(left / 60_000))} min left`;
  if (hours < 48) return `${Math.round(hours)} h left`;
  return `${Math.round(hours / 24)} days left`;
}
