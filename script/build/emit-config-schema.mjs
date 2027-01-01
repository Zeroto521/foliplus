#!/usr/bin/env node
// script/build/emit-config-schema — config-schema.ts generated from the Python dump, so CONFIG drift becomes a typecheck error
/**
 * Generate `foliplus/js/config-schema.ts` from the schema dump JSON.
 *
 * Reads the output of `python -m foliplus._config_schema --out <dump>.json` (or a
 * file with the same JSON) and writes a TypeScript module that declares:
 *
 *   - `ConfigCommon` — the base fields every control emits (name, position,
 *     locale_tables, locale_code).
 *   - Per-control interfaces (`ConfigFullscreen`, `ConfigScale`, …)
 *     with that control's declared fields as required (per the schema's
 *     `optional` flag).
 *   - `ComponentConfig` — the flat merged interface over every control's
 *     fields (`global.d.ts` imports it from here). All fields are optional
 *     except `name`, plus a `[key: string]: unknown` escape hatch.
 *
 * The generated file is the single TS-side declaration surface for the CONFIG
 * contract. `global.d.ts` imports `ComponentConfig` from here instead of
 * defining it inline, so drift between Python and TS is a typecheck error
 * rather than a silent `unknown`. It also embeds `SCHEMA_FINGERPRINT` (the
 * 12-hex sha256 of the dump) so esbuild-config.mjs can inline it as
 * `__FOLIPLUS_SCHEMA__` without a separate stamp file or a Python spawn.
 *
 * Generation runs in two stages:
 *
 *   1. `buildSchemaIr` turns the dump into a pure-data IR object describing
 *      the module: header lines, fingerprint, the used imports, the
 *      declarations (type aliases, ConfigCommon, one interface per control),
 *      the flat ComponentConfig and the export lists.
 *   2. `renderSchemaIr` renders that IR to TS text through a set of small
 *      pure renderers — one owner for indentation, one for a field/member,
 *      one for a JSDoc block, one for an import line, one for an export
 *      block. Member types dispatch through the MEMBER_TYPE_RENDERERS table.
 *
 * `buildConfigSchema` composes the two stages and hands the text to Prettier.
 * The IR never mutates its input dump and the renderers never read anything
 * but their arguments, so the same dump always renders the same bytes.
 *
 * Usage: node script/build/emit-config-schema.mjs [--json <path>] [--out <path>] [--verify]
 *
 * Reads <path> (default: stdin), writes <path> (default:
 * foliplus/js/config-schema.ts). The `config-schema-verify` Makefile target runs
 * it with --verify (which never writes) after the Python dump; the JS build
 * entry does not run it. Also runnable standalone for local iteration.
 */
import { parseArgs, runCli, usageText } from "../arg-parser.mjs";
import { repoRoot } from "./build-path.mjs";
import { PRETTIER_OPTIONS } from "./prettier-config.mjs";
import {
  isPlainObject,
  readJson,
  readStdinJson,
  readTextOrNull,
} from "./read-input.mjs";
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
    console.log(usageText(SPEC));
    return 0;
  }
  if (raw.errors.length) {
    console.error(raw.errors.join("\n"));
    console.error(usageText(SPEC));
    return 1;
  }
  return main(raw);
};

// ── Tag vocabulary (input) ────────────────────────────────────────────────
// The tag vocabulary is not hand-written here: it is the single source owned by
// `foliplus/_config_schema/tag.py` and exported in the schema dump's `tags`
// section. `readVocab` below extracts and validates it, and every render
// function receives the tables it needs as a parameter:
//
//   - `tags.shapePrimitives` — the shape-leaf → TS-render table;
//   - `tags.renders` — every ShapeTag member's value → its TS render;
//   - `tags.foreignTags` — non-enum names (imported names and the inline
//     `string | CustomProvider` union) that render as themselves;
//   - `tags.imports` — name → module specifier for the import lines.
//
// A new tag, a changed render or a changed import is therefore a Python-side
// edit that reaches the generator through the dump instead of drifting from a
// JS mirror. An unknown FieldSpec.ts tag still fails loudly in renderTagType.
//
// Tags are TS type names: a tag that is a name renders as that name, so
// `NumberStyle` → `NumberStyle` rather than `number_style` → `NumberStyle`.
// The three primitives that are not names (`bool` → `boolean`, `any` →
// `unknown`, `null` → `null`) stay spelled as their Python-side form.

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

/** A `tags.<label>` table of string values, or a loud error naming the table.
 *  `expected` describes the value type in the per-entry message. */
