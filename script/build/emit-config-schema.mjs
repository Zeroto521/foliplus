#!/usr/bin/env node
// script/build/emit-config-schema — config-schema.ts generated from the Python dump, so CONFIG drift becomes a typecheck error
/**
 * Generate `foliplus/js/config-schema.ts` from the schema dump JSON.
 *
 * Reads the output of `python -m foliplus._config_schema --dump` (or a file with
 * the same JSON) and writes a TypeScript module that declares:
 *
 *   - `ConfigCommon` — the base fields every control emits (name, position,
 *     locale_tables, locale_code).
 *   - Per-control interfaces (`ConfigFullscreen`, `ConfigScale`, …)
 *     with that control's declared fields as required (per the schema's
 *     `optional` flag).
 *   - `ComponentConfig` — the flat merged interface for backward
 *     compatibility with the existing `global.d.ts` shape. All fields are
 *     optional except `name`, plus a `[key: string]: unknown` escape hatch.
 *
 * The generated file is the single TS-side declaration surface for the CONFIG
 * contract. `global.d.ts` imports `ComponentConfig` from here instead of
 * defining it inline, so drift between Python and TS is a typecheck error
 * rather than a silent `unknown`. It also embeds `SCHEMA_FINGERPRINT` (the
 * 12-hex sha256 of the dump) so esbuild-config.mjs can inline it as
 * `__FOLIPLUS_SCHEMA__` without a separate stamp file or a Python spawn.
 *
 * Usage: node script/build/emit-config-schema.mjs [--json <path>] [--out <path>] [--verify]
 *
 * Reads <path> (default: stdin), writes <path> (default:
 * foliplus/js/config-schema.ts). The `config-schema-verify` Makefile target runs
 * it with --verify (which never writes) after the Python dump; the JS build
 * entry does not run it. Also runnable standalone for local iteration.
 */
import { help, parseArgs, runCli } from "../args.mjs";
import { repoRoot } from "./build-path.mjs";
import { PrettierOptions } from "./prettier-config.mjs";
import { isPlainObject, readJson, readStdinJson, readTextOr } from "./read-input.mjs";
import { extractSchemaFingerprint } from "./schema-fingerprint.mjs";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { format } from "prettier";

const SPEC = {
  json: {
    type: "string",
    desc: "Path to the schema dump JSON (default: read from stdin)",
  },
  out: {
    type: "string",
    default: resolve(repoRoot(import.meta.url), "foliplus/js/config-schema.ts"),
    desc: "Output path for the generated TS file",
  },
  verify: {
    type: "bool",
    desc: "Don't write; compare against --out and fail if the committed file is stale",
  },
};

/** argv-level CLI front: help and malformed input resolve to their exit code
 *  here, so `main` stays the option-driven pipeline the tests drive. */
const runMain = async (argv = process.argv.slice(2)) => {
  const raw = parseArgs(argv, SPEC);
  if (raw.help) {
    console.log(help(SPEC));
    return 0;
  }
  if (raw.errors.length) {
    console.error(raw.errors.join("\n"));
    console.error(help(SPEC));
    return 1;
  }
  return main(raw);
};

// ── Type tag → TS type mapping ────────────────────────────────────────────
// Kept in sync with foliplus/_config_schema/tag.py's ShapeTag enum (each
// member's `ts` is its render) plus FOREIGN_TAGS.
// Adding a new tag there without adding it here is caught by the
// `unknown_tag` error below, which fails the build loudly.
//
// Tags are TS type names: a tag that is a name renders as that name, so
// `NumberStyle` → `NumberStyle` rather than `number_style` → `NumberStyle`.
// The three primitives that are not names (`bool` → `boolean`, `any` →
// `unknown`, `null` → `null`) stay spelled as their Python-side form.

