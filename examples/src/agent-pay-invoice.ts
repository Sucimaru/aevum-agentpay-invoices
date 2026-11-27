/**
 * The AgentPay agent: it pays merchant-signed invoices on a payer's behalf, gasless.
 *
 *   1. Read open invoices from the web app's board (`/api/invoices`).
 *   2. For each one, VERIFY before anything is signed:
 *      - the merchant's EIP-712 quote signature recovers the merchant,
 *      - the invoice is not expired and not already paid,
 *      - this agent is authorized by the payer for this merchant, within its
 *        spend cap and expiry, and not revoked,
 *      - the payer holds enough tUSD8 and approved InvoicePay.
 *      Anything that fails is REJECTED with a reason, and never signed.
 *   3. For an invoice that passes, the agent signs an EIP-3009 authorization
 *      with the payer's SESSION key and hands it to the relayer, which submits
 *      InvoicePay.payWithAuthorization and pays the gas. The payer never sends
 *      a transaction. If the relayer is down, the agent falls back to calling
 *      InvoicePay.pay itself (the agent pays gas, the funds still come from
 *      the payer through the on-chain authorization).
 *
 * The session key is the point: the payer authorized this agent on chain with a
 * spend cap and an expiry, and can revoke it at any time. The key can only move
 * funds through InvoicePay, to allowlisted merchants, within the cap. It is
 * useless anywhere else.
 *
 *   pnpm example agent-pay-invoice        # pay every open invoice that passes verification
 *   INVOICE_ID=0x… pnpm example agent-pay-invoice
 *   DRY_RUN=1 pnpm example agent-pay-invoice   # verify only, sign nothing
 *
 * Env (examples/.env, never commit it): RPC_URL, INVOICEPAY_ADDRESS, PAYER_KEY
 * (the payer's session key), AGENT_KEY (the agent's own key; its address must be
 * authorized by the payer), API_URL (the web app, default http://localhost:3000).
 * Use throwaway TEST wallets, never a wallet that holds real funds.
 */
import {
  createPublicClient,
  createWalletClient,
  formatUnits,
  http,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  authorizationWindow,
  checkoutTypedData,
  eip3009Abi,
  erc20Abi,
  invoicePayAbi,
  quoteOf,
  txUrl,
  type StoredInvoice,
} from "@aevum-kit/aevum";
import { connect, requiredAddress, requiredKey } from "./env";

const { client, chain, rpcUrl } = await connect();
const invoicePay = requiredAddress("INVOICEPAY_ADDRESS");
const payer = privateKeyToAccount(requiredKey("PAYER_KEY"));
const agent = privateKeyToAccount(requiredKey("AGENT_KEY"));
const apiUrl = (process.env.API_URL ?? "http://localhost:3000").replace(/\/+$/, "");
const dryRun = process.env.DRY_RUN === "1";
const onlyId = process.env.INVOICE_ID?.toLowerCase();

const token = await client.readContract({ address: invoicePay, abi: invoicePayAbi, functionName: "token" });
const decimals = await client.readContract({ address: token, abi: erc20Abi, functionName: "decimals" });

const res = await fetch(`${apiUrl}/api/invoices?chainId=${chain.id}`);
if (!res.ok) throw new Error(`Invoice board unreachable at ${apiUrl} (HTTP ${res.status}). Is the web app running?`);
const { invoices } = (await res.json()) as { invoices: StoredInvoice[] };
const open = invoices.filter((i) => !onlyId || i.invoiceId.toLowerCase() === onlyId);
console.log(`Agent ${agent.address} on chain ${chain.id} (${rpcUrl}). ${open.length} invoice(s) to review.`);

let paid = 0;
let rejected = 0;

