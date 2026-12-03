# core/layer delivery index

This page indexes recently delivered slices of the core/layer refactor. The
authoritative long-form design master is the local working note
`.foliplus/notes/core-layer-holistic-design.md` (local unpublished note); it is not a published document and
is intentionally not copied here. Each line below names one delivered slice,
what changed, and the review that carried it.

## Delivered slices

- **Filter intent persistence** — Filter choices are persisted on the order document instead of a host-owned callback store ([#1607](https://github.com/Zeroto521/foliplus/pull/1607)).
- **Stage 4 command dispatch** — Order writes go through typed command dispatch in `core/layer/command/` ([#1622](https://github.com/Zeroto521/foliplus/pull/1622)).
- **Stage 4 apply effects** — `apply.ts` invokes one ordered effect-handler table instead of calling each port inline ([#1628](https://github.com/Zeroto521/foliplus/pull/1628)).
- **Stage 5 runtime presence** — Presence and the per-layer row store share `core/layer/runtime/presence.ts`; the standalone `LayerRuntimeStore` module is gone ([#1623](https://github.com/Zeroto521/foliplus/pull/1623)).
- **Stage 5a runtime mapping** — The local note `.foliplus/notes/core-layer-stage5-runtime-mapping.md` (local unpublished note) records which state belongs in `runtime/` and which seams stay elsewhere; this line is a pointer, not a new design decision.
- **Leaf hidden-state bits** — One bitmask (Filter / Fold / Visibility / Marker) owns hidden facts, with a Filter-only DOM class projection ([#1621](https://github.com/Zeroto521/foliplus/pull/1621)).
- **Intent vocabulary** — State-helper and local names now use the `intent*` family (`intentOpinion`, `intentRoles`, `intentFolders`, `intentGlyph`, `intentColor`, `isIntentSet`) ([#1624](https://github.com/Zeroto521/foliplus/pull/1624), [#1626](https://github.com/Zeroto521/foliplus/pull/1626)).
- **Provenance vocabulary** — `author` / `declared` / `intent` share one `PLACEMENT_SOURCE` table and a guard rejects the retired spellings ([#1631](https://github.com/Zeroto521/foliplus/pull/1631)).

## Next slice

- **Stage 6 query plan** — The read-only LayerAPI contract (`view()`, `getLayer()`, `dispatch()`) is scoped in the local planning notes `.foliplus/notes/layerapi-semantic-query-design.md` (local unpublished note) and `.foliplus/design/search-layer-mode.md` (local unpublished note); the earlier semantic-query slice landed in ([#1496](https://github.com/Zeroto521/foliplus/pull/1496)). No query code is delivered by this documentation page.

## Vocabulary note

This index deliberately uses the singular `aggregate` and `dimension` nouns and the `intent*`
source family. Retired plural identifiers and `user*` provenance names are not used here; see the
provenance entry above for the guard that keeps them out.