// A FieldSpec `ts` tag renders through RENDER_MAP alone: it is either a TS
// primitive keyword (bool → boolean), an inline base-object construct
// (object → Record<string, unknown>), an imported name (renders as itself),
// or the special `string | CustomProvider` union. The old PRIMITIVES / OBJECTS
// split was a JS-internal classification whose two renderType branches were
// identical, so it is folded into a single RENDER_MAP membership check rather
// than mirrored as a second table. RENDER_MAP itself is adjudicated to stay a
// JS constant (2026-12-29 ruling: it was reworked in PR-JS and is kept).
const RENDER_MAP = {
  bool: "boolean",
  number: "number",
  string: "string",
  null: "null",
  any: "unknown",
  object: "Record<string, unknown>",
  object_string: "Record<string, string>",
  object_nested: "Record<string, Record<string, string>>",
  object_unknown: "Record<string, unknown>",
  array_string: "string[]",
  array_number: "number[]",
  array_unknown: "unknown[]",
  ControlPosition: "ControlPosition",
  // Not a name: the SearchControl `provider` field is a union of a built-in
  // provider id and a custom CustomProvider dict. Python has no alias to
  // name that union, so the tag renders it inline. Kept out of IMPORTS and
  // of the Python ↔ TS name check for exactly this reason.
  "string | CustomProvider": "string | CustomProvider",
};

/** Names imported from other modules in the generated file. Mirrored by
 *  foliplus/_config_schema/tag.py's IMPORTS; the Python side checks that every
 *  tag which renders as a name appears here, so a rename on one side fails
 *  the dump instead of emitting an unimported type. `NormalizerSpec` is the
 *  recursive declarative-normalizer type owned by core/geocode/normalizer.ts;
 *  it is referenced as a shape leaf so `CustomProvider.normalize` stays typed
 *  without the generator having to inline a recursive union grammar. The
 *  import goes through the `#core/geocode` tier barrel, as the import-boundary
 *  guard requires for cross-tier core imports. */
const IMPORTS = [
  { name: "ControlPosition", from: "leaflet" },
  { name: "CustomProvider", from: "#core/geocode/index.js" },
  { name: "NormalizerSpec", from: "#core/geocode/index.js" },
];

/** The shape-leaf → TS-render table is not hand-written here: it is the single
 *  source owned by `foliplus/_config_schema/tag.py` and exported in the schema
 *  dump's `tags.shapePrimitives` field. `readVocab` below extracts it (and
 *  validates the dump's `tags` section), and every render function that needs
 *  it receives it as a parameter. A new leaf, a changed render or a changed
 *  leaf flag on the Python side therefore reaches the generator through the
 *  dump instead of drifting from a JS mirror. */
const isShapePrimitive = (v, shapePrimitives) =>
  Object.prototype.hasOwnProperty.call(shapePrimitives, v);

/** Tell a primitive union apart from a literal union. JSON flattens Python
 *  tuples into lists, so the container cannot decide: the only signal is the
 *  content. A list of ≥2 primitive names renders unquoted (`string | number`);
 *  any other all-string list is a literal union (`"base" | "overlay"`). The
 *  length floor keeps a one-element list a literal, so ("string",) cannot
 *  quietly become a bare `string`. Primitive lookup is own-property only —
 *  `in` and `[]` follow Object.prototype, so a shape element named "constructor"
 *  would otherwise read as a primitive resolving to Object's constructor. */
const isPrimitiveUnion = (x, shapePrimitives) =>
  x.length >= 2 && x.every(v => isShapePrimitive(v, shapePrimitives));

/** True when `t` is a union at its own top level — a `|` outside every pair
 *  of braces, brackets, and parens. Depth matters: `{ group: "base" |
 *  "overlay" }` is an object holding a union, not a union itself, and must
 *  not be parenthesized. */
const isTopLevelUnion = t => {
  let depth = 0;
  for (const ch of t) {
    if (ch === "{" || ch === "[" || ch === "(") depth += 1;
    else if (ch === "}" || ch === "]" || ch === ")") depth -= 1;
    else if (ch === "|" && depth === 0) return true;
  }
  return false;
};

/** A union is ambiguous only as an array's item type: `string | number[]`
 *  parses as an array of numbers, so parens are needed there. `Record<…>` and
 *  object members read fine without them. */
const parenthesize = t => (isTopLevelUnion(t) ? `(${t})` : t);

