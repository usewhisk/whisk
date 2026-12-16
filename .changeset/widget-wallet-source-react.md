---
"@usewhisk/react": patch
---

`WhiskSend` moves the source chain to a wallet the payer has just connected when the source chain's own ecosystem has no wallet, so connecting Freighter or Phantom no longer leaves the widget asking to connect a wallet. A chain the payer picks, or one the integrator locks with `sourceChain`, stays put. The submit button also says "Getting a quote…" while a quote is in flight, instead of sitting disabled with no reason.
