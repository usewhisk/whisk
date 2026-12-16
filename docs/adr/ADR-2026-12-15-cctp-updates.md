# ADR: Adopt Circle's 2026 CCTP updates

- **Status:** Accepted, approved by the maintainer on 2026-12-15
- **Date:** 2026-12-15
- **Scope:** `packages/cctp` (registry flags, Solana forward hook), `packages/core`
  (planner, Stellar and Starknet forwarded routes, recipient guard, forwarded
  Solana destination), `packages/react` (none beyond what the engine changes),
  Whisk Cloud `apps/workers` (mint hash from Iris). No change to public types
  beyond one new error reason. No change to the Whisk Cloud API or database.

## Context

The 2.3 testnet check (`E2E-2-3-FINDINGS.md`) and a review of Circle's docs,
release notes, Iris OpenAPI spec and Bridge Kit changelogs on 15 December 2026
found that Whisk lags Circle in five places. Every claim below was checked
against a live source on that day.

### 1. Circle forwards burns from Stellar and Starknet (finding B2)

Whisk asks a Stellar or Starknet payer to also connect an EVM wallet and sign
the mint on the destination. The planner allows forwarding only from EVM and
Solana sources (`packages/core/src/routing/plan.ts`, `FORWARDING_SOURCES`).
The reason given in the code, "Iris reports no forwarding state for Stellar
burns", has no recorded evidence: our routes never sent the forward hook from
those chains.

Evidence that forwarding works from both:

- **Stellar Testnet.** Soroban `getEvents` on `TokenMessengerMinter`
  `CDNG7HXA…RTHP` shows three `deposit_for_burn` events on 9 December carrying
  the 32-byte `cctp-forward` hook. Iris reports each `forwardState: COMPLETE`
  with a `destinationMintTxHash`:
  - `477c4366…d354` to Avalanche Fuji, mint `0x2f0fff2f…f0b0`
  - `bb6e0101…9264` to Avalanche Fuji, mint `0xd177c2bb…db0c`
  - `77016787…14ee` to Base Sepolia, mint `0xe4f523a8…a58b`
- **Starknet Sepolia.** `starknet_getEvents` on `TokenMessengerMinterV2`
  `0x04bDdE1E…3370` shows five burns with the hook between blocks 18607377 and
  19591968. All five are `COMPLETE` (three to HyperEVM, two to Base Sepolia).
- **Iris fees.** `GET /v2/burn/USDC/fees/27/26?forward=true` and `25/26` return
  forward fees (med 27597 subunits into Arc Testnet).
- **Bridge Kit 1.8.4:** "Today's Forwarding Service operates on the destination
  chain, so any CCTP v2 chain can originate a forwarded transfer."
- Both burn builders already support hooks: `buildStellarBurnInvocation` and
  the Starknet builder switch to `deposit_for_burn_with_hook` when `hookData`
  is set.

On every one of these burns `feeExecuted` equals `maxFee`. Circle keeps any
part of `maxFee` above the protocol fee as the forward fee and refunds nothing.

None of the eight burns went into Arc Testnet. Arc is a documented forwarding
destination, and our own Base Sepolia and Solana routes into Arc forwarded, so
the remaining risk is small. The maintainer still makes one Stellar to Arc and
one Starknet to Arc transfer before release (see Verification).

### 2. Registry flags behind Circle (finding C1)

Circle's supported-chains table, its contract-addresses page and Bridge Kit
1.14.7 give these values. Whisk has `false` for all of them today.

| Chain | `forwardingDestination` | `upfrontFeeSource` | Checked how |
| ----- | ----------------------- | ------------------ | ----------- |
| X Layer (37), mainnet and testnet | true | stays false | Iris `6/37?forward=true` quotes; Quote API: `SERVICE_NOT_ENABLED` from 37; no `TokenMessengerWithFees` code on X Layer Testnet |
| Plasma (33), mainnet and testnet | true | true | Iris quotes; Quote API signs 33 to 26; `TokenMessengerWithFees` listed for both networks and deployed on testnet |
| Cronos (32), mainnet | true | true | listed on the mainnet table with `TokenMessengerWithFees` |
| Cronos Testnet (32) | true | stays false | Iris quotes forwarding; `TokenMessengerWithFees` is deployed and the Quote API signs, but Circle's address table does not list it. Revisit when Circle lists it |

