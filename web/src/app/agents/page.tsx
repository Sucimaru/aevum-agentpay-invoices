"use client";

import { invoicePayAbi } from "@aevum-kit/aevum";
import { useState } from "react";
import { formatUnits, isAddress, parseUnits, type Address } from "viem";
import { useAccount, useConfig, useReadContract } from "wagmi";
import { simulateContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { useToken } from "@/components/useToken";
import { useNetwork } from "@/lib/network";
import { explain } from "@/lib/errors";
import { short } from "@/lib/order";

type Phase = "idle" | "working" | "done" | "error";

export default function AgentsPage() {
  const { net } = useNetwork();
  const appChain = net.chain;
  const invoicePayAddress = net.invoicePay;
  const config = useConfig();
  const { address, isConnected, chainId } = useAccount();
  const onChain = isConnected && chainId === appChain.id;
  const token = useToken();

  const [agent, setAgent] = useState("");
  const [merchant, setMerchant] = useState("");
  const [cap, setCap] = useState("20.00");
  const [expiryDays, setExpiryDays] = useState("30");
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const valid =
    isAddress(agent) && isAddress(merchant) && Number(cap) > 0 && Number(expiryDays) > 0 && agent.toLowerCase() !== address?.toLowerCase();

  async function onAuthorize() {
    if (!address || !invoicePayAddress || !valid) return;
    setError(null);
    setPhase("working");
    setDone(false);
    try {
      const expiry = BigInt(Math.floor(Date.now() / 1000) + Math.floor(Number(expiryDays)) * 86_400);
      const { request } = await simulateContract(config, {
        account: address,
        address: invoicePayAddress,
        abi: invoicePayAbi,
        functionName: "authorizeAgent",
        args: [agent as Address, merchant as Address, parseUnits(cap, token.decimals), expiry],
        chainId: appChain.id,
      });
      const hash = await writeContract(config, request);
      const receipt = await waitForTransactionReceipt(config, { hash, chainId: appChain.id });
      if (receipt.status !== "success") throw new Error("The transaction reverted on chain.");
      setPhase("done");
      setDone(true);
    } catch (e) {
      setError(explain(e));
      setPhase("error");
    }
  }

  return (
    <main className="shell">
      <div className="page-head">
        <div>
          <p className="eyebrow">AgentPay · scoped session keys</p>
          <h1>Agents</h1>
          <p className="lede">
            Trust an AI agent to pay one merchant for you, up to a spend cap, until an expiry date. The agent never holds your funds:
            it can only move them through InvoicePay, within the cap, before expiry. Revoke it at any time.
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
        <section className="card stack" aria-label="Authorize an agent" style={{ flex: "1 1 340px" }}>
          <h2>Authorize an agent</h2>
          <label className="field">
            <span>Agent address</span>
            <input type="text" placeholder="0x…" value={agent} onChange={(e) => setAgent(e.target.value)} disabled={phase === "working"} />
          </label>
          <label className="field">
            <span>Merchant address (only this merchant&apos;s invoices)</span>
            <input type="text" placeholder="0x…" value={merchant} onChange={(e) => setMerchant(e.target.value)} disabled={phase === "working"} />
          </label>
          <label className="field">
            <span>Spend cap ({token.symbol})</span>
            <input type="text" inputMode="decimal" value={cap} onChange={(e) => setCap(e.target.value)} disabled={phase === "working"} />
          </label>
          <label className="field">
            <span>Expires in (days)</span>
            <input type="number" min={1} value={expiryDays} onChange={(e) => setExpiryDays(e.target.value)} disabled={phase === "working"} />
          </label>
          <button
            type="button"
            className="btn big block"
            disabled={!onChain || !invoicePayAddress || !valid || phase === "working"}
            onClick={onAuthorize}
          >
            {phase === "working" ? "Check your wallet…" : !isConnected ? "Connect a wallet to authorize" : !onChain ? "Switch network to authorize" : "Authorize agent"}
          </button>
          <p className="fine">
            Authorizing is an on-chain transaction (you pay gas in tQDAY). The agent can then pay that merchant&apos;s invoices
            from your wallet, but only within the cap and before expiry. Your approval of tUSD8 to InvoicePay is separate: approve
            the exact cap from the Invoices page, or let the agent script check it for you.
          </p>
          {error && (
            <div className="notice bad" role="alert">
              <strong>Couldn't authorize the agent</strong>
              <span>{error}</span>
            </div>
          )}
          {done && (
            <div className="notice good" role="status">
              <strong>Agent authorized</strong>
              <span>
                {short(agent)} can now pay {short(merchant)}&apos;s invoices up to {cap} {token.symbol} for {expiryDays} days, or until you revoke it.
              </span>
            </div>
          )}
        </section>

        <section className="card stack" aria-label="Look up an authorization" style={{ flex: "1.3 1 420px" }}>
          <h2>Look up &amp; revoke</h2>
          <Lookup invoicePayAddress={invoicePayAddress} chainId={appChain.id} />
        </section>
      </div>
    </main>
  );
}

function Lookup({ invoicePayAddress, chainId }: { invoicePayAddress: Address | undefined; chainId: number }) {
  const config = useConfig();
  const { address, isConnected } = useAccount();
  const token = useToken();

  const [payer, setPayer] = useState("");
  const [agent, setAgent] = useState("");
  const [merchant, setMerchant] = useState("");
  const [newCap, setNewCap] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [doneMsg, setDoneMsg] = useState<string | null>(null);

  const ready = isAddress(payer) && isAddress(agent) && isAddress(merchant) && Boolean(invoicePayAddress);
  const auth = useReadContract({
    address: invoicePayAddress,
    abi: invoicePayAbi,
    functionName: "agentAuth",
    args: [payer as Address, agent as Address, merchant as Address],
    chainId,
    query: { enabled: ready, refetchInterval: 10_000 },
  });

  const a = auth.data;
  const exists = a !== undefined && a.expiry !== 0n;
  const isPayer = address?.toLowerCase() === payer.toLowerCase();

  async function run(fn: "revokeAgent" | "updateSpendCap", args: [Address, Address] | [Address, Address, bigint]) {
    if (!address || !invoicePayAddress) return;
    setError(null);
    setDoneMsg(null);
    setPhase("working");
    try {
      const { request } = await simulateContract(config, {
        account: address,
        address: invoicePayAddress,
        abi: invoicePayAbi,
        functionName: fn,
        args,
        chainId,
      });
      const hash = await writeContract(config, request);
      const receipt = await waitForTransactionReceipt(config, { hash, chainId });
      if (receipt.status !== "success") throw new Error("The transaction reverted on chain.");
      setPhase("done");
      setDoneMsg(fn === "revokeAgent" ? "Agent revoked. It can no longer pay for this payer." : "Spend cap updated.");
      await auth.refetch();
    } catch (e) {
      setError(explain(e));
      setPhase("error");
    }
  }

  return (
    <div className="stack">
      <label className="field">
        <span>Payer address</span>
        <input type="text" placeholder="0x…" value={payer} onChange={(e) => setPayer(e.target.value)} />
      </label>
      <label className="field">
        <span>Agent address</span>
        <input type="text" placeholder="0x…" value={agent} onChange={(e) => setAgent(e.target.value)} />
      </label>
      <label className="field">
        <span>Merchant address</span>
        <input type="text" placeholder="0x…" value={merchant} onChange={(e) => setMerchant(e.target.value)} />
      </label>

      {ready && a !== undefined && (
        <dl className="kv" style={{ fontSize: 13 }}>
          <dt>Status</dt>
          <dd>
            {!exists
              ? "never authorized"
              : a.revoked
                ? "REVOKED"
                : a.expiry * 1000n < BigInt(Date.now())
                  ? "expired"
                  : "active"}
          </dd>
          {exists && (
            <>
              <dt>Spend cap</dt>
              <dd>
                {formatUnits(a.spendCap, token.decimals)} {token.symbol}
              </dd>
              <dt>Spent so far</dt>
              <dd>
                {formatUnits(a.spent, token.decimals)} {token.symbol}
              </dd>
              <dt>Expires</dt>
              <dd>{new Date(Number(a.expiry) * 1000).toLocaleString()}</dd>
            </>
          )}
        </dl>
      )}

      {exists && !a.revoked && isPayer && (
        <div className="stack" style={{ gap: 12 }}>
          <label className="field">
            <span>New spend cap ({token.symbol})</span>
            <input type="text" inputMode="decimal" value={newCap} onChange={(e) => setNewCap(e.target.value)} disabled={phase === "working"} />
          </label>
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn"
              disabled={phase === "working" || !(Number(newCap) > 0)}
              onClick={() => void run("updateSpendCap", [agent as Address, merchant as Address, parseUnits(newCap, token.decimals)])}
            >
              Update cap
            </button>
            <button
              type="button"
              className="btn warn"
              disabled={phase === "working" || !isConnected}
              onClick={() => void run("revokeAgent", [agent as Address, merchant as Address])}
            >
              Revoke agent
            </button>
          </div>
          <p className="fine">Only the payer&apos;s wallet can revoke or change the cap. Revocation takes effect immediately.</p>
        </div>
      )}
      {exists && !isPayer && <p className="fine">Only the payer can revoke or change this authorization. Connect the payer&apos;s wallet.</p>}

      {error && (
        <div className="notice bad" role="alert">
          <strong>That didn't go through</strong>
          <span>{error}</span>
        </div>
      )}
      {doneMsg && (
        <div className="notice good" role="status">
          <strong>{doneMsg}</strong>
        </div>
      )}
    </div>
  );
}