const requireStringTable = (value, label, expected) => {
  if (!isPlainObject(value)) {
    throw new Error(
      `schema dump is missing a valid \`tags.${label}\` table (the tag vocabulary ` +
        "exported by foliplus._config_schema.tag_vocabulary). Regenerate the dump: " +
        "python -m foliplus._config_schema --out foliplus/.build/js/config-schema.json",
    );
  }
  for (const [key, rendered] of Object.entries(value)) {
    if (typeof rendered !== "string") {
      throw new Error(
        `tags.${label}[${key}] is ${typeof rendered}, expected ${expected}`,
      );
    }
  }
  return value;
};

/** Extract the tag vocabulary a schema dump carries, validating its shape.
 *
 *  The dump's `tags` section is the Python single source (see
 *  `tag_vocabulary` in foliplus/_config_schema/tag.py): `shapePrimitives` is
 *  the shape-leaf → TS-render table, `renders` is every ShapeTag member's
 *  render, `foreignTags` are the non-enum names that render as themselves, and
 *  `imports` maps each imported type name to its module specifier. A dump
 *  missing the section, or carrying a malformed one, fails loudly here rather
 *  than emitting a type the generator guessed at — this is the drift guard
 *  between the Python source and the mjs consumption. Returns the tables the
 *  renderer needs: `shapePrimitives`, `renders` (foreign tags folded in as
 *  themselves) and `imports` as a `{ name, from }` list.
 *
 *  The tables are also checked against each other: every shape leaf must be a
 *  renderable tag with the same TS render, so the shape renderer and the field
 *  renderer can never disagree about one tag. The Python vocabulary derives
 *  both tables from the same ShapeTag members, so a legal dump always passes;
 *  a hand-edited or half-merged dump that names a leaf in one table only fails
 *  here instead of emitting a type nothing can resolve.
 */
const readVocab = schema => {
  const tags = schema?.tags;
  const shapePrimitives = requireStringTable(
    tags?.shapePrimitives,
    "shapePrimitives",
    "a TS render string",
  );
  const renders = requireStringTable(tags?.renders, "renders", "a TS render string");
  const importsTable = requireStringTable(
    tags?.imports,
    "imports",
    "a module specifier string",
  );
  const foreignTags = tags?.foreignTags;
  if (!Array.isArray(foreignTags) || foreignTags.some(t => typeof t !== "string")) {
    throw new Error(
      "schema dump is missing a valid `tags.foreignTags` list (the tag vocabulary " +
        "exported by foliplus._config_schema.tag_vocabulary). Regenerate the dump: " +
        "python -m foliplus._config_schema --out foliplus/.build/js/config-schema.json",
    );
  }
  // Foreign tags render as themselves (imported names and the inline
  // `string | CustomProvider` union); fold them into the render table so
  // renderMemberType needs a single lookup.
  const renderMap = { ...renders };
  for (const name of foreignTags) renderMap[name] = name;
  for (const [leaf, rendered] of Object.entries(shapePrimitives)) {
    if (!Object.prototype.hasOwnProperty.call(renderMap, leaf)) {
      throw new Error(
        `tags.shapePrimitives[${leaf}] has no matching entry in tags.renders or tags.foreignTags`,
      );
    }
    if (renderMap[leaf] !== rendered) {
      throw new Error(
        `tags.shapePrimitives[${leaf}] renders to ${JSON.stringify(rendered)} but the tag ` +
          `render table maps ${leaf} to ${JSON.stringify(renderMap[leaf])}`,
      );
    }
  }
  const imports = Object.entries(importsTable).map(([name, from]) => ({ name, from }));
  return { shapePrimitives, renders: renderMap, imports };
};

// ── Shape renderer (pure) ────────────────────────────────────────────────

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
        return x
          .map(v => (v === "null" ? shapePrimitives.null : JSON.stringify(v)))
          .join(" | ");
      }
      return x.map(v => JSON.stringify(v)).join(" | ");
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

