# @usewhisk/cctp

## 0.2.0

### Minor Changes

- c401880: Circle forwards bridges into Solana. The burn asks Circle to create the recipient's USDC account when it is missing, the quote includes that rent, and the payer no longer connects a Solana wallet. `buildSolanaForwarderHookData` and the `includeRecipientSetup` fee option are new in `@usewhisk/cctp`. A Solana wallet still signs the mint with `useForwarder: false`, or from recovery if Circle reports a failed forward.

## 0.1.4

### Patch Changes

- c929501: Circle forwards into X Layer, Plasma and Cronos on mainnet and testnet, so `forwardingDestination` is now `true` for all six. Plasma (mainnet and testnet) and Cronos mainnet take upfront fees through `TokenMessengerWithFees`, so `upfrontFeeSource` is `true` there. X Layer and Cronos Testnet stay on `maxFee`: Circle's quote service does not sign for X Layer, and Circle's address table does not list `TokenMessengerWithFees` for Cronos Testnet.

## 0.1.3

### Patch Changes

- c044824: `DepositForBurn` and `MessageReceived` in `@usewhisk/cctp/abi` now mark the same fields as indexed as the deployed V2 contracts: `minFinalityThreshold` on `DepositForBurn`, and `nonce` and `finalityThresholdExecuted` (not `sourceDomain`) on `MessageReceived`. Decoding a real log with the old ABIs failed or read the wrong fields. The SDK itself never decodes either event, so payments were not affected.

## 0.1.2

### Patch Changes

- 789904d: `@usewhisk/cctp` no longer depends on `@solana/spl-token`. It used it for one constant, the SPL Token program ID, and the package pulled in `bigint-buffer`, which carries a high-severity advisory (CVE-2025-3194) with no fixed release. Installs of `@usewhisk/cctp` alone no longer include it. `@usewhisk/core` still uses `@solana/spl-token` to build Solana transfers.

## 0.1.1

### Patch Changes

- bf91a52: Refuse Starknet recipients that cannot hold the payment. A quote into Starknet now
  rejects an address that fits in 20 bytes, which is almost always an Ethereum address
  pasted by mistake, and an address past the end of Starknet's address range, with
  `InvalidAddressError`. It also reads the address on chain and refuses one with no
  account deployed, with `RouteUnavailableError` reason `recipient_not_deployed`, unless
  the quote passes `allowUndeployedRecipient: true`. The connected Starknet wallet's own
  address is never asked about. `<WhiskSend>` asks the payer to confirm an undeployed
  address before it quotes. `@usewhisk/cctp` adds `getStarknetClassHashAt`.

  `engine.maxSendable` no longer checks the stand-in recipient, so Max works for a bridge
  into Solana or Starknet before a recipient is entered.

## 0.1.0

### Minor Changes

- 843ca6d: First release. The Circle CCTP V2 protocol layer that `@usewhisk/core` is built on:
  the chain registry for every launch-set chain on mainnet and testnet, burn and mint
  builders for EVM, Solana, Stellar and Starknet, exact fee maths in bigint subunits,
  and an Iris client with rate limiting, POST re-attest and route-sized polling.
