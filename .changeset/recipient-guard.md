---
"@usewhisk/core": patch
---

A quote into an EVM chain now refuses the zero address and the destination's own USDC contract with `InvalidAddressError`, before anything is signed. Both are valid addresses, but USDC burned to them is never minted. The error messages say why: "The zero address cannot receive USDC." and "This is the USDC contract on <chain>, not a wallet. USDC sent here is lost."
