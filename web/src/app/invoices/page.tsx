"use client";

import {
  authorizationWindow,
  checkoutTypedData,
  erc20Abi,
  invoicePayAbi,
  invoiceQuoteTypedData,
  txUrl,
} from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { formatUnits, isAddress, parseUnits, type Address, type Hash, type Hex } from "viem";
import { useAccount, useConfig, useReadContract } from "wagmi";
import { readContract, signTypedData, simulateContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { useToken } from "@/components/useToken";
import { useNetwork } from "@/lib/network";
import { explain } from "@/lib/errors";
import { dueLabel, invoiceLabel, memoHash, newInvoiceId, newQuoteNonce, quoteOf, type StoredInvoice } from "@/lib/invoice";
import { short } from "@/lib/order";

type Mode = "gasless" | "standard";
type Phase = "idle" | "working" | "done" | "error";

async function fetchInvoices(chainId: number): Promise<StoredInvoice[]> {
  const res = await fetch(`/api/invoices?chainId=${chainId}`);
  const data = (await res.json()) as { invoices?: StoredInvoice[] };
  return data.invoices ?? [];
}

export default function InvoicesPage() {
  const { net } = useNetwork();
  const appChain = net.chain;
  const invoicePayAddress = net.invoicePay;
  const config = useConfig();
  const { address, isConnected, chainId } = useAccount();
  const onChain = isConnected && chainId === appChain.id;
  const token = useToken();

  const [amount, setAmount] = useState("5.00");
  const [dueDays, setDueDays] = useState("7");
  const [memo, setMemo] = useState("Consulting, November");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createdId, setCreatedId] = useState<Hex | null>(null);

  const invoices = useQuery({
    queryKey: ["invoices", appChain.id],
    queryFn: () => fetchInvoices(appChain.id),
    refetchInterval: 10_000,
  });

  async function onCreate() {
    if (!address || !invoicePayAddress) return;
    setCreateError(null);
    setCreating(true);
    try {
      const quote = {
        invoiceId: newInvoiceId(),
        merchant: address,
        amount: parseUnits(amount || "0", token.decimals),
        dueAt: BigInt(Math.floor(Date.now() / 1000) + Math.max(1, Number(dueDays) || 1) * 86_400),
        memoHash: memoHash(memo),
        nonce: newQuoteNonce(),
      };
      const signature = await signTypedData(config, {
        account: address,
        ...invoiceQuoteTypedData(appChain.id, invoicePayAddress, quote),
      });
      const res = await fetch("/api/invoices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          invoiceId: quote.invoiceId,
          merchant: address,
          amount,
          dueAt: Number(quote.dueAt),
          memo,
          memoHash: quote.memoHash,
          nonce: quote.nonce.toString(),
          signature,
          chainId: appChain.id,
        }),
      });
      const data = (await res.json()) as { invoice?: StoredInvoice; error?: string };
      if (!res.ok || !data.invoice) throw new Error(data.error ?? "The invoice board didn't accept it.");
      setCreatedId(quote.invoiceId);
      await invoices.refetch();
    } catch (e) {
      setCreateError(explain(e));
    } finally {
      setCreating(false);
    }
  }

  const createDisabled = !onChain || !invoicePayAddress || creating || !(Number(amount) > 0);

  return (
    <main className="shell">
      <div className="page-head">
        <div>
          <p className="eyebrow">AgentPay · InvoicePay.sol</p>
          <h1>Invoices an agent can pay</h1>
          <p className="lede">
            A merchant signs an invoice quote (EIP-712). The contract pays exactly the quoted amount, never what the caller asks
            for. A payer can authorize an AI agent with a spend cap and an expiry, and revoke it at any time.
          </p>
        </div>
      </div>

      {!invoicePayAddress && (
        <div className="notice warn" role="status">
          <strong>InvoicePay isn&apos;t deployed on {net.label} yet</strong>
          <span>
            Run <span className="mono">make deploy-invoicepay-fork</span> (or <span className="mono">make deploy-invoicepay-aevum</span>) and set{" "}
            <span className="mono">NEXT_PUBLIC_INVOICEPAY_{net.key.toUpperCase()}</span> in web/.env.local.
          </span>
        </div>
      )}

      <div className="row">
        <section className="card stack" aria-label="Create invoice" style={{ flex: "1 1 340px" }}>
          <h2>Issue an invoice</h2>
          <label className="field">
            <span>Amount ({token.symbol})</span>
            <input type="text" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} disabled={creating} />
          </label>
          <label className="field">
            <span>Due in (days)</span>
            <input type="number" min={1} value={dueDays} onChange={(e) => setDueDays(e.target.value)} disabled={creating} />
          </label>
          <label className="field">
            <span>Memo</span>
            <input type="text" value={memo} onChange={(e) => setMemo(e.target.value)} disabled={creating} maxLength={200} />
          </label>
          <button type="button" className="btn big block" disabled={createDisabled} onClick={onCreate}>
            {creating ? "Check your wallet…" : !isConnected ? "Connect a wallet to issue" : !onChain ? "Switch network to issue" : "Sign quote & publish"}
          </button>
          <p className="fine">Signing is free and off-chain. The quote only becomes payable once it is published here.</p>
          {createError && (
            <div className="notice bad" role="alert">
              <strong>Couldn&apos;t publish the invoice</strong>
              <span>{createError}</span>
            </div>
          )}
          {createdId && (
            <div className="notice good" role="status">
              <strong>Invoice {invoiceLabel(createdId)} published</strong>
              <span>It appears in the list below. Anyone can now pay it, or an authorized agent can.</span>
            </div>
          )}
        </section>

        <section className="card stack" aria-label="Open invoices" style={{ flex: "1.3 1 420px" }}>
          <div className="check-top" style={{ alignItems: "baseline" }}>
            <h2>Open invoices</h2>
            <span className="mono" style={{ color: "var(--text-muted)" }}>{invoices.data?.length ?? 0} on this network</span>
          </div>
          {invoices.data?.length === 0 && (
            <p className="muted">No invoices yet on {net.label}. Issue one, or switch network.</p>
          )}
          {(invoices.data ?? []).map((inv) => (
            <InvoiceCard key={inv.invoiceId} inv={inv} />
          ))}
        </section>
      </div>

      <p className="fine" style={{ marginTop: 24 }}>
        The agent flow lives in <Link href="/agents">Agents</Link>: authorize an agent for a merchant, set its cap and expiry, and revoke it.
        The agent itself runs from <span className="mono">examples/agent-pay-invoice.ts</span> and pays gasless through the relayer.
      </p>
    </main>
  );
}

