# script/build

Build tooling. `bundle-size-check.mjs` is the size gate; `bundle-size-lib.mjs`
holds the exit-code table shared with the FUSE gate.

## Size gate policy

A bundle is reported as material growth only when **both** bars are crossed:

- more than **10%** over its baseline (`DEFAULT_THRESHOLD`), and
- more than **128 B** of brotli growth (`MIN_GROWTH_BYTES`).

The two conditions are ANDed on purpose: a percentage alone is noise on a
small bundle (a 33 B swing is 8.9% of 371 B), and a byte floor alone would
let a large bundle grow without limit. Above 1,280 B the byte bar is inert
(10% is already more than 128 B). `--enforce` turns the verdict into an exit
code; without it `check` only reports.

The implementation is `bundle-size-check.mjs`: `DEFAULT_THRESHOLD`,
`MIN_GROWTH_BYTES` and the AND at the material/over computation.
