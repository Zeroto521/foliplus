// script/build/schema-fingerprint — the one reader of SCHEMA_FINGERPRINT embedded in the generated config-schema.ts
/**
 * Extract the schema fingerprint from the generated `config-schema.ts`.
 *
 * `emit-config-schema.mjs` writes `const SCHEMA_FINGERPRINT = "<12hex>";` into
 * the generated file (the sha256 of the canonical schema dump, byte-identical
 * to Python `foliplus._config_schema.compute_schema_fingerprint()`). Two consumers need
 * that value without spawning Python: `emit-config-schema.mjs --verify` (checks
 * the committed file carries the dump's hash) and `esbuild-config.mjs` (inlines
 * it as `__FOLIPLUS_SCHEMA__`). Sharing the reader here keeps the two from
 * drifting off the writer's exact emission.
 *
 * Returns the 12-hex value, or `null` when the file carries no valid
 * `SCHEMA_FINGERPRINT` (missing, hand-edited, or not a 12-hex digest) — the
 * callers turn that into a build/verify failure.
 */
const SCHEMA_FINGERPRINT_RE = /const SCHEMA_FINGERPRINT = "([0-9a-f]{12})"/;

const extractSchemaFingerprint = tsText =>
  SCHEMA_FINGERPRINT_RE.exec(tsText)?.[1] ?? null;

export { extractSchemaFingerprint };