function InvoiceCard({ inv }: { inv: StoredInvoice }) {
  const { net } = useNetwork();
  const appChain = net.chain;
  const invoicePayAddress = net.invoicePay;
  const config = useConfig();
  const { address, isConnected, chainId } = useAccount();
  const onChain = isConnected && chainId === appChain.id;
  const token = useToken();

  const [mode, setMode] = useState<Mode>("gasless");
  const [payerInput, setPayerInput] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [step, setStep] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<Hash | null>(null);

  const quote = quoteOf(inv);
  const payerInputValid = payerInput.trim() === "" || isAddress(payerInput.trim());
  const payer: Address = (payerInput.trim() || address || "0x0000000000000000000000000000000000000000") as Address;
  const payingForSomeone = address !== undefined && payerInputValid && payer.toLowerCase() !== address.toLowerCase();

  const paid = useReadContract({
    address: invoicePayAddress,
    abi: invoicePayAbi,
    functionName: "isPaid",
    args: [inv.invoiceId],
    chainId: appChain.id,
    query: { enabled: Boolean(invoicePayAddress), refetchInterval: 10_000 },
  });
  const signer = useReadContract({
    address: invoicePayAddress,
    abi: invoicePayAbi,
    functionName: "quoteSigner",
    args: [quote, inv.signature],
    chainId: appChain.id,
    query: { enabled: Boolean(invoicePayAddress) },
  });
  const auth = useReadContract({
    address: invoicePayAddress,
    abi: invoicePayAbi,
    functionName: "agentAuth",
    args: [payer, address ?? "0x0000000000000000000000000000000000000000", inv.merchant],
    chainId: appChain.id,
    query: { enabled: Boolean(invoicePayAddress) && payingForSomeone },
  });

  const relay = useQuery({
    queryKey: ["relay-status-invoicepay", appChain.id],
    queryFn: async () =>
      (await fetch(`/api/relay?chainId=${appChain.id}&kind=invoicepay`)).json() as Promise<{ enabled: boolean; relayer: string | null }>,
  });
  const gaslessAvailable = relay.data?.enabled ?? false;

  const amount = quote.amount;
  const expired = inv.dueAt * 1000 < Date.now();
  const verified = signer.data?.toLowerCase() === inv.merchant.toLowerCase();
  const isPaid = paid.data === true;
  const authOk =
    !payingForSomeone ||
    (auth.data !== undefined && !auth.data.revoked && auth.data.expiry * 1000n > BigInt(Date.now()) && auth.data.spent + amount <= auth.data.spendCap);
  const busy = phase === "working";

  async function payGasless() {
    if (!address || !invoicePayAddress || !token.address) return;
    const nonce = await readContract(config, {
      address: invoicePayAddress,
      abi: invoicePayAbi,
      functionName: "authorizationNonce",
      args: [inv.invoiceId],
      chainId: appChain.id,
    });
    const { validAfter, validBefore } = authorizationWindow(600);
    // The payer signs. When paying for someone else, the payer signs in their own wallet;
    // an agent run normally signs through the agent script instead (see Agents).
    const signature = await signTypedData(config, {
      account: address,
      ...checkoutTypedData(appChain.id, token.address, { from: payer, to: invoicePayAddress, value: amount, validAfter, validBefore, nonce }),
    });
    setStep(1);
    const res = await fetch("/api/relay", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "invoicepay",
        chainId: appChain.id,
        invoiceId: inv.invoiceId,
        merchant: inv.merchant,
        amount: amount.toString(),
        dueAt: inv.dueAt.toString(),
        memoHash: inv.memoHash,
        nonce: inv.nonce,
        merchantSig: inv.signature,
        payer,
        agent: address,
        validAfter: validAfter.toString(),
        validBefore: validBefore.toString(),
        signature,
      }),
    });
    const data = (await res.json()) as { hash?: Hash; error?: string };
    if (!res.ok || !data.hash) throw new Error(data.error ?? "The relayer didn't accept the payment.");
    setTxHash(data.hash);
    setStep(2);
    return data.hash;
  }

  async function payStandard() {
    if (!address || !invoicePayAddress || !token.address) return;
    const allowance = await readContract(config, {
      address: token.address,
      abi: erc20Abi,
      functionName: "allowance",
      args: [payer, invoicePayAddress],
      chainId: appChain.id,
    });
    if (allowance < amount) {
      // The approval itself must come from the payer's wallet. Paying for someone else
      // in Standard mode therefore needs the payer to approve first (or use Gasless).
      if (payingForSomeone) throw new Error("The payer has to approve InvoicePay first (exact invoice amount). Use Gasless, or pay from the payer's wallet.");
      const approveHash = await writeContract(config, {
        address: token.address,
        abi: erc20Abi,
        functionName: "approve",
        args: [invoicePayAddress, amount],
        chainId: appChain.id,
      });
      await waitForTransactionReceipt(config, { hash: approveHash, chainId: appChain.id });
    }
    setStep(1);
    const { request } = await simulateContract(config, {
      account: address,
      address: invoicePayAddress,
      abi: invoicePayAbi,
      functionName: "pay",
      args: [quote, inv.signature, payer],
      chainId: appChain.id,
    });
    const hash = await writeContract(config, request);
    setTxHash(hash);
    setStep(2);
    return hash;
  }

  async function onPay() {
    if (phase === "done") {
      setPhase("idle");
      setStep(0);
      setTxHash(null);
      return;
    }
    setError(null);
    setPhase("working");
    setStep(0);
    try {
      const hash = mode === "gasless" ? await payGasless() : await payStandard();
      if (!hash) throw new Error("Connect your wallet first.");
      const receipt = await waitForTransactionReceipt(config, { hash, chainId: appChain.id });
      if (receipt.status !== "success") throw new Error("The transaction reverted on chain. Nothing was charged.");
      setStep(3);
      setPhase("done");
      await paid.refetch();
    } catch (e) {
      setError(explain(e));
      setPhase("error");
    }
  }

  const cta = (() => {
    if (!isConnected) return "Connect a wallet to pay";
    if (!onChain) return "Switch network to pay";
    if (!invoicePayAddress) return "Deploy InvoicePay first";
    if (isPaid) return "Paid";
    if (expired) return "Expired";
    if (!verified) return "Quote doesn't verify";
    if (!payerInputValid) return "Payer address isn't valid";
    if (payingForSomeone && !authOk) return "No agent authorization for this payer";
    if (phase === "done") return "Pay another invoice";
    if (phase === "error") return mode === "gasless" ? "Sign again" : "Try again";
    if (busy) return ["Check your wallet…", "Waiting for relayer…", "Confirming…"][step] ?? "Working…";
    return mode === "gasless" ? `Sign & pay ${inv.amount} ${token.symbol}` : `Approve & pay ${inv.amount} ${token.symbol}`;
  })();
  const ctaDisabled =
    !onChain || !invoicePayAddress || busy || isPaid || expired || !verified || !payerInputValid || (payingForSomeone && !authOk);

  return (
    <div className="card" style={{ padding: 16 }}>
      <div className="check-top" style={{ alignItems: "baseline" }}>
        <h3 style={{ margin: 0 }}>
          {inv.memo} <span className="mono" style={{ color: "var(--text-muted)", fontSize: 13 }}>{invoiceLabel(inv.invoiceId)}</span>
        </h3>
        <span className="num" style={{ fontSize: 18 }}>
          {inv.amount} <small>{token.symbol}</small>
        </span>
      </div>
      <dl className="kv" style={{ fontSize: 13 }}>
        <dt>Merchant</dt>
        <dd>{short(inv.merchant)}</dd>
        <dt>Due</dt>
        <dd>
          {new Date(inv.dueAt * 1000).toLocaleString()} · {dueLabel(inv.dueAt)}
        </dd>
        <dt>Quote</dt>
        <dd>
          {signer.data === undefined ? "checking…" : verified ? "signature verifies" : "DOESN'T VERIFY"}
          {isPaid ? " · paid" : ""}
        </dd>
        {payingForSomeone && auth.data !== undefined && (
          <>
            <dt>Agent authorization</dt>
            <dd>
              cap {formatUnits(auth.data.spendCap, token.decimals)} · spent {formatUnits(auth.data.spent, token.decimals)} ·{" "}
              {auth.data.revoked ? "revoked" : `expires ${new Date(Number(auth.data.expiry) * 1000).toLocaleDateString()}`}
            </dd>
          </>
        )}
      </dl>

      {!isPaid && !expired && verified && (
        <div className="stack" style={{ gap: 12 }}>
          <label className="field">
            <span>Payer (leave empty to pay for yourself; paste an address to pay as their agent)</span>
            <input
              type="text"
              placeholder={address ?? "0x…"}
              value={payerInput}
              onChange={(e) => {
                setPayerInput(e.target.value);
                if (e.target.value.trim() && address && e.target.value.trim().toLowerCase() !== address.toLowerCase()) {
                  // Gasless needs the payer's own signature, which an agent can't make in the
                  // browser. Standard mode works for agents (the payer approves once, up front).
                  setMode("standard");
                }
              }}
              disabled={busy}
            />
          </label>
          <div className="modes" role="radiogroup" aria-label="Payment mode">
            {(
              [
                { id: "gasless", title: "Gasless", tag: "EIP-3009", desc: payingForSomeone ? "Off for agents: only the payer can sign EIP-3009. The agent script signs with the payer's session key instead." : gaslessAvailable ? "Sign once. A relayer submits it." : "Off: set RELAYER_PRIVATE_KEY in web/.env.local to enable." },
                { id: "standard", title: "Standard", tag: "approve + pay", desc: "Two wallet transactions. You pay gas in tQDAY." },
              ] as const
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                role="radio"
                className="mode"
                aria-checked={mode === m.id}
                disabled={busy || (m.id === "gasless" && (!gaslessAvailable || payingForSomeone))}
                onClick={() => {
                  setMode(m.id);
                  setPhase("idle");
                  setStep(0);
                  setError(null);
                }}
              >
                <span className="mode-top">
                  {m.title}
                  <span className="tag">{m.tag}</span>
                </span>
                <span className="mode-desc">{m.desc}</span>
              </button>
            ))}
          </div>
          {error && (
            <div className="notice bad" role="alert">
              <strong>Payment didn&apos;t go through</strong>
              <span>{error}</span>
            </div>
          )}
          {phase === "done" && txHash && (
            <div className="notice good" role="status">
              <strong>Paid {inv.amount} {token.symbol}</strong>
              <span>
                {net.hasExplorer && (
                  <a href={txUrl(txHash)} target="_blank" rel="noreferrer">
                    Explorer
                  </a>
                )}
              </span>
            </div>
          )}
          <button type="button" className="btn big block" disabled={ctaDisabled} onClick={onPay}>
            {cta}
          </button>
        </div>
      )}
      {isPaid && (
        <div className="notice good" role="status">
          <strong>Paid</strong>
          <span>
            This invoice is settled on chain. {net.hasExplorer && "See the Activity page for the InvoicePaid event."}
          </span>
        </div>
      )}
      {expired && !isPaid && (
        <div className="notice warn" role="status">
          <strong>Expired</strong>
          <span>The merchant&apos;s quote is past its due date. The contract refuses it.</span>
        </div>
      )}
    </div>
  );
}
