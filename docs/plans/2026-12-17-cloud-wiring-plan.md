# Plan: Whisk Cloud wiring in the SDK  (2026-12-17)

ADR: `usewhisk/platform` docs/adr/ADR-2026-10-23-phase-2-platform.md, Decisions 6 to 8
(approved). Plan: `usewhisk/platform` docs/plans/2026-10-30-2-3-verified-transfers-plan.md,
section 8. This plan covers what #195 left for the release: the code that turns the
cloud module on.

## Boundaries

- `packages/core`: config, `createWhisk`, the in-flight record, the public exports.
- `packages/react`: `WhiskProvider`, the screening refusal state, the recovery link.
- `examples/playground`: reads the app ID and Cloud URL from its env.
- Untouched: `packages/cctp`, the cloud module's behaviour (`core/src/cloud`, merged in
  #195), every route and executor.

## Interfaces

```ts
// core/src/types/config.ts
type WhiskConfig = {
  // existing fields
  appId?: string;
  cloudUrl?: string; // defaults to DEFAULT_CLOUD_URL
};
```

- `createWhisk(config)`: with `appId`, opens a `CloudSession`, builds `createCloudApi`,
  and returns `withWhiskCloud(engine, ...)`. Without it, the engine is exactly as today.
  `failClosed` comes from the verified remote config, else `false`.
- `WhiskClientConfig` (react) gains the same two fields and passes them through.
- Exported from `@usewhisk/core`: `ScreeningError` (class), and the cloud types an
  integrator can see (`CloudState`). The session, API and wrapper stay internal.
- `InflightRecord` gains `cloudTransferId?: string`, written once the report answers.

## State changes

- In-flight records persist `cloudTransferId`. Old records without it still load.
- The session caches the last verified config in the existing cloud storage.

## Test strategy (failing first)

1. `createWhisk` with an `appId` screens during the quote and reports the burn hash,
   against a fake fetch. Without one, no request is made.
2. A `hit` throws `ScreeningError` before any wallet call; a failed report never fails
   the payment (existing #195 tests, now through `createWhisk`).
3. A reported transfer stores `cloudTransferId` in the in-flight record, and a resumed
   transfer reports its mint with it.
4. React: `ScreeningError` shows "This payment can't be completed" with no address or
   list named; the in-flight panel shows the recovery link once a transfer ID exists.
5. Testnet suite unchanged with no app ID.

## Mainnet app ID requirement

ADR Decision 6.8 makes `appId` required on mainnet sources, and holds that release until
Whisk Cloud is online. This plan does not turn the requirement on: `appId` stays
optional everywhere, so nothing changes for anyone who does not set it. The requirement
ships in its own PR once Whisk Cloud is deployed.

## Steps

1. Tests commit (red).
2. Core: config fields, `createWhisk` wiring, `cloudTransferId`, exports.
3. React: provider pass-through, refusal state, recovery link.
4. Playground reads `NEXT_PUBLIC_WHISK_APP_ID` and `NEXT_PUBLIC_WHISK_CLOUD_URL`.
5. Preflight, then the 2.3 end-to-end check against the local stack: one transfer from
   each of the five source chains reaches `minted`, plus a Solana forward (F14) and a
   seeded sanctioned address blocking the quote.
6. Release note and changeset (core and react minor).