/** Render a shape descriptor (from FieldSpec.shape) as a TS type.
 *
 * Shape grammar (validated by validate_shape on the Python side):
 *   - "string" / "number" / "bool" / "null" → TS primitive (bool → boolean)
 *   - "array_string" → TS string[] (the general list-of-strings leaf)
 *   - "array_number" → TS number[] (the list-of-numbers leaf)
 *   - null → TS null
 *   - ["string", "number"] (every element a primitive name, ≥2 of them) →
 *     primitive union, unquoted
 *   - ["a", "b"] (any other all-string list) → literal union, quoted
 *   - [X, "?"] → optional field marker (dict value only)
 *   - [[...]] / [{...}] → array, the item parenthesized when it is a union
 *   - {"*": V} → Record<string, V>
 *   - {name: V} → object with named keys
 *
 * JSON serializes Python tuples as lists, so the JS side disambiguates by
 * content: length-2 ending in "?" → optional marker; an all-primitive-name
 * list → primitive union; any other all-string list → literal union; a list
 * holding a non-string → array.
 */
const renderShape = (x, path = "", shapePrimitives) => {
  if (x === null) return "null";
  if (typeof x === "string") {
    if (!isShapePrimitive(x, shapePrimitives)) {
      throw new Error(
        `Unknown shape primitive "${x}" at ${path} — expected one of ${Object.keys(shapePrimitives).sort().join(", ")}`,
      );
    }
    return shapePrimitives[x];
  }
  if (Array.isArray(x)) {
    if (x.length === 2 && x[1] === "?") {
      throw new Error(
        `Optional marker (X, "?") at ${path} is only valid as a dict value`,
      );
    }
    if (x.every(v => typeof v === "string")) {
      if (isPrimitiveUnion(x, shapePrimitives)) {
        return x.map(v => shapePrimitives[v]).join(" | ");
      }
      // A union mixing a literal with null (e.g. ["equal", "null"]): null
      // is a primitive name and must render unquoted (`"equal" | null`),
      // while the literals stay quoted. `isPrimitiveUnion` above already
      // handles the all-primitive case (["bool", "null"] → boolean | null);
      // this branch handles the mixed one, where a literal such as "equal"
      // sits beside null and cannot take the primitive path.
      if (x.includes("null")) {
        return x.map(v => (v === "null" ? shapePrimitives.null : `"${v}"`)).join(" | ");
      }
      return x.map(v => `"${v}"`).join(" | ");
    }
    if (x.length !== 1) {
      throw new Error(
        `array shape must have exactly one element at ${path} (write homogeneous arrays as [ITEM]); got ${x.length}`,
      );
    }
    return `${parenthesize(renderShape(x[0], `${path}[0]`, shapePrimitives))}[]`;
  }
  if (typeof x === "object") {
    const keys = Object.keys(x);
    if (keys.length === 1 && keys[0] === "*") {
      return `Record<string, ${renderShape(x["*"], `${path}.*`, shapePrimitives)}>`;
    }
    return `{ ${keys
      .map(k => {
        const v = x[k];
        if (Array.isArray(v) && v.length === 2 && v[1] === "?") {
          return `${k}?: ${renderShape(v[0], `${path}.${k}`, shapePrimitives)}`;
        }
        return `${k}: ${renderShape(v, `${path}.${k}`, shapePrimitives)}`;
      })
      .join("; ")} }`;
  }
  throw new Error(`Unknown shape type at ${path}: ${typeof x}`);
};

/** Render one field's TS type, including nullable suffix.
 *
 * When the field carries a `name` (a generated alias), the rendered base
 * type is the name — the alias definition is emitted elsewhere by
 * buildConfigSchema. This covers both shape-driven types (complex objects/
 * arrays) and union-driven types (literal unions like NumberStyle).
 */
const renderType = field => {
  let base;
  if (field.name) {
    base = field.name;
  } else if (field.ts === "union") {
    if (!field.values?.length) {
      throw new Error(`Field with ts='union' must have non-empty values`);
    }
    base = field.values.map(v => `"${v}"`).join(" | ");
  } else if (Object.prototype.hasOwnProperty.call(RENDER_MAP, field.ts)) {
    base = RENDER_MAP[field.ts];
  } else {
    throw new Error(`Unknown FieldSpec.ts tag: ${JSON.stringify(field.ts)}`);
  }
  if (field.nullable) {
    return `${base} | null`;
  }
  return base;
};

/** Above this length a note becomes a JSDoc block above the field instead of
 *  a trailing comment — a 90-char trailing comment wraps badly, and dropping
 *  the note was silent data loss. */
