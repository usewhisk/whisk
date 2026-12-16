---
"@usewhisk/cctp": minor
"@usewhisk/core": minor
"@usewhisk/react": patch
---

Circle forwards bridges into Solana. The burn asks Circle to create the recipient's USDC account when it is missing, the quote includes that rent, and the payer no longer connects a Solana wallet. `buildSolanaForwarderHookData` and the `includeRecipientSetup` fee option are new in `@usewhisk/cctp`. A Solana wallet still signs the mint with `useForwarder: false`, or from recovery if Circle reports a failed forward.
