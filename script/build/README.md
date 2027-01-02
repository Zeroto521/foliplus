# script/build

Build tooling. `bundle-size-check.mjs` is the size gate; `bundle-size-lib.mjs`
holds the exit-code table shared with the FUSE gate.

## Size gate policy

A bundle is reported as material growth only when **both** bars are crossed:

- more than `bundle.growthPct` over its baseline (`DEFAULT_THRESHOLD` in
  `bundle-size-check.mjs`, read from `script/budget.json`), and
- more than `bundle.minGrowthBytes` of brotli growth (`MIN_GROWTH_BYTES` in the
  same file, read from `script/budget.json`).

The two conditions are ANDed on purpose. A percentage alone is noise on a small
bundle (a 33 B swing is 8.9% of 371 B), and a byte floor alone would let a large
bundle grow without limit. Once a bundle is large enough that
`bundle.growthPct` of its baseline exceeds `bundle.minGrowthBytes`, the byte bar
is inert and the percentage alone decides. `--enforce` turns the verdict into
an exit code; without it `check` only reports.
