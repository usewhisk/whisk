---
date: 2026-12-15
feature: The webhook pipeline test runs offline
scope: fix
scenario-impact: none
---

# The webhook pipeline test runs offline

`packages/core/src/webhooks/integration.test.ts` built its engines without a `fetch`,
so every quote read the sender's USDC balance from `https://mainnet.base.org`. When that
public RPC was slow the two tests hit vitest's 5 second limit and failed (finding F9 of
the 2.3 testnet check). Both engines now use the fake Iris and RPC from the test
harness, and the global `fetch` throws, so a test that reaches the network fails at
once instead of timing out. No package code changes.