const TRAILING_NOTE_MAX = 60;

/** Format one field as one or two TS lines: a JSDoc block for a long or
 *  multi-line note, then the property line. A short single-line note is a
 *  trailing comment on the property line itself. */
const formatField = (name, field, indent = "  ") => {
  const opt = field.optional ? "?" : "";
  const type = renderType(field);
  const line = `${indent}${name}${opt}: ${type};`;
  if (!field.note) return [line];
  if (field.note.length <= TRAILING_NOTE_MAX && !field.note.includes("\n")) {
    return [`${line} // ${field.note}`];
  }
  return [`${indent}/** ${field.note.trim()} */`, line];
};

/** Emit a TS interface from a schema dict. Per-control interfaces extend
 *  ConfigCommon so a CONFIG literal carrying shared fields type-checks; shared
 *  and runtime-only interfaces are standalone. */
const emitInterface = (name, schema, { extendsShared = false, indent = "" } = {}) => {
  const head = extendsShared ? `${name} extends ConfigCommon` : name;
  // An empty interface (`interface X {}`) is a lint error — it admits any
  // non-nullish value. A schema with no fields is emitted as a never-keyed
  // type alias instead, which carries the same "no CONFIG fields" meaning.
  if (Object.keys(schema).length === 0) {
    return [`${indent}type ${name} = Record<string, never>;`];
  }
  const lines = [`${indent}interface ${head} {`];
  for (const [fieldName, field] of Object.entries(schema)) {
    lines.push(...formatField(fieldName, field, `${indent}  `));
  }
  lines.push(`${indent}}`);
  return lines;
};

// ── Core (exported for unit tests) ─────────────────────────────────────────

/** Collect generated named types from the schema. Each entry is a
 *  FieldSpec with a `name` — either shape-driven (complex types) or
 *  union-driven (literal unions like NumberStyle). Returns a Map of
 *  name → rendered TS type. */
const collectNamedTypes = (schema, shapePrimitives) => {
  const named = new Map();
  const visit = fields => {
    for (const field of Object.values(fields)) {
      if (!field.name) continue;
      const rendered = field.shape
        ? renderShape(field.shape, field.name, shapePrimitives)
        : field.ts === "union" && field.values
          ? field.values.map(v => `"${v}"`).join(" | ")
          : null;
      if (rendered === null) {
        throw new Error(`alias ${field.name} is named but has no shape or union`);
      }
      const existing = named.get(field.name);
      if (existing !== undefined && existing !== rendered) {
        throw new Error(
          `alias ${field.name} is declared with two different shapes: ${existing} and ${rendered}`,
        );
      }
      named.set(field.name, rendered);
    }
  };
  visit(schema.common);
  for (const controlSchema of Object.values(schema.controls)) {
    visit(controlSchema);
  }
  return named;
};

/** Collect the IMPORTS names a schema actually references, so the generated
 *  file imports only what it uses (a static IMPORTS list would otherwise emit
 *  a type that no field references — e.g. NormalizerSpec once its only
 *  consumer became a core/geocode interface rather than a generated shape).
 *  The IMPORTS constant stays the full vocabulary for the Python ↔ TS mirror
 *  check; this filters only the emitted import lines. */
const collectUsedImports = schema => {
  const used = new Set();
  const importNames = new Set(IMPORTS.map(item => item.name));
  const visitShape = node => {
    if (typeof node === "string") {
      if (importNames.has(node)) used.add(node);
    } else if (Array.isArray(node)) {
      for (const item of node) visitShape(item);
    } else if (node && typeof node === "object") {
      for (const value of Object.values(node)) visitShape(value);
    }
  };
  const visitField = field => {
    if (typeof field.ts === "string") {
      for (const name of importNames) {
        // A tag is either the bare name or a union containing it
        // (e.g. `string | CustomProvider`).
        if (field.ts === name || field.ts.includes(name)) used.add(name);
      }
    }
    if (field.shape) visitShape(field.shape);
  };
  const visitFields = fields => {
    for (const field of Object.values(fields)) visitField(field);
  };
  visitFields(schema.common);
  for (const controlSchema of Object.values(schema.controls)) {
    visitFields(controlSchema);
  }
  return used;
};