Iris refuses forwarding into Morph, Pharos, Injective, Stellar and Starknet
("Destination domain not supported for forwarding"), which matches the
registry. Monad Testnet stays without upfront fees (Circle: "Upfront fees
aren't available on Monad Testnet"; Quote API `SERVICE_NOT_ENABLED`).

### 3. A recipient that can never be minted to (new, fund safety)

`checkRecipient` in `packages/core/src/engine/quote.ts` accepts any
well-formed EVM address. Two well-formed addresses burn USDC that can never
be minted:

- the USDC token contract on the destination chain. Bridge Kit 1.17.5 now
  refuses it before anything is signed: "USDC can never be minted there";
- the zero address. USDC's `mint` reverts for it.

A merchant typo or a pasted token address turns into a burn with no mint and
no recovery. This is audit checklist item 5.

### 4. Forwarding into Solana (new)

The planner forwards only into EVM destinations
(`destination.ecosystem === "evm"`), so a payer sending to a Solana merchant
has to connect a Solana wallet too. Circle forwards into Solana when the hook
asks it to create the recipient's USDC account:

- Circle's hook layout for Solana: `cctp-forward`, version 0, length 33, then
  byte `1` (create the account) and the 32-byte owner key; the burn's
  `mintRecipient` is the owner's USDC associated token account, not the wallet.
- The fee comes from `GET /v2/burn/USDC/fees/{src}/5?forward=true&includeRecipientSetup=true`
  (testnet 6 to 5: 115493 subunits, about 0.12 USDC, against about 0.05 into
  EVM). Without the account fee the forward fails after the burn.
- Bridge Kit has shipped this since 1.14.0 (provider 1.12.0).

### 5. The mint hash Iris already knows (finding F2, Whisk Cloud)

Route 1 of the check is `minted` with `mint_tx_hash` null. The worker records
`forwardTxHash` only when the message attests. At that moment Circle has not
minted yet, so the hash is missing. When the worker later sees the nonce used
on the destination, it has no candidate hash and never asks again. Iris's
`MessageV2` now has `destinationMintTxHash`, "the hash of the mint transaction
observed on the destination chain", and it holds the right hash for both
transfers of the check. Neither the SDK nor the worker reads it.

### Reviewed and not adopted

- **Post-mint actions and `GenericExecutor`.** Needs the upfront fee and a
  different recipient check in Whisk Cloud (finding C4). A separate ADR if
  ever.
- **Source swap.** Out of scope under ADR 2026-11-27 (USDC only).
- **Sui (domain 8) and Aptos (domain 9) on CCTP V2.** New wallet ecosystems,
  new burn builders and new decoders. A separate ADR if wanted.
- **Hook version 1 frames.** Only matter if Whisk adds hook bytes of its own.
  Version 0 stays documented.
- **CCTP for non-USDC tokens.** Whisk is USDC only.
- **Arc Testnet RPC move to `rpc.testnet.arc.io`.** Already done.

## Decision

1. **Registry.** Set the flags in the table above in
   `packages/cctp/src/chains/mainnet.ts` and `testnet.ts`, each locked by a
   registry test that names the chain and the flag.
2. **Forward from Stellar and Starknet.** Add `"stellar"` and `"starknet"` to
   the planner's forwarding sources. On a forwarded route from either, the
   engine:
   - burns with `deposit_for_burn_with_hook` and the 32-byte
     `CCTP_FORWARD_HOOK_DATA`, `destination_caller` zero, and the merchant's
     address as `mint_recipient`;
   - sets `max_fee` to the protocol fee plus the forward fee at the configured
     level, as the EVM and Solana routes do;
   - waits on Iris `forwardState` and never asks for a destination wallet;
   - on `forwardState: FAILED`, offers the existing manual mint through
     recovery, which still needs a destination wallet.
   Stellar's 7-decimal amounts keep going through `precision.ts`; the burn's
   amount and fee are 6-decimal subunits.
3. **Refuse unmintable recipients.** At quote time, before anything is
   signed, an EVM destination refuses the zero address and the destination's
   USDC contract address with `InvalidAddressError` and a reason the widget
   shows: "This is the USDC contract on <chain>, not a wallet. USDC sent here
   is lost." and "The zero address cannot receive USDC."
4. **Forward into Solana.** Add a `buildSolanaForwarderHookData(owner)` to
   `packages/cctp/src/forwarder`, ask Iris for the fee with
   `includeRecipientSetup=true`, set `mintRecipient` to the owner's USDC
   account, and let the planner forward into Solana from every source that
   forwards. A Solana destination wallet is then needed only for a failed
   forward.
5. **Whisk Cloud reads `destinationMintTxHash`.** The worker's Iris schema
   accepts `destinationMintTxHash`. When a transfer's nonce is used on the
   destination and no reported hash exists, the worker asks Iris once more and
   takes `destinationMintTxHash`, else `forwardTxHash`, as the candidate. The
   candidate is still proven from its receipt before it is stored, as today.
6. **Delivery in four pull requests**, each test first and preflight green:
   - A: decisions 1 and 3 (`@usewhisk/cctp` and `@usewhisk/core` patches);
   - B: decision 2 (core minor), after the maintainer's two testnet
     transfers;
   - C: decision 4 (cctp and core minor), after one EVM to Solana Devnet
     transfer to a fresh wallet with no USDC account;
   - D: decision 5 (Whisk Cloud).

## Diagram

```mermaid
sequenceDiagram
  participant P as Payer (Freighter)
  participant W as Whisk widget
  participant S as Stellar TokenMessengerMinter
  participant I as Iris
  participant F as Circle Forwarding Service
  participant A as Arc MessageTransmitterV2
  participant C as Whisk Cloud worker
  W->>I: GET fees/27/26?forward=true
  W->>W: check recipient (not zero, not USDC contract)
  P->>S: deposit_for_burn_with_hook(amount, 26, merchant, 0, max_fee, cctp-forward)
  S-->>I: message
  I->>F: attested, hook says forward
  F->>A: receiveMessage (mint to merchant)
  W->>I: poll forwardState until COMPLETE
  C->>I: messages(27, burn hash)
  I-->>C: destinationMintTxHash
  C->>A: read receipt, prove the mint, store hash
```

## Consequences

- A Stellar or Starknet payer signs once and needs one wallet. Same for any
  payer sending to a Solana merchant.
- Forwarded routes cost the payer the forward fee: about 0.03 USDC into Arc
  Testnet, about 0.12 USDC into Solana. Routes that used to be free of it now
  carry it. The fee shows in the quote, as on EVM routes.
- `maxFee` is spent in full on a forwarded burn. Fee levels matter more; the
  existing `forwarderFeeLevel` setting stays the control.
- Two more payment paths depend on Circle's relayer. A failed forward still
  has the manual mint in recovery, which needs the wallet the user avoided.
- A merchant who configured the USDC contract or the zero address as their
  receiving address gets a refused quote instead of a lost payment.

## Alternatives considered

- **A Whisk relayer that submits mints.** Whisk would hold keys and gas on
  every destination and become an operator of payments. Circle already does
  this inside CCTP with no new trust. Rejected.
- **Wait for Circle's docs to list Stellar and Starknet as forwarding
  sources.** The docs list forwarding by destination only, Circle's own SDK
  says the source does not matter, and eight real forwarded burns prove it.
  Rejected.
- **Keep the planner's allow list and add a per-chain `forwardingSource`
  flag.** Adds a flag Circle does not have. Rejected; the planner keeps its
  ecosystem list.
- **Flip Cronos Testnet's upfront fees on the strength of the deployed
  contract.** Circle does not list it. Wait for the docs.

## Verification

- Unit and wiring tests: registry flags per chain; recipient guard per EVM
  destination (USDC contract, zero address, ordinary address); planner
  forwarding from Stellar and Starknet and into Solana; the Stellar and
  Starknet forwarded routes in `routes.test.ts` (burn function, hook bytes,
  destination caller, `max_fee`, no destination wallet asked for, failed
  forward offers recovery); the Solana hook bytes against Circle's layout;
  the worker taking `destinationMintTxHash` on a late mint.
- Preflight on both repositories.
- Maintainer runs on testnet, from the playground with only one wallet
  connected each time:
  1. Stellar Testnet to Arc Testnet, 1 USDC, Freighter only.
  2. Starknet Sepolia to Arc Testnet, 1 USDC, Starknet wallet only.
  3. Base Sepolia to Solana Devnet, 1 USDC, MetaMask only, to a fresh Solana
     address with no USDC account.
  4. Base Sepolia to X Layer Testnet, 1 USDC, forwarded.
  5. Paste the Arc Testnet USDC address as the recipient: the quote is
     refused and nothing is signed.
  Each run ends `minted` in Whisk Cloud with a proven `mint_tx_hash`.
