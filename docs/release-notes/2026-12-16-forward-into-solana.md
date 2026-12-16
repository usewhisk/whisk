---
date: 2026-12-16
feature: Circle forwards bridges into Solana
scope: feat
scenario-impact: needs_automation
---

# Circle forwards bridges into Solana

Decision 4 of [ADR-2026-12-15-cctp-updates](../adr/ADR-2026-12-15-cctp-updates.md).

- **Planner.** Solana is a forwarding destination from every source: EVM,
  Stellar and Starknet. The payer connects only the source wallet.
- **Hook data.** `buildSolanaForwarderHookData(owner)` in `@usewhisk/cctp`
  writes Circle's 65-byte frame: `cctp-forward`, version 0, length 33, then
  `createAta = 1` and the recipient's wallet key. The burn's `mintRecipient`
  stays the wallet's USDC account, derived from the same key, which Circle's
  relayer checks. The layout matches Circle's `@circle-fin/provider-cctp-v2`
  1.14.11.
- **Fee.** Forwarded routes into Solana ask Iris with
  `includeRecipientSetup=true`, so the quote includes the account rent.
  They stay on `maxFee`: Circle's signed upfront quote leaves the rent out.
- **Completion.** The executors wait for Iris to report the forward itself,
  not only the attestation. A failed forward returns a failure with the
  attested message in the snapshot, so recovery can mint with a Solana
  wallet.
- **Forwarding off.** `useForwarder: false` keeps the old path: a Solana
  wallet signs `receive_message`, and a recipient without a USDC account is
  refused before the burn.

Automation still to add: an EVM to Solana Devnet transfer to a fresh wallet
in the testnet suite.
