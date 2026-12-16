---
date: 2026-12-15
feature: Refuse unmintable EVM recipients; registry flags follow Circle
scope: fix
scenario-impact: needs_automation
---

# Refuse unmintable EVM recipients; registry flags follow Circle

Decisions 1 and 3 of [ADR-2026-12-15-cctp-updates](../adr/ADR-2026-12-15-cctp-updates.md).

- **Recipient guard (`@usewhisk/core`, patch):** a payer who pastes the destination's
  USDC contract, or the zero address, as the recipient is stopped at the quote with a
  message that says why. Before, Whisk burned the USDC and Circle could never mint it.
  The check covers bridges into any EVM chain and same-chain EVM sends, in any letter
  case. The widget shows the message under the amount and keeps Send off.
- **Registry (`@usewhisk/cctp`, patch):** X Layer, Plasma and Cronos are forwarding
  destinations on mainnet and testnet. Plasma (both networks) and Cronos mainnet take
  upfront fees. X Layer and Cronos Testnet stay on `maxFee`; the ADR gives the evidence
  for each flag.
- **Tests:** registry flags per chain; the guard through `createWhisk` for a Solana and
  a Base source, a same-chain send and an ordinary address; the widget showing the
  refusal. The widget test's wagmi mock now returns one config object, as wagmi does,
  instead of a new one per render.

The manual testnet runs (Base Sepolia to X Layer Testnet forwarded, and the Arc Testnet
USDC address pasted as the recipient) are not automated yet.