/** Extract the tag vocabulary a schema dump carries, validating its shape.
 *
 *  The dump's `tags` section is the Python single source (see
 *  `tag_vocabulary` in foliplus/_config_schema/tag.py). Only
 *  `tags.shapePrimitives` is consumed here: it is the shape-leaf → TS-render
 *  table. A dump missing the section, or carrying a malformed one, fails
 *  loudly here rather than emitting a type the generator guessed at — this is
 *  the drift guard between the Python source and the mjs consumption.
 */
const readVocab = schema => {
  const tags = schema?.tags;
  const shapePrimitives = tags?.shapePrimitives;
  if (
    !tags ||
    !shapePrimitives ||
    typeof shapePrimitives !== "object" ||
    Array.isArray(shapePrimitives)
  ) {
    throw new Error(
      "schema dump is missing a valid `tags.shapePrimitives` table (the tag vocabulary " +
        "exported by foliplus._config_schema.tag_vocabulary). Regenerate the dump: " +
        "python -m foliplus._config_schema --out foliplus/.build/js/config-schema.json",
    );
  }
  for (const [leaf, ts] of Object.entries(shapePrimitives)) {
    if (typeof ts !== "string") {
      throw new Error(
        `tags.shapePrimitives[${leaf}] is ${typeof ts}, expected a TS render string`,
      );
    }
  }
  return { shapePrimitives };
};

/** Generate the config-schema.ts text for one parsed schema JSON object.
 *  Formatted through Prettier with the repo config so the output byte-matches
 *  what format:check enforces on the committed file. `vocab` is the tag
 *  vocabulary extracted by readVocab (or, in tests, a matching fixture). */
