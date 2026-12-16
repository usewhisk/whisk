---
"@usewhisk/core": minor
---

Stellar and Starknet bridges into an EVM chain that Circle forwards to no longer ask for an EVM wallet. The burn carries Circle's forward hook, `maxFee` covers the forward fee, and Circle mints on the destination. A forward Circle reports as failed returns a failure with the recovery snapshot, so the mint can still be finished by hand. With `useForwarder: false` the EVM wallet signs the mint as before.
