# ADR for Dummies: Adopt Circle's 2026 CCTP updates

- **Status:** Accepted, approved by the maintainer on 2026-12-15
- **Date:** 2026-12-15

## The Idea

Circle has improved CCTP this year, and Whisk hasn't caught up. The biggest
gap: a person paying from Stellar or Starknet still has to connect a second,
EVM wallet to finish the payment. Circle can finish it for them, and Whisk
should let it. While checking, we also found one way a payment can be lost
for good, and we close it.

## What the Person Sees

1. A payer opens the widget and connects Freighter (Stellar) only.
2. They enter an amount. The quote includes a small delivery fee, about
   3 cents into Arc.
3. They sign once. Circle delivers the USDC to the merchant on Arc. Nobody
   asks them to connect MetaMask.
4. The same happens from Starknet, and when anyone pays a merchant who is on
   Solana.
5. If someone types the USDC token's own address, or the zero address, as
   the recipient, the widget stops them before anything is signed and says
   why. Today that payment would be burned and lost.
6. Payments to X Layer, Plasma and Cronos are delivered by Circle too,
   instead of asking for a wallet on those chains.

## Important Limitation

- Circle's delivery costs a small fee, paid by the payer, and it is kept in
  full (no change is refunded).
- If Circle's delivery fails, the payment is still safe, but finishing it by
  hand needs a wallet on the destination chain, as today.
- Payments into Stellar and Starknet, and into Morph, Pharos and Injective,
  still need a wallet there. Circle does not deliver to those chains.
- Sui, Aptos, "pay into a contract" and swaps are not part of this.

## What Changes

- Stellar and Starknet payers need one wallet, not two.
- Payers to Solana merchants need one wallet, not two.
- X Layer, Plasma and Cronos join the chains Circle delivers to. Plasma and
  Cronos can also take the fee upfront, so the merchant gets the full amount.
- A payment to an address that can never receive USDC is refused.
- Whisk Cloud records the delivery transaction for every payment, which is
  missing today for some.
- Shipped in four small steps. The Stellar, Starknet and Solana steps wait
  for one real test payment each by the maintainer.

## What Does Not Change

- Whisk still never holds anyone's money or keys.
- Payments between EVM chains and from Solana work as today.
- Merchants change nothing in their setup.
- Whisk Cloud's API and dashboard stay the same.
