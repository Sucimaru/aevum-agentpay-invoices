# AgentPay Invoices

Stablecoin invoices on **QDay Aevum testnet** (chain `44005`) that an AI agent can pay on your behalf, gasless. A merchant signs an invoice quote (EIP-712). The payer authorizes one agent per merchant with a spend cap and an expiry, and can revoke it at any time. The agent verifies the quote, signs an EIP-3009 authorization with the payer's session key, and a relayer submits it. The payer never sends a transaction.

Built for **Aevum Builder Challenge #1** (DoraHacks). Track: Invoice Payments, with Native AI Assistants and Decentralized Payments as the second angle.

## Why this is not the starter kit's Checkout

The starter kit's `Checkout` admits its own hole: anyone can pay any order, with any amount, so paying 1 wei marks an order paid. `InvoicePay` closes it: the contract pays exactly the amount in the merchant-signed quote, never what the caller asks for. On top of that it adds the agent control plane the judges ask for: scoped authorization, spend cap, expiry, revocation, and an on-chain audit trail (`AgentAuthorized`, `AgentRevoked`, `SpendCapUpdated`, `InvoicePaid`).

## Live on Aevum testnet

| Item | Value |
|---|---|
| InvoicePay contract | `0x9AD8F8a1B5AfDEF5eDd49A40b6Af39c512b9F0A2` |
| Token | tUSD8 `0x456569838f1d43009A91ebA4263147Afd7233483` (6 decimals) |
| Deploy tx | `0x6f5ca7bf58573de27e21062e933fa3c7e31a23114d50c3afe311640c5cd4a1c7` (block 4264909) |
| Chain | 44005, RPC `https://rpc-test.qday.info`, explorer `https://explorer-test.qday.info` |
| Deployer | `0x3cafF4BA228aC963e09398d6694D01147ab50223` |

Live demo on the real testnet, 27 Nov 2026 (invoice: 1 tUSD8):

| Step | Transaction |
|---|---|
| Fund payer (1 tUSD8) | `0x41c7f0ddcf8dd07d6458af91319048ccfc38f1e06ca27472420fc3b605ef3ad7` |
| Payer authorizes agent (cap 5 tUSD8, 30 days) | `0xe1e23120135deeb470d642045e00cd8f42ae8b1d2169d767452c12bd0b0a4b35` |
| Payer approves InvoicePay (5 tUSD8) | `0x9e3975d72c238e9eb3f42d1b397fcd30522968951b2ebe4c864610a0cc3c87b7` |
| Agent pays gasless via relayer | `0x6c950d9ec9c0f4480087569dfc2bcaa5e33e92dd67460a22ee6f0c59a088b111` (block 4265234) |

Verified on chain after the payment: `isPaid` true, payer balance 1 tUSD8 to 0, merchant balance 0 to 1 tUSD8, agent `spent` 0 to 1,000,000, receipt status 1 with the `InvoicePaid` event. Roles in that demo: payer `0x63f307382f71d36A3cDb90898AfAB4846E792234`, agent `0xd04e3bf62be42d810FEd0e9495fb9Ba2e713fD85`, merchant `0x0f0b6aEdd035b4671161d25097C3E248523CFa93`, relayer `0x7844DF355a7F8d248adB35D1f29C3c986CCaD46b`. All throwaway test wallets.

## How it works

1. Merchant issues an invoice: amount, due date, memo. The merchant signs the quote (EIP-712, domain `InvoicePay` v1). The web board (`POST /api/invoices`) only lists a quote whose signature recovers the merchant it names.
2. Payer authorizes an agent for that merchant: spend cap + expiry, on chain (`authorizeAgent`). Revoke any time (`revokeAgent`).
3. Agent reviews the open invoice and verifies everything before signing anything: quote signature, due date, agent authorization, cap, payer balance, allowance, EIP-3009 nonce. Anything that fails is rejected with a reason.
4. Agent signs the EIP-3009 authorization with the payer's session key and hands it to the relayer. The relayer calls `InvoicePay.payWithAuthorization` and pays the gas. If the relayer is down, the agent falls back to `InvoicePay.pay` itself.
5. The contract checks the agent authorization (cap, expiry, revocation), validates the quote, records the payment, pulls exactly the quoted amount via `receiveWithAuthorization`, and forwards it to the merchant. `InvoicePaid` is the receipt.