// ── Step 1: IR construction (pure data) ───────────────────────────────────
// The IR is plain data describing the module to emit. It holds no layout and
// no TypeScript syntax: only header lines, the fingerprint, the used imports,
// the declarations (aliases + interfaces), the flat ComponentConfig and the
// export lists. `renderSchemaIr` below is the single place that turns IR nodes
// into TS text, so indentation, comments and field layout each have one owner.
//
//   ir = {
//     header: string[],
//     fingerprint: string,
//     imports: [{ name, from }],
//     declarations: Declaration[],
//     componentConfig: InterfaceNode,
//     exportList: { types: string[], values: string[] },
//   }
//
//   Declaration =
//     { name, kind: "type", type: string, doc?, exported }      // `type X = T;`
//   | { name, kind: "interface", members: Member[], doc?, extends?, exported }
//
// An interface node with zero members renders as a never-keyed type alias
// (`type X = Record<string, never>;`), never as an empty `interface X {}`.
//
//   Member = {
//     name,                      // property name, or `[key: string]`
//     tag?,                      // FieldSpec.ts tag (when not an alias/literal)
//     type?,                     // explicit TS type (index signatures only)
//     alias?,                    // generated alias name (FieldSpec.name)
//     values?,                   // literal union values (tag === "union")
//     optional, nullable,
//     note?,                     // trailing comment or JSDoc block
//     doc?,                      // explicit JSDoc block above the member
//   }

/** The fixed comment banner above the generated module. Kept as data so the
 *  renderer owns the blank-line layout around it. */
const HEADER_LINES = [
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
];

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
          ? field.values.map(v => JSON.stringify(v)).join(" | ")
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

/** Collect the import names a schema actually references, so the generated
 *  file imports only what it uses (a static import table would otherwise emit
 *  a type that no field references — e.g. NormalizerSpec once its only
 *  consumer became a core/geocode interface rather than a generated shape).
 *  The import table is `vocab.imports` (the dump's `tags.imports`, the full
 *  vocabulary owned by tag.py); this filters only the emitted import lines. */
