/**
 * Demo setup for the LIVE Aevum testnet (one-off, test wallets only).
 *
 *   1. Payer authorizes the agent for the merchant (spend cap 5 tUSD8, 30 days).
 *   2. Payer approves InvoicePay for 5 tUSD8 (the agent script requires allowance).
 *   3. Merchant signs an EIP-712 quote for a 1 tUSD8 invoice and publishes it
 *      to the web app's invoice board.
 *
 * Env (examples/.env, never commit it): RPC_URL, INVOICEPAY_ADDRESS,
 * PAYER_KEY, AGENT_KEY, MERCHANT_KEY, API_URL. All throwaway TEST wallets.
 *
 *   pnpm tsx --env-file-if-exists=.env src/demo-setup-live.ts
 */
import { createPublicClient, createWalletClient, formatUnits, http, keccak256, toHex, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { erc20Abi, invoicePayAbi, invoiceQuoteTypedData, memoHash } from "@aevum-kit/aevum";
import { connect, requiredAddress, requiredKey } from "./env";

const { client, chain, rpcUrl } = await connect();
const invoicePay = requiredAddress("INVOICEPAY_ADDRESS");
const payer = privateKeyToAccount(requiredKey("PAYER_KEY"));
const agent = privateKeyToAccount(requiredKey("AGENT_KEY"));
const merchant = privateKeyToAccount(requiredKey("MERCHANT_KEY"));
const apiUrl = (process.env.API_URL ?? "http://localhost:3000").replace(/\/+$/, "");

const token = await client.readContract({ address: invoicePay, abi: invoicePayAbi, functionName: "token" });
const decimals = await client.readContract({ address: token, abi: erc20Abi, functionName: "decimals" });
console.log(`Chain ${chain.id} (${rpcUrl}). InvoicePay ${invoicePay}.`);
console.log(`Payer ${payer.address}, agent ${agent.address}, merchant ${merchant.address}.`);

const payerClient = createWalletClient({ account: payer, chain, transport: http(rpcUrl) });
const expiry = BigInt(Math.floor(Date.now() / 1000) + 30 * 24 * 3600);
const cap = 5_000_000n; // 5 tUSD8

// 1. Authorize the agent.
{
  const hash = await payerClient.writeContract({
    account: payer,
    address: invoicePay,
    abi: invoicePayAbi,
    functionName: "authorizeAgent",
    args: [agent.address, merchant.address, cap, Number(expiry)],
    type: "legacy",
  });
  const receipt = await client.waitForTransactionReceipt({ hash });
  console.log(`authorizeAgent: ${receipt.status} block ${receipt.blockNumber} tx ${hash}`);
}

// 2. Approve InvoicePay.
{
  const hash = await payerClient.writeContract({
    account: payer,
    address: token,
    abi: erc20Abi,
    functionName: "approve",
    args: [invoicePay, cap],
    type: "legacy",
  });
  const receipt = await client.waitForTransactionReceipt({ hash });
  console.log(`approve 5 tUSD8: ${receipt.status} block ${receipt.blockNumber} tx ${hash}`);
}

// 3. Merchant signs the quote and publishes the invoice.
const invoiceId = keccak256(toHex("agentpay-live-demo-1"));
const memo = "AgentPay live demo invoice #1";
const quote = {
  invoiceId,
  merchant: merchant.address,
  amount: 1_000_000n, // 1 tUSD8
  dueAt: BigInt(Math.floor(Date.now() / 1000) + 7 * 24 * 3600),
  memoHash: memoHash(memo),
  nonce: 1n,
};
const signature = await merchant.signTypedData({
  ...invoiceQuoteTypedData(chain.id, invoicePay, quote),
});
console.log(`Quote signed. invoiceId ${invoiceId}, amount ${formatUnits(quote.amount, decimals)} tUSD8.`);

const res = await fetch(`${apiUrl}/api/invoices`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    invoiceId,
    merchant: merchant.address,
    amount: "1.000000",
    dueAt: Number(quote.dueAt),
    memo,
    memoHash: quote.memoHash,
    nonce: "1",
    signature,
    chainId: chain.id,
  }),
});
const data = await res.json();
if (!res.ok) throw new Error(`POST /api/invoices failed HTTP ${res.status}: ${JSON.stringify(data)}`);
console.log(`Invoice published (HTTP ${res.status}). Agent can now pay it: pnpm example agent-pay-invoice`);
