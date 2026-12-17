---
date: 2026-12-17
feature: vite lifted past a dev server advisory
scope: chore
scenario-impact: none
---

# vite lifted past a dev server advisory

CI's dependency audit failed on every PR after GHSA-p4f5-76q4-ffq7 was published on
2026-12-16. A Vite dev server reachable over the network lets a remote caller run code.
Vite 6 is fixed in 6.4.6.

A new override lifts Vite 6 to 6.4.6, and the three Vite examples now ask for
`^6.4.6` directly. The lockfile changes only `vite` and the packages that name its
version in their peer key (`vitest`, `fumadocs-mdx`). The examples are private and no
published package changes, so there is no changeset.
