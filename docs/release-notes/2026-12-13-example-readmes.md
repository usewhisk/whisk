---
date: 2026-12-13
feature: Example READMEs match the code
scope: fix
scenario-impact: none
---

# Example READMEs match the code

The run steps in `examples/*/README.md` now work from a fresh clone
([#169](https://github.com/usewhisk/whisk/issues/169)).

- Every example says to run `pnpm build` after `pnpm install`. The examples import
  `@usewhisk/core` and `@usewhisk/react` from `dist/`, so without a build a Vite
  example fails on `@usewhisk/react/styles.css` and a Next.js example answers 500.
- The `.env.example` copy commands use paths from the repo root, where the other
  commands run.
- Ports match each `package.json`: donate-button 3011, invoice-link 3014,
  payroll-batch 3013, themed-saas 3012. vue-headless notes that it shares 3014 with
  invoice-link.
- donate-button pins `destinationChain` to Optimism Sepolia, as `donate-card.tsx`
  does.
- ecommerce-checkout no longer says the example receives a webhook. It has no
  backend and points to the checkout flow doc for server-side verification.
- node-headless lists the env vars each script reads. `payroll.ts` and `refund.ts`
  sign with `PRIVATE_KEY` through the viem adapter, not Circle DCW, and the scripts
  do not load a `.env` file. The checkout flow link points at the doc in this repo,
  and the webhook round-trip names the `/webhook` path.
- playground uses its real package name, `@usewhisk/playground`, and its own
  `.env.example`, and explains that it runs the built packages, so `pnpm dev` keeps
  them current.
- vue-headless describes its viem `EvmAdapter` instead of App Kit and lists the
  chains it offers.

Docs only. No package code changed.
