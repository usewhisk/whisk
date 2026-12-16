---
date: 2026-12-14
feature: The widget follows the wallet the payer connects
scope: fix
scenario-impact: none
---

# The widget follows the wallet the payer connects

Found in the platform 2.3 testnet check.

- **Source chain follows a new wallet** (`@usewhisk/react`): with the source chain on Arc
  Testnet and no EVM wallet, connecting Freighter left the widget saying "Connect
  wallet". Now a wallet the payer has just connected, on another ecosystem than the
  source chain's when that one has none, moves the source to the first configured chain
  of its ecosystem on the same network. Only a new connection moves it: a chain the payer
  picks stays picked, and a `sourceChain` the integrator locks never moves.
- **A quote in flight says so** (`@usewhisk/react`): the submit button reads "Getting a
  quote…" while the engine quotes, instead of sitting disabled with no reason.
- **"Connect an EVM wallet"** (`@usewhisk/core`): the route planner and the mint path
  share one phrase, with the right article and the chain's label ("on Arc Testnet", not
  "a evm wallet ... on Arc_Testnet").
- **No App Kit claims in the examples:** the playground, the e-commerce checkout and the
  donate button said "Built on Circle App Kit"; they now credit Circle CCTP, and
  `scripts/usdc-only.test.mjs` covers every example's source.
