import { NextResponse } from "next/server";
import { isAddress, isHex, recoverTypedDataAddress, type Hex } from "viem";
import { invoiceQuoteTypedData } from "@aevum-kit/aevum";
import { networkByChainId } from "@/lib/env";
import { getInvoice, listInvoices, saveInvoice } from "@/lib/invoiceStore";
import type { StoredInvoice } from "@/lib/invoice";

/**
 * The invoice board: merchants publish signed quotes here, payers and agents read them.
 * The contract is the source of truth for payment; this board is only discovery.
 * A quote is accepted only if its EIP-712 signature recovers the merchant it names,
 * so nobody can publish a fake invoice in someone else's name.
 */
export const runtime = "nodejs";

const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function GET(req: Request) {
  const chainId = new URL(req.url).searchParams.get("chainId");
  return NextResponse.json({ invoices: listInvoices(chainId ? Number(chainId) : undefined) });
}

export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return fail("Invalid JSON.");
  }
  const { invoiceId, merchant, amount, dueAt, memo, memoHash, nonce, signature, chainId } = body;
  if (
    !(typeof invoiceId === "string" && isHex(invoiceId) && invoiceId.length === 66) ||
    !(typeof merchant === "string" && isAddress(merchant)) ||
    !(typeof amount === "string" && /^\d+(\.\d{1,6})?$/.test(amount) && Number(amount) > 0) ||
    !(typeof dueAt === "number" && Number.isInteger(dueAt) && dueAt > Math.floor(Date.now() / 1000)) ||
    !(typeof memo === "string" && memo.length <= 200) ||
    !(typeof memoHash === "string" && isHex(memoHash) && memoHash.length === 66) ||
    !(typeof nonce === "string" && /^\d{1,78}$/.test(nonce)) ||
    !(typeof signature === "string" && isHex(signature) && signature.length === 132) ||
    !(typeof chainId === "number" && Number.isInteger(chainId))
  ) {
    return fail("Malformed invoice.");
  }
  const net = networkByChainId(chainId);
  if (!net?.invoicePay) return fail("This network has no InvoicePay contract configured.");
  if (getInvoice(invoiceId)) return fail("An invoice with this id already exists.", 409);

  // The signature must recover the merchant it names. Anything else is a forgery.
  let signer: string;
  try {
    signer = await recoverTypedDataAddress({
      ...invoiceQuoteTypedData(chainId, net.invoicePay, {
        invoiceId: invoiceId as Hex,
        merchant: merchant as `0x${string}`,
        amount: BigInt(Math.round(Number(amount) * 1_000_000)),
        dueAt: BigInt(dueAt),
        memoHash: memoHash as Hex,
        nonce: BigInt(nonce),
      }),
      signature: signature as Hex,
    });
  } catch {
    return fail("Invalid signature.");
  }
  if (signer.toLowerCase() !== (merchant as string).toLowerCase()) {
    return fail("The signature doesn't match the merchant.");
  }

  const inv: StoredInvoice = {
    invoiceId: invoiceId as Hex,
    merchant: merchant as `0x${string}`,
    amount,
    dueAt,
    memo,
    memoHash: memoHash as Hex,
    nonce,
    signature: signature as Hex,
    chainId,
    createdAt: Date.now(),
  };
  saveInvoice(inv);
  return NextResponse.json({ invoice: inv }, { status: 201 });
}
