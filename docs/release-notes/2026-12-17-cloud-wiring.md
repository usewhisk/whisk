---
date: 2026-12-17
feature: Whisk Cloud wiring in the SDK
scope: feat
scenario-impact: needs_automation
---

# Whisk Cloud wiring in the SDK

`createWhisk` and the React widget take an optional `appId` (and `cloudUrl`). With
one, the engine opens a Whisk Cloud session and:

- screens the payer and recipient during the quote, alongside the fee lookup. A hit
  throws `ScreeningError` before anything is signed, and the widget says "This
  payment can't be completed" without naming either address. An app set to fail
  closed also refuses a quote Whisk Cloud could not screen;
- refuses a source chain from the other network than the app ID's environment, once
  a handshake has verified it;
- reports each burn the moment the wallet returns its hash, and its mint once known.
  Reports never fail or delay the payment;
- keeps Whisk Cloud's transfer ID and recovery link in the in-flight record. The
  widget links to the recovery page during the transfer and from the resume list.

Without an app ID nothing changes, and no request reaches Whisk Cloud. The mainnet
app ID requirement from the platform ADR is not turned on here; it ships once Whisk
Cloud is deployed.

The handshake carries the SDK version, stamped into the core bundle at build time.

`scenario-impact: needs_automation`: the end-to-end check against the local platform
stack (five source chains reaching `minted`, a Solana forward, and a seeded sanctioned
address refused) was run by hand.