const buildConfigSchema = async (schema, fingerprint, vocab) => {
  const namedTypes = collectNamedTypes(schema, vocab.shapePrimitives);
  const usedImports = collectUsedImports(schema);

  const lines = [
    "// config-schema — generated CONFIG schema types from the Python config-schema package",
    "// AUTO-GENERATED by script/build/emit-config-schema.mjs from the foliplus._config_schema package.",
    "// Do not edit by hand — regenerate with:",
    "//   python -m foliplus._config_schema --out foliplus/.build/js/config-schema.json",
    "//   node script/build/emit-config-schema.mjs --json foliplus/.build/js/config-schema.json",
    "",
    "// Per-control CONFIG interfaces plus a flat ComponentConfig for backward",
    "// compatibility with the existing global.d.ts shape. All fields are",
    "// optional in ComponentConfig (any control may omit any field); per-",
    "// control interfaces are stricter and use the schema's optional flag.",
    "",
  ];

  // Imports
  for (const imp of IMPORTS) {
    if (!usedImports.has(imp.name)) continue;
    lines.push(`import type { ${imp.name} } from "${imp.from}";`);
  }
  lines.push("");

  // Schema fingerprint: sha256 of the canonical dump ([:12]), byte-identical
  // to Python compute_schema_fingerprint(). esbuild-config.mjs reads this constant to
  // inline __FOLIPLUS_SCHEMA__ (no Python spawn) and --verify checks the
  // committed value against the dump hash. Declared without `export` and
  // re-exported in the single value export block at the bottom (the repo lint
  // rule forbids inline `export const`).
  lines.push(`const SCHEMA_FINGERPRINT = "${fingerprint}";`);
  lines.push("");

  // Named type aliases — generated from FieldSpec.name + shape/values.
  // Declared without `export` and re-exported in the single export block at
  // the bottom: the eslint rule no-restricted-syntax forbids inline
  // `export type X = ...` declarations.
  for (const [name, type] of namedTypes) {
    lines.push(`type ${name} = ${type};`);
  }
  if (namedTypes.size > 0) lines.push("");

  // Shared interface
  lines.push(...emitInterface("ConfigCommon", schema.common), "");

  // Per-control interfaces
  for (const [controlName, controlSchema] of Object.entries(schema.controls)) {
    const interfaceName = `Config${controlName.replace("Control", "")}`;
    lines.push(
      ...emitInterface(interfaceName, controlSchema, { extendsShared: true }),
      "",
    );
  }

  // Flat ComponentConfig — all fields optional except `name`, plus escape hatch.
  // This matches the existing global.d.ts shape so existing code continues to
  // compile. Per-control interfaces above are stricter and available for new
  // code that wants to type-check against a specific control's schema.
  lines.push(
    "/** Flat CONFIG type for all controls. All fields optional except `name`. */",
    "interface ComponentConfig {",
  );

  // Collect all fields from shared + all controls, deduplicated. Order: shared
  // first, then controls alphabetically. When the same field name appears in
  // more than one control, the flat type keeps one entry. Two same-named
  // literal unions (e.g. `export_format` on both MeasureControl and
  // ExportControl) are merged into their union so the flat type admits every
  // control's literals instead of silently narrowing to the first one.
  const seen = new Map();
  const mergedFields = [];

  // `seen` is empty on first entry, and a schema object cannot repeat a key,
  // so the guard below can never be false here.
  for (const [name, field] of Object.entries(schema.common)) {
    seen.set(name, mergedFields.length);
    mergedFields.push([name, field]);
  }

  for (const controlName of Object.keys(schema.controls)) {
    for (const [name, field] of Object.entries(schema.controls[controlName])) {
      const index = seen.get(name);
      if (index === undefined) {
        seen.set(name, mergedFields.length);
        mergedFields.push([name, field]);
        continue;
      }
      // Merge two same-named literal unions into one; any other duplicate
      // keeps the first control's field (the prior first-wins behavior).
      const existing = mergedFields[index][1];
      if (
        existing.ts === "union" &&
        field.ts === "union" &&
        Array.isArray(existing.values) &&
        Array.isArray(field.values)
      ) {
        existing.values = [...new Set([...existing.values, ...field.values])];
      }
    }
  }

  for (const [name, field] of mergedFields) {
    // Override optionality: in the flat merged type, all fields except `name`
    // are optional (matching the existing global.d.ts contract).
    const effectiveOptional = name !== "name";
    const mergedField = { ...field, optional: effectiveOptional };
    lines.push(...formatField(name, mergedField, "  "));
  }

  lines.push("  /** Escape hatch for truly dynamic keys not in the schema. */");
  lines.push("  [key: string]: unknown;");
  lines.push("}");
  lines.push("");

  // Single export at the bottom (codebase lint rule: no inline exports).
  // Generated named aliases come first — they are declared above but only
  // exported here, along with the interfaces.
  const allTypes = [
    ...namedTypes.keys(),
    "ConfigCommon",
    ...Object.keys(schema.controls).map(n => `Config${n.replace("Control", "")}`),
    "ComponentConfig",
  ];
  lines.push(`export type { ${allTypes.join(", ")} };`);
  lines.push("");
  // The value export stays separate from the type block (consistent-type-exports
  // rejects a mixed `export { SCHEMA_FINGERPRINT, type X }`).
  lines.push("export { SCHEMA_FINGERPRINT };");
  lines.push("");

  return format(lines.join("\n"), { ...PrettierOptions, parser: "typescript" });
};

// ── CLI entry ──────────────────────────────────────────────────────────────

/** Schema fingerprint, byte-identical to Python `compute_schema_fingerprint()`.
 *
 * The Python layer hashes `serialize_schema_json()` (sha256(...)[:12]) and
 * writes the result as `window.foliplus.contractFingerprint` in the page
 * header. This is the same hash over the same bytes (the `--json` file *is*
 * the dump text), so the JS build can compare a committed stamp against the
 * page value without ever spawning Python. Kept here rather than in
 * esbuild-config so `--verify` can also check the committed stamp for
 * staleness. */
const schemaFingerprint = jsonText =>
  // Normalize line endings: git autocrlf re-emits CRLF on Windows checkouts
  // while Python's serialize_schema_json() is LF (in-memory), so a raw byte
  // hash of the on-disk dump diverges from compute_schema_fingerprint() on
  // Windows. Same rule as the config-schema.ts comparison below.
  createHash("sha256")
    .update(jsonText.replace(/\r\n/g, "\n"), "utf-8")
    .digest("hex")
    .slice(0, 12);

/** A dump the generator can render: an object carrying `common` and `controls`.
 *  buildConfigSchema reads both unconditionally, so `--json {}` and
 *  `--json null` used to escape as a TypeError; the shape is named here
 *  instead, symmetric with the component-registry roster check. */
const isSchemaDump = value =>
  isPlainObject(value) && isPlainObject(value.common) && isPlainObject(value.controls);

