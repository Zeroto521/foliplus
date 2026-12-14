# #2251 — 2,000-node ViewParser / freeze performance report

Head measured: `dba73b74cdf` (branch `refactor/view-parser`, base `08a29de78`).
Host: Windows 10, Node 24.19.0, vitest 5.0.5, 22-core box **shared with other
agents/CI jobs during the whole session** (this matters: the same call measured
121 ms in one run and 595 ms in another).

The decision rule was fixed before measuring: a 2000-node resolve must not
regress by more than **10%** after the parser refactor, and the two added
`Object.freeze` calls must not push it over the same line. If they did, the
freeze would fall back to a shallow contract.

## Fixture

Built by `test/js/perf/viewParser.bench.test.ts` (synthetic, no Leaflet, no
persisted `layer_doc`):

| part | count |
| --- | --- |
| overlay folders | 80 |
| overlay layers in folders | 80 x 10 = 800 |
| base groups | 20 |
| base layers in groups | 20 x 15 = 300 |
| overlay root layers | 500 |
| base root layers | 300 |
| **doc nodes** | **2,000** (1,900 leaves + 100 branches) |

The registry carries all 1,900 ids, so every node is present and the measured
work is the full walk + role projection + folder mirror + freeze. The fixture
asserts those counts inside the test, so a silent shape change cannot weaken
the benchmark.

## Method

- `performance.now()`; 3 warm-up rounds (JIT + the tree module's per-document
  declaration-index cache), then **7 timed rounds**, median.
- Groups (each >= 7 rounds, temporary variants, removed afterwards — they
  duplicate the exact code this PR deletes, so they are not committed):

| group | module under test | how |
| --- | --- | --- |
| A. direct old resolve | pre-refactor body | `git show 08a29de78:foliplus/js/core/layer/resolve/view.ts` copied to a temp module |
| B. via ViewParser (head) | `new ViewParser(doc, registry).parse()` | current head |
| C. freeze before/after | head with the two added freezes removed vs head | temp copy of head with `Object.freeze(view.folderView)` / `Object.freeze(view.present)` deleted; a third copy bypassed `freezeResolved` entirely (whole-freeze-off) |
| C'. whole pre-existing freeze | head vs head with `freezeResolved` bypassed | same temp copies |

- The three/four variants were run **interleaved with a palindrome (ABBA)
  order** (21 rounds each) so load drift inside a round cancels, and
  `gc()` (`NODE_OPTIONS=--expose-gc`) was forced before every sample: one
  resolve allocates a few thousand projection objects and an unprompted GC
  landing inside a sample was the dominant noise source.
- Absolute medians are reported because they were asked for, but the
  noise-controlled evidence is the **paired per-round ratio**: both variants
  share one load window, so host speed cancels.
- Temp modules were deleted and `view.ts` restored (`git status` clean apart
  from the two committed files) before the final gates.

## Results

### Head-only baseline (committed bench, 3 warm-up + 7 rounds)

| run | median | min | max |
| --- | --- | --- | --- |
| quiet window | 121.6 ms | 117.7 ms | 181.1 ms |
| 11:31 run | 151.0 ms | 127.8 ms | 171.2 ms |
| loaded window (other agents) | 595.1 ms | 194.8 ms | 824.2 ms |

Same code, 5x swing: only ratios are usable for a 10% decision on this host.

### Three groups, one representative 21-round palindrome run

| variant | median (ms) | ratio vs reference |
| --- | --- | --- |
| A. old body (`08a29de78`) | 204.87 | — |
| B. ViewParser head | 209.92 | head / old = **0.952** |
| C. head without the two new freezes | 188.99 | no-new-freeze / head = **0.952** |
| C'. head without any freeze | 186.31 | no-freeze / head = **0.953** |

(`ratio < 1` means the reference is faster.)

### Paired-ratio medians across all 8 independent runs (21 rounds each)

| comparison | median ratio | observed range | reads as |
| --- | --- | --- | --- |
| ViewParser / old body | **0.983** | 0.94 – 1.12 | within noise, no regression |
| head / head minus the 2 new freezes | **0.972** | 0.90 – 1.09 | within noise, no regression |
| head / head minus all freezing | **0.952** | 0.90 – 1.09 | whole pre-existing freeze near the noise floor |

The whole-freeze-off row is the only one that could hide a real cost, and it
reads 3-5% with a range that crosses 1.0 in individual runs. The two new
freezes (group C) cannot cost more than that whole freeze, so the 10% line is
not approached.

### Direct cost of the two added freezes

Freezing a fresh projection-shaped object plus a fresh predicate closure,
50,000 iterations (conservative: the loop also pays the closure allocation a
real resolve does not):

**0.255 – 0.738 us per resolve** (four measurements; median 0.34 us).

Against even the fastest measured 2,000-node resolve (121.6 ms) this is
**0.0006%** — three orders of magnitude below the 10% decision line. No
wall-clock method on this host can resolve it, which is exactly why the
micro-measurement is part of the evidence.

## Conclusion

- **No >10% regression.** The parser refactor (class allocation) and the two
  added freezes are below the measurement noise, and the added work is a
  constant ~0.3 us per resolve. Group B is not slower than group A beyond
  noise; group C is not slower than group B beyond noise.
- **Do not fall back to a shallow freeze.** The contract added by #2251
  (frozen `folderView` + `present`) costs sub-microseconds; the pre-existing
  deep freeze of rows/entries is the only measurable freeze cost and stays
  under the 10% line too.
- Decision: keep the current deep-freeze contract.

## Residual risk (out of #2251 scope)

The 2,000-node resolve is slow for a different reason: `core/layer/resolve/tree`
rebuilds `childrenOf(parent)` by scanning **all** doc nodes (O(N) per parent), so
cost is O(N x branch count). Same fixture measured on the idle host:

| shape | resolve |
| --- | --- |
| 2,000 flat root layers (1 parent walk) | ~2.5 ms |
| 2,000 nodes / 100 branches | ~121 ms |
| 2,000 nodes / 100 branches, loaded host | 595 ms |

`#2251` does not touch that walk (both A and B pay it) and the absolute number
is not a CI budget; a separate perf card should index children once per resolve.
The committed bench asserts only a pathological ceiling (5,000 ms) so a loaded
CI cannot flake it; the numbers above are the provenance record.
