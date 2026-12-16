---
date: 2026-12-16
feature: ws and cross-spawn lifted past new advisories
scope: chore
scenario-impact: none
---

# ws and cross-spawn lifted past new advisories

CI's dependency audit failed on every PR after three high advisories were published
in December 2026:

- GHSA-37g9-w4hg-h9qr: `ws` answers every ping with a pong without a limit, so a
  peer can exhaust memory. Fixed in 7.5.14 and 8.23.0.
- GHSA-m6qr-m48x-3xhh and GHSA-w3gc-668g-rf8f: `cross-spawn` lets arguments or the
  command inject on Windows. Fixed in 7.1.1.

The overrides for `ws` now start at 7.5.14 and 8.23.0, and a new one lifts
`cross-spawn` 7 to 7.1.1. Every parent's range already allows the patched versions.
The lockfile changes only `ws`, `cross-spawn` and the two wrappers that name the `ws`
version (`isows`, `isomorphic-ws`). No published package changes, so there is no
changeset.
