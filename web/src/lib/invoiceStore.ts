import type { StoredInvoice } from "./invoice";

/**
 * The invoice board. In-memory, like the relayer's limits: fine for `next start` on
 * one server, and fine for a demo. Move it to a database before you rely on it in
 * production: on serverless every instance has its own copy and loses it on a cold start.
 * Both /api/invoices and /api/relay read from this same module, so the relayer always
 * checks payments against the invoice the merchant actually issued.
 */
const byId = new Map<string, StoredInvoice>();

export function listInvoices(chainId?: number): StoredInvoice[] {
  const all = [...byId.values()].sort((a, b) => b.createdAt - a.createdAt);
  return chainId === undefined ? all : all.filter((i) => i.chainId === chainId);
}

export function getInvoice(invoiceId: string): StoredInvoice | undefined {
  return byId.get(invoiceId.toLowerCase());
}

export function saveInvoice(inv: StoredInvoice): StoredInvoice {
  byId.set(inv.invoiceId.toLowerCase(), inv);
  if (byId.size > 10_000) {
    const oldest = [...byId.values()].sort((a, b) => a.createdAt - b.createdAt)[0];
    if (oldest) byId.delete(oldest.invoiceId.toLowerCase());
  }
  return inv;
}