The session key is the point: it can only move funds through `InvoicePay`, to merchants the payer allowlisted, within the cap, before expiry. It is useless anywhere else.

## Run it yourself

Prerequisites: Node 22+, pnpm, Foundry (`foundryup`). Everything runs on testnet with test tokens only.

```bash
git clone https://github.com/Sucimaru/aevum-agentpay-invoices.git
cd aevum-agentpay-invoices
make install          # Solidity libs + JS packages
make check            # build, Shanghai opcode check, unit tests, fork tests
```

Try it against a local copy of Aevum (real tUSD8, free test balances):

```bash
# terminal 1: local copy of Aevum testnet on 127.0.0.1:8555 (chain 440050)
make fork
# terminal 2: deploy InvoicePay and give yourself test money
make deploy-invoicepay-fork
make deal TO=<your wallet address>   # 100 tUSD8 + 10 tQDAY, on the fork only
cp web/.env.example web/.env.local   # set NEXT_PUBLIC_INVOICEPAY_FORK
make dev
```

Deploy to the real testnet (needs a Foundry keystore + tQDAY/tUSD8 from the QDay Discord faucet):

```bash
cast wallet import aevum-deployer --interactive
make deploy-invoicepay-aevum ACCOUNT=aevum-deployer
```

Run the agent against your own deployment:

```bash
cp examples/.env.example examples/.env   # INVOICEPAY_ADDRESS, PAYER_KEY, AGENT_KEY
pnpm example agent-pay-invoice          # pay every open invoice that passes verification
DRY_RUN=1 pnpm example agent-pay-invoice  # verify only, sign nothing
```

The live demo can be reproduced end to end with `examples/src/demo-setup-live.ts` (authorize, approve, sign and publish a 1 tUSD8 invoice against a running web app), then `pnpm example agent-pay-invoice`.

## Project layout

- `contracts/src/InvoicePay.sol`: the invoice + agent authorization contract.
- `contracts/test/InvoicePay.t.sol`: 21 unit tests, including fuzz (256 runs).
- `contracts/test/fork/InvoicePayFork.t.sol`: 3 tests against the real tUSD8 on a local fork.
- `contracts/script/DeployInvoicePay.s.sol`: deploy script (`deploy-invoicepay-aevum/fork/local`).
- `packages/aevum/src/invoice.ts`: ABI, EIP-712 types, quote helpers.
- `web/src/app/invoices`: issue an invoice, pay standard or gasless, pay as agent.
- `web/src/app/agents`: authorize, look up, revoke, update cap.
- `web/src/app/api/invoices`: the invoice board (rejects forged quotes).
- `web/src/app/api/relay`: the relayer (`kind=invoicepay`), same rails as checkout.
- `examples/src/agent-pay-invoice.ts`: the agent (verify, sign EIP-3009, relay, fallback).
- `examples/src/demo-setup-live.ts`: one-command live demo setup (authorize, approve, publish).
- `contracts/broadcast/DeployInvoicePay.s.sol/44005/run-latest.json`: the real testnet deploy.

## Aevum differences that matter

- EVM is Shanghai: no Cancun opcodes. `evm_version` stays `shanghai`; `make build` checks it.
- `eth_getLogs` fails past 1,000 blocks: use the chunked reader in `@aevum-kit/aevum`.
- No WebSocket RPC: poll over HTTPS.
- Explorer contract verification is not working yet: this README carries the addresses, the exact deploy commit, and the transaction hashes instead.
- Transactions are legacy (type 0).

## Credits

Built on the [Aevum Starter Kit](https://github.com/qday-io/aevum-starter-kit) by QDay (MIT licensed). Boilerplate, templates, and the `Checkout`/`pay-gasless` plumbing are theirs; `InvoicePay`, the agent authorization model, the invoice board, the agent script, and the demo are this project. Full third-party notices in [NOTICE.md](NOTICE.md); the starter kit's own docs are preserved at [docs/STARTER-KIT.md](docs/STARTER-KIT.md). OpenZeppelin Contracts v5.1.0 (MIT) and Foundry forge-std v1.9.6 (MIT/Apache-2.0) are vendored under `contracts/lib/`.