const collectUsedImports = (schema, vocab) => {
  const used = new Set();
  const importNames = new Set(vocab.imports.map(item => item.name));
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

/** One schema field → one IR member. The descriptor stays raw (tag, alias,
 *  values, shape) so the renderer can dispatch on it; only the presentation
 *  flags are normalized here. */
const fieldToMember = (name, field) => ({
  name,
  tag: field.ts,
  alias: field.name,
  values: field.values,
  optional: Boolean(field.optional),
  nullable: Boolean(field.nullable),
  note: field.note,
});

/** A schema dict → one interface declaration node. An empty schema keeps
 *  `kind: "interface"` with zero members; the renderer emits it as a
 *  `Record<string, never>` type alias instead of an empty interface (an empty
 *  `interface X {}` is a lint error — it admits any non-nullish value — while
 *  the never-keyed alias carries the same "no CONFIG fields" meaning). */
const interfaceDeclaration = (name, fields, { extends: extendsName } = {}) => {
  const declaration = {
    name,
    kind: "interface",
    members: fieldsToMembers(fields),
    exported: true,
  };
  if (extendsName) declaration.extends = extendsName;
  return declaration;
};

const fieldsToMembers = fields =>
  Object.entries(fields).map(([name, field]) => fieldToMember(name, field));

/** Flat ComponentConfig members: shared fields first, then every control's
 *  fields in dump order, deduplicated by name. A name collision keeps the
 *  first declaration, except that two literal unions are merged into one
 *  union so the flat type admits every control's literals instead of
 *  silently narrowing to the first one. In the flat type all fields except
 *  `name` are optional. Input field objects are copied, never mutated. */
const flatConfigMembers = schema => {
  const seen = new Map();
  const merged = [];
  for (const [name, field] of Object.entries(schema.common)) {
    seen.set(name, merged.length);
    merged.push([name, { ...field }]);
  }
  for (const controlSchema of Object.values(schema.controls)) {
    for (const [name, field] of Object.entries(controlSchema)) {
      const index = seen.get(name);
      if (index === undefined) {
        seen.set(name, merged.length);
        merged.push([name, { ...field }]);
        continue;
      }
      const existing = merged[index][1];
      if (
        existing.ts === "union" &&
        field.ts === "union" &&
        Array.isArray(existing.values) &&
        Array.isArray(field.values)
      ) {
        merged[index] = [
          name,
          { ...existing, values: [...new Set([...existing.values, ...field.values])] },
        ];
      }
    }
  }
  return merged.map(([name, field]) => ({
    ...fieldToMember(name, field),
    optional: name !== "name",
  }));
};

/** Build the pure-data IR for one parsed schema dump. */
const buildSchemaIr = (schema, fingerprint, vocab) => {
  const namedTypes = collectNamedTypes(schema, vocab.shapePrimitives);
  const usedImports = collectUsedImports(schema, vocab);
  const declarations = [
    ...[...namedTypes].map(([name, type]) => ({
      name,
      kind: "type",
      type,
      exported: true,
    })),
    interfaceDeclaration("ConfigCommon", schema.common),
    ...Object.entries(schema.controls).map(([controlName, controlSchema]) =>
      interfaceDeclaration(
        `Config${controlName.replace("Control", "")}`,
        controlSchema,
        { extends: "ConfigCommon" },
      ),
    ),
  ];
  const componentConfig = {
    name: "ComponentConfig",
    kind: "interface",
    doc: "Flat CONFIG type for all controls. All fields optional except `name`.",
    members: [
      ...flatConfigMembers(schema),
      {
        name: "[key: string]",
        type: "unknown",
        optional: false,
        doc: "Escape hatch for truly dynamic keys not in the schema.",
      },
    ],
    exported: true,
  };
  return {
    header: HEADER_LINES,
    fingerprint,
    imports: vocab.imports
      .filter(imp => usedImports.has(imp.name))
      .map(imp => ({ name: imp.name, from: imp.from })),
    declarations,
    componentConfig,
    exportList: {
      types: [
        ...declarations.filter(decl => decl.exported).map(decl => decl.name),
        componentConfig.name,
      ],
      values: ["SCHEMA_FINGERPRINT"],
    },
  };
};

// ── Step 2: pure renderer (table-driven) ──────────────────────────────────
// Every function below is a pure function of its arguments: no module state,
// no I/O, no mutation. Indentation is passed in, never guessed; a field's type
// is dispatched through MEMBER_TYPE_RENDERERS, so adding a field kind means
// adding one table row rather than another branch in every renderer.

/** Above this length a note becomes a JSDoc block above the field instead of
 *  a trailing comment — a 90-char trailing comment wraps badly, and dropping
 *  the note was silent data loss. */
const TRAILING_NOTE_MAX = 60;

/** Render a note/doc block as one JSDoc line. A block comment cannot carry
 *  a closing block-comment terminator (it would close early); when the text
 *  contains one, the block falls back to `//` line comments (one per line),
 *  which no text can break and which leave no visible escape character. The
 *  real dump has no such terminator in a note, so this fallback never fires
 *  on the generated file today. */
const renderDocLines = (text, indent = "") => {
  if (text.includes("*/")) {
    return text
      .trim()
      .split("\n")
      .map(line => `${indent}// ${line}`);
  }
  return [`${indent}/** ${text.trim()} */`];
};

/** JSON-escaped literal union: a quote or backslash cannot break the emitted
 *  TS string literal. */
const renderLiteralUnion = values => values.map(v => JSON.stringify(v)).join(" | ");

/** Look a FieldSpec.ts tag up in the dump's render table; an unknown tag
 *  fails loudly instead of emitting an undeclared type name. */
const renderTagType = (tag, renders) => {
  if (!Object.prototype.hasOwnProperty.call(renders, tag)) {
    throw new Error(`Unknown FieldSpec.ts tag: ${JSON.stringify(tag)}`);
  }
  return renders[tag];
};

/** Member type renderers keyed by the member's type-descriptor kind: an
 *  explicit literal type (index signatures), a generated alias name, a
 *  literal-union `values` list, or a `tag` looked up in the render table. */
const MEMBER_TYPE_RENDERERS = {
  literal: member => member.type,
  alias: member => member.alias,
  union: member => {
    if (!member.values?.length) {
      throw new Error(`Field with ts='union' must have non-empty values`);
    }
    return renderLiteralUnion(member.values);
  },
  tag: (member, vocab) => renderTagType(member.tag, vocab.renders),
};

const memberTypeKindOf = member => {
  if (member.type !== undefined) return "literal";
  if (member.alias) return "alias";
  if (member.tag === "union") return "union";
  return "tag";
};

/** Render one member's TS type, including the nullable suffix. */
const renderMemberType = (member, vocab) => {
  const base = MEMBER_TYPE_RENDERERS[memberTypeKindOf(member)](member, vocab);
  return member.nullable ? `${base} | null` : base;
};

/** Render one interface member as one or two TS lines: an optional explicit
 *  JSDoc block, the property line, and a short single-line note as a trailing
 *  comment (a long or multi-line note becomes a JSDoc block above the line). */
const renderMember = (member, vocab, indent = "  ") => {
  const lines = [];
  if (member.doc) lines.push(...renderDocLines(member.doc, indent));
  const opt = member.optional ? "?" : "";
  const line = `${indent}${member.name}${opt}: ${renderMemberType(member, vocab)};`;
  if (!member.note) {
    lines.push(line);
    return lines;
  }
  if (member.note.length <= TRAILING_NOTE_MAX && !member.note.includes("\n")) {
    lines.push(`${line} // ${member.note}`);
    return lines;
  }
  lines.push(...renderDocLines(member.note, indent), line);
  return lines;
};

/** Render one interface declaration (doc block, header, members, closing
 *  brace) as TS lines. A zero-member interface renders as a never-keyed type
 *  alias instead of an empty `interface X {}` (a lint error that admits any
 *  non-nullish value). `indent` is prepended to every line so the same
 *  renderer serves a top-level declaration and a nested one. */
const renderInterface = (decl, vocab, indent = "") => {
  const lines = [];
  if (decl.doc) lines.push(...renderDocLines(decl.doc, indent));
  if (decl.members.length === 0) {
    lines.push(`${indent}type ${decl.name} = Record<string, never>;`);
    return lines;
  }
  const head = decl.extends ? `${decl.name} extends ${decl.extends}` : decl.name;
  lines.push(`${indent}interface ${head} {`);
  for (const member of decl.members) {
    lines.push(...renderMember(member, vocab, `${indent}  `));
  }
  lines.push(`${indent}}`);
  return lines;
};

/** Render one declaration node: a type alias or an interface. */
const renderDeclaration = (decl, vocab) => {
  if (decl.kind === "type") {
    const lines = [];
    if (decl.doc) lines.push(...renderDocLines(decl.doc));
    lines.push(`type ${decl.name} = ${decl.type};`);
    return lines;
  }
  return renderInterface(decl, vocab);
};

/** Render the import lines: one `import type` per used name, in dump order. */
const renderImports = imports =>
  imports.map(imp => `import type { ${imp.name} } from "${imp.from}";`);

/** Render the fingerprint constant declaration line. */
const renderFingerprint = fingerprint => [
  `const SCHEMA_FINGERPRINT = "${fingerprint}";`,
];

/** Render the two export blocks at the bottom of the module: one `export
 *  type { … }` for the generated names and one `export { … }` for the value
 *  constant (the repo lint rule forbids inline exports and a mixed block). */
const renderExportList = ({ types, values }) => [
  `export type { ${types.join(", ")} };`,
  "",
  `export { ${values.join(", ")} };`,
];

/** Render the whole module IR to unformatted TS text. Blank-line layout
 *  between blocks is owned here, matching the committed file's layout before
 *  Prettier formats it: the named type aliases form one contiguous block
 *  followed by one blank line, and every interface declaration is followed by
 *  one blank line. */
const renderSchemaIr = (ir, vocab) => {
  const lines = [...ir.header, ""];
  lines.push(...renderImports(ir.imports));
  lines.push("");
  lines.push(...renderFingerprint(ir.fingerprint));
  lines.push("");
  let previousKind = null;
  for (const decl of ir.declarations) {
    if (previousKind === "type" && decl.kind !== "type") lines.push("");
    lines.push(...renderDeclaration(decl, vocab));
    if (decl.kind === "interface") lines.push("");
    previousKind = decl.kind;
  }
  if (previousKind === "type") lines.push("");
  lines.push(...renderInterface(ir.componentConfig, vocab), "");
  lines.push(...renderExportList(ir.exportList), "");
  return lines.join("\n");
};

/** Generate the config-schema.ts text for one parsed schema JSON object.
 *  Formatted through Prettier with the repo config so the output byte-matches
 *  what format:check enforces on the committed file. `vocab` is the tag
 *  vocabulary extracted by readVocab (or, in tests, a matching fixture). */
const buildConfigSchema = async (schema, fingerprint, vocab) => {
  const ir = buildSchemaIr(schema, fingerprint, vocab);
  return format(renderSchemaIr(ir, vocab), {
    ...PRETTIER_OPTIONS,
    parser: "typescript",
  });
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
 *  buildSchemaIr reads both unconditionally, so `--json {}` and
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
    const committed = readTextOrNull(opts.out);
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
  PRETTIER_OPTIONS,
  buildConfigSchema,
  buildSchemaIr,
  collectNamedTypes,
  main,
  readVocab,
  renderDeclaration,
  renderExportList,
  renderImports,
  renderInterface,
  renderMember,
  renderSchemaIr,
  renderShape,
  runMain,
};

runCli(runMain, import.meta.url);
