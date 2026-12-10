// test/js/guard/shared/styleProvenance — quoted provenance words a bare literal emits.
//
// Shared by the guard and its hygiene probe so both read one pattern: a probe
// with its own copy could stay green while the guard's pattern drifted.
const PROVENANCE_QUOTED = /["'](?:intent|author|declared|none)["']/g;

/** Quoted provenance words in one executable block, in source order. */
const bareProvenance = (body: string): string[] =>
  [...body.matchAll(PROVENANCE_QUOTED)].map(m => m[0]);

export { bareProvenance, PROVENANCE_QUOTED };