/** Read the schema JSON, render the TS, then write or verify `out`.
 *  `opts` is injectable so tests can drive every branch against temp paths. */
const main = async opts => {
  // The dump comes from --json or from stdin (the documented default). Both go
  // through the same contract sentences, so a missing file, a malformed dump
  // and a malformed pipe all report one line instead of a stack. The text is
  // kept because the fingerprint is a hash of exactly these bytes.
  let input;
  let label;
  let hint;
  if (opts.json) {
    label = resolve(opts.json);
    input = readJson(label);
    hint = `Dump the schema first with: python -m foliplus._config_schema --out ${label}`;
  } else {
    input = readStdinJson();
    label = "stdin";
    hint = "Pipe a dump from: python -m foliplus._config_schema --out <dump>.json";
  }
  if (input.error) {
    console.error(`${input.error}. ${hint}`);
    return 1;
  }
  if (!isSchemaDump(input.value)) {
    console.error(
      `${label}: not a foliplus schema dump (expected an object with \`common\` and \`controls\`). ${hint}`,
    );
    return 1;
  }

  const fp = schemaFingerprint(input.text);
  const vocab = readVocab(input.value);
  const text = await buildConfigSchema(input.value, fp, vocab);

  // `--verify` is what the JS build calls: the generated content must equal the
  // committed file, or the build fails loudly instead of silently rewriting a
  // committed source artifact. Writing mode stays for manual regeneration.
  // CRLF is normalized before the comparison: git's autocrlf re-emits CRLF on
  // Windows checkouts while prettier emits LF, so a raw byte compare failed
  // locally and passed in CI.
  if (opts.verify) {
    const committed = readTextOr(opts.out);
    if (committed === null) {
      console.error(`cannot read ${opts.out} for --verify. Regenerate it with:`);
      console.error(
        "  python -m foliplus._config_schema --out foliplus/.build/js/config-schema.json",
      );
      console.error(
        "  node script/build/emit-config-schema.mjs --json foliplus/.build/js/config-schema.json",
      );
      return 1;
    }
    const existing = committed.replace(/\r\n/g, "\n");
    // The embedded fingerprint must match the dump hash. A hand-edited or
    // stale value (even in an otherwise unchanged file) would make the runtime
    // schema check compare the wrong build, so it fails with its own targeted
    // message — checked before the byte compare, which would otherwise report a
    // generic "out of date" for the same drift. The value lives in the
    // generated config-schema.ts itself (no separate stamp file), read back
    // with the same extractor esbuild-config.mjs uses.
    const existingFp = extractSchemaFingerprint(existing);
    if (existingFp !== fp) {
      console.error(
        `foliplus/js/config-schema.ts carries a stale SCHEMA_FINGERPRINT: committed ${existingFp ?? "(missing)"}, dump hashes to ${fp}. Regenerate with:`,
      );
      console.error(
        "  python -m foliplus._config_schema --out foliplus/.build/js/config-schema.json",
      );
      console.error(
        "  node script/build/emit-config-schema.mjs --json foliplus/.build/js/config-schema.json",
      );
      return 1;
    }
    // With the fingerprint verified, the remaining generated content must equal
    // the committed file too, or the build fails loudly instead of silently
    // rewriting a committed source artifact. Writing mode stays for manual
    // regeneration. CRLF is normalized before the comparison: git's autocrlf
    // re-emits CRLF on Windows checkouts while prettier emits LF, so a raw byte
    // compare failed locally and passed in CI.
    if (existing !== text) {
      console.error(
        `foliplus/js/config-schema.ts is out of date with the foliplus._config_schema dump. Regenerate with:`,
      );
      console.error(
        "  python -m foliplus._config_schema --out foliplus/.build/js/config-schema.json",
      );
      console.error(
        "  node script/build/emit-config-schema.mjs --json foliplus/.build/js/config-schema.json",
      );
      return 1;
    }
  } else {
    writeFileSync(opts.out, text, "utf-8");
  }
  return 0;
};

export {
  PrettierOptions,
  buildConfigSchema,
  collectNamedTypes,
  main,
  readVocab,
  renderShape,
  runMain,
  RENDER_MAP,
  IMPORTS,
};

runCli(runMain, import.meta.url);