for (const inv of open) {
  const quote = quoteOf(inv);
  const tag = `${inv.memo} (${inv.invoiceId.slice(0, 10)}…)`;
  const reject = (reason: string) => {
    rejected++;
    console.log(`REJECT ${tag}: ${reason}`);
  };

  if (await client.readContract({ address: invoicePay, abi: invoicePayAbi, functionName: "isPaid", args: [inv.invoiceId] })) {
    console.log(`SKIP ${tag}: already paid.`);
    continue;
  }
  const signer = await client.readContract({
    address: invoicePay,
    abi: invoicePayAbi,
    functionName: "quoteSigner",
    args: [quote, inv.signature],
  });
  if (signer.toLowerCase() !== inv.merchant.toLowerCase()) {
    reject(`quote signature recovers ${signer}, not the merchant ${inv.merchant}.`);
    continue;
  }
  if (quote.dueAt * 1000n < BigInt(Date.now())) {
    reject(`quote expired (due ${new Date(Number(quote.dueAt) * 1000).toISOString()}).`);
    continue;
  }
  const auth = await client.readContract({
    address: invoicePay,
    abi: invoicePayAbi,
    functionName: "agentAuth",
    args: [payer.address, agent.address, inv.merchant],
  });
  if (auth.expiry === 0n || auth.spendCap === 0n) {
    reject(`agent is not authorized by ${payer.address} for merchant ${inv.merchant}.`);
    continue;
  }
  if (auth.revoked) {
    reject("agent authorization was revoked by the payer.");
    continue;
  }
  if (auth.expiry * 1000n < BigInt(Date.now())) {
    reject(`agent authorization expired ${new Date(Number(auth.expiry) * 1000).toISOString()}.`);
    continue;
  }
  if (auth.spent + quote.amount > auth.spendCap) {
    reject(
      `spend cap exceeded: cap ${formatUnits(auth.spendCap, decimals)}, spent ${formatUnits(auth.spent, decimals)}, invoice ${formatUnits(quote.amount, decimals)}.`,
    );
    continue;
  }
  const balance = await client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [payer.address] });
  if (balance < quote.amount) {
    reject(`payer balance ${formatUnits(balance, decimals)} is below the invoice ${formatUnits(quote.amount, decimals)}.`);
    continue;
  }
  const allowance = await client.readContract({
    address: token,
    abi: erc20Abi,
    functionName: "allowance",
    args: [payer.address, invoicePay],
  });
  if (allowance < quote.amount) {
    reject(`payer approved only ${formatUnits(allowance, decimals)} to InvoicePay; the invoice needs ${formatUnits(quote.amount, decimals)}.`);
    continue;
  }
  const nonce = await client.readContract({ address: invoicePay, abi: invoicePayAbi, functionName: "authorizationNonce", args: [inv.invoiceId] });
  const used = await client.readContract({
    address: token,
    abi: eip3009Abi,
    functionName: "authorizationState",
    args: [payer.address, nonce],
  });
  if (used) {
    reject("EIP-3009 authorization for this invoice was already used.");
    continue;
  }

  console.log(
    `PAY ${tag}: ${formatUnits(quote.amount, decimals)} tUSD8 to ${inv.merchant} ` +
      `(cap ${formatUnits(auth.spendCap, decimals)}, spent ${formatUnits(auth.spent, decimals)}).`,
  );
  if (dryRun) {
    console.log("DRY RUN: not signing anything.");
    continue;
  }

  // 1. The payer's session key signs the EIP-3009 authorization (off-chain, free).
  const { validAfter, validBefore } = authorizationWindow(600);
  const signature = await payer.signTypedData(
    checkoutTypedData(chain.id, token, { from: payer.address, to: invoicePay, value: quote.amount, validAfter, validBefore, nonce }),
  );

  // 2. Hand it to the relayer.
  const relayRes = await fetch(`${apiUrl}/api/relay`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      kind: "invoicepay",
      chainId: chain.id,
      invoiceId: inv.invoiceId,
      merchant: inv.merchant,
      amount: quote.amount.toString(),
      dueAt: inv.dueAt.toString(),
      memoHash: inv.memoHash,
      nonce: inv.nonce.toString(),
      merchantSig: inv.signature,
      payer: payer.address,
      agent: agent.address,
      validAfter: validAfter.toString(),
      validBefore: validBefore.toString(),
      signature,
    }),
  });
  const relayData = (await relayRes.json()) as { hash?: Hex; error?: string };
  if (relayRes.ok && relayData.hash) {
    const receipt = await client.waitForTransactionReceipt({ hash: relayData.hash });
    console.log(`PAID (relayer) ${tag}: ${receipt.status} in block ${receipt.blockNumber}. ${chain.id === 44005 ? txUrl(relayData.hash) : `tx ${relayData.hash}`}`);
    paid++;
    continue;
  }
  console.log(`Relayer refused (${relayData.error ?? `HTTP ${relayRes.status}`}). Falling back to paying directly as the agent.`);

  // 3. Fallback: the agent submits InvoicePay.pay itself and pays the gas.
  const agentClient = createWalletClient({ account: agent, chain, transport: http(rpcUrl) });
  const call = {
    account: agent,
    address: invoicePay,
    abi: invoicePayAbi,
    functionName: "pay",
    args: [quote, inv.signature, payer.address],
  } as const;
  await client.simulateContract(call);
  const hash = await agentClient.writeContract({ ...call, type: "legacy" });
  const receipt = await client.waitForTransactionReceipt({ hash });
  console.log(`PAID (agent tx) ${tag}: ${receipt.status} in block ${receipt.blockNumber}. ${chain.id === 44005 ? txUrl(hash) : `tx ${hash}`}`);
  paid++;
}

console.log(`Done. Paid ${paid}, rejected ${rejected}, ${open.length - paid - rejected} skipped.`);
