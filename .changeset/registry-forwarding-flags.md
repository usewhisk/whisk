---
"@usewhisk/cctp": patch
---

Circle forwards into X Layer, Plasma and Cronos on mainnet and testnet, so `forwardingDestination` is now `true` for all six. Plasma (mainnet and testnet) and Cronos mainnet take upfront fees through `TokenMessengerWithFees`, so `upfrontFeeSource` is `true` there. X Layer and Cronos Testnet stay on `maxFee`: Circle's quote service does not sign for X Layer, and Circle's address table does not list `TokenMessengerWithFees` for Cronos Testnet.
