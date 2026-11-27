# Third-party notices

AgentPay Invoices is MIT licensed (see [LICENSE](LICENSE)). It is built on the
[Aevum Starter Kit](https://github.com/qday-io/aevum-starter-kit) by QDay (MIT licensed):
the monorepo layout, the `Checkout`/`pay-gasless` plumbing, the web app shell, and the
docs this project extends. `InvoicePay`, the agent authorization model, the invoice
board, the agent script, and the demo are this project's own work.

Aevum Starter Kit itself builds on the open-source projects below.
The Solidity libraries are vendored copies under `contracts/lib/` that keep
their own LICENSE files, and the JavaScript packages are installed from npm.

## Solidity libraries (`contracts/lib`, vendored)

| Project | Version | License | Source |
|---|---|---|---|
| forge-std | v1.9.6 | MIT or Apache-2.0 | https://github.com/foundry-rs/forge-std |
| OpenZeppelin Contracts | v5.1.0 | MIT | https://github.com/OpenZeppelin/openzeppelin-contracts |

## JavaScript packages (direct dependencies)

| Package | Version | License | Used in |
|---|---|---|---|
| next | 16.4.3 | MIT | web |
| react, react-dom | 19.2.0 | MIT | web |
| @rainbow-me/rainbowkit | 2.2.11 | MIT | web |
| wagmi | 2.19.5 | MIT | web |
| @tanstack/react-query | 5.90.2 | MIT | web |
| viem | 2.57.12 | MIT | web, examples, packages/aevum |
| tsx | 4.23.15 | MIT | examples (dev) |
| typescript | 5.9.3 | Apache-2.0 | all (dev) |

Their own dependencies carry their own licenses. To list them all, run `pnpm licenses list` in the repo root.
