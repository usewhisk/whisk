---
date: 2026-12-15
feature: Circle forwards Stellar and Starknet bridges into EVM chains
scope: feat
scenario-impact: needs_automation
---

# Circle forwards Stellar and Starknet bridges into EVM chains

A payer sending from Stellar or Starknet to an EVM chain Circle forwards to, such as
Arc, now signs once with their Stellar or Starknet wallet and is done. Before, Whisk
asked them to connect an EVM wallet as well and sign the mint on the destination
([ADR](../adr/ADR-2026-12-15-cctp-updates.md), decision 2).

- **`@usewhisk/core` (minor):** the planner forwards from every source ecosystem. The
  Stellar burn goes through `deposit_for_burn_with_hook` and the Starknet burn through
  its Cairo equivalent, both with the 32-byte `cctp-forward` hook, a zero destination
  caller, and a `maxFee` that includes the forward fee. The engine waits on Iris
  `forwardState` and returns the forward hash as the final transaction. A `FAILED`
  forward returns a failure with the recovery snapshot (message and attestation), so
  the manual mint still works. `useForwarder: false` keeps the EVM wallet mint.
- **Tests:** `routes.test.ts` covers both forwarded routes (hook bytes, destination
  caller, `maxFee`, no EVM wallet), a failed forward, and forwarding off. The fake
  Starknet wallet now decodes the hook's Cairo `ByteArray`.
- **Docs:** the headless guide lists Stellar and Starknet among the sources Circle
  forwards from.

The manual testnet runs (Stellar Testnet and Starknet Sepolia to Arc Testnet, one
wallet each) are not automated yet.
