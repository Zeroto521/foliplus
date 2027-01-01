import { createHash } from "crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { dirname, join, resolve } from "path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  IMPORTS,
  buildConfigSchema,
  collectNamedTypes,
  main,
  renderShape,
  runMain,
} from "#script/build/emit-config-schema.mjs";

const SHORT_NOTE = "short";
const LONG_NOTE =
  "This field is set by JavaScript at runtime and never emitted by Python.";

// buildConfigSchema hands its output to prettier with the repo config, so a single
// call can take several seconds. Under the full suite's parallel load the first
// one in a file exceeded the default 5 s budget and failed at the `it(` line,
// which said nothing about the schema — the same situation
// bundle-size-check.test.ts handles with SLOW. Assertions are unchanged.
const SLOW = 30000;

// Alias declarations are long enough that prettier wraps them; collapse the
// output to one line so an assertion checks content, not layout.
const oneLine = (text: string) => text.replace(/\s+/g, " ");

// The fingerprint buildConfigSchema embeds when called directly (the real
// value comes from main(), which hashes the dump). A fixed 12-hex value keeps
// the type-rendering assertions independent of the schema's hash.
const TEST_FP = "aaaaaaaaaaaa";

// The shape-leaf render table the generator consumes, matching the Python
// single source (foliplus/_config_schema/tag.py's SHAPE_PRIMITIVES). Drives the
// direct helper calls below; buildConfigSchema receives it as `vocab`.
const SHAPE_PRIMITIVES = {
  string: "string",
  number: "number",
  bool: "boolean",
  null: "null",
  array_string: "string[]",
  array_number: "number[]",
  object_unknown: "Record<string, unknown>",
  NormalizerSpec: "NormalizerSpec",
};

const VOCAB = { shapePrimitives: SHAPE_PRIMITIVES };

// A minimal but representative schema dump (shape matches the foliplus._config_schema dump).
const schema = {
  version: 1,
  // The tag vocabulary the real dump carries (see foliplus/_config_schema/tag.py's
  // tag_vocabulary). main() reads it through readVocab; buildConfigSchema receives
  // the same table as a separate `vocab` argument in the direct-call tests.
  tags: { shapePrimitives: SHAPE_PRIMITIVES },
  common: {
    name: {
      ts: "string",
      optional: false,
      nullable: false,
      runtime_only: false,
      dynamic: false,
    },
    position: {
      ts: "ControlPosition",
      optional: true,
      nullable: false,
      runtime_only: false,
      dynamic: false,
    },
    localeTables: {
      ts: "object_nested",
      optional: true,
      nullable: false,
      runtime_only: false,
      dynamic: false,
    },
    short_note: {
      ts: "string",
      optional: true,
      nullable: false,
      runtime_only: false,
      dynamic: false,
      note: SHORT_NOTE,
    },
    long_note: {
      ts: "string",
      optional: true,
      nullable: false,
      runtime_only: false,
      dynamic: false,
      note: LONG_NOTE,
    },
    // Short but multi-line: the trailing-comment test also needs a line break,
    // so the JSDoc block branch fires on either trigger independently.
    multi_line_note: {
      ts: "string",
      optional: true,
      nullable: false,
      runtime_only: false,
      dynamic: false,
      note: "first line\nsecond line",
    },
  },
  runtime_only: {
    field: {
      ts: "string",
      optional: true,
      nullable: false,
      runtime_only: true,
      dynamic: false,
    },
    background: {
      ts: "string",
      optional: true,
      nullable: false,
      runtime_only: true,
      dynamic: false,
    },
    // Repeats a shared field: the third merge pass must skip it, so the flat
    // type keeps ConfigCommon's declaration.
    position: {
      ts: "string",
      optional: true,
      nullable: false,
      runtime_only: true,
      dynamic: false,
    },
  },
  controls: {
    FullscreenControl: {
      isSelfHidden: {
        ts: "bool",
        optional: false,
        nullable: false,
        runtime_only: false,
        dynamic: false,
        default: true,
      },
      isOthersHidden: {
        ts: "bool",
        optional: false,
        nullable: false,
        runtime_only: false,
        dynamic: false,
        default: true,
      },
    },
    ScaleControl: {
      show_zoom: {
        ts: "bool",
        optional: false,
        nullable: false,
        runtime_only: false,
        dynamic: false,
        default: true,
      },
      // A named, shape-driven type: exercises the alias declaration and the
      // single export block it must land in.
      entries: {
        ts: "LayerData",
        name: "LayerData",
        shape: [{ name: "string", id: "string", role: ["base", "overlay"] }],
        optional: true,
        nullable: false,
        runtime_only: false,
        dynamic: false,
      },
    },
    SearchControl: {
      mode: {
        ts: "union",
        optional: false,
        nullable: false,
        runtime_only: false,
        dynamic: false,
        values: ["coord", "addr"],
        default: "coord",
      },
      providerConfig: {
        ts: "ProviderOverrides",
        name: "ProviderOverrides",
        shape: {
          id: "string",
          baseUrl: ["string", "?"],
          headers: [{ "*": "string" }, "?"],
          params: [{ "*": ["string", "number"] }, "?"],
        },
        optional: true,
        nullable: true,
        runtime_only: false,
        dynamic: false,
        default: null,
      },
    },
    // A named type driven by `values` rather than `shape` — the union half of
    // collectNamedTypes, mirroring HeatmapControl.labelFormat.
    HeatmapControl: {
      labelFormat: {
        ts: "union",
        name: "NumberStyle",
        values: ["auto", "int", "comma"],
        optional: true,
        nullable: false,
        runtime_only: false,
        dynamic: false,
        default: "auto",
      },
    },
    // Shares `position` with `schema.shared` — the first merge pass wins, so the
    // control's spelling must not leak into the flat ComponentConfig.
    CollisionControl: {
      position: {
        ts: "string",
        optional: true,
        nullable: false,
        runtime_only: false,
        dynamic: false,
      },
    },
  },
};

// renderShape is the grammar for FieldSpec.shape. It is driven directly here
// rather than through buildConfigSchema: each of those calls costs a prettier
// pass, and the grammar cases are about the rendered string, not the layout.
type MainInput = { json?: string; out?: string; verify?: boolean };
type MainParam = NonNullable<Parameters<typeof main>[0]>;
const mainOpts = (o: MainInput): MainParam => ({ help: false, errors: [], ...o });

describe("renderShape", () => {
  it("renders primitives and null", () => {
    expect(renderShape("string", "", SHAPE_PRIMITIVES)).toBe("string");
    expect(renderShape("number", "", SHAPE_PRIMITIVES)).toBe("number");
    expect(renderShape("bool", "", SHAPE_PRIMITIVES)).toBe("boolean");
    expect(renderShape(null, "", SHAPE_PRIMITIVES)).toBe("null");
  });

  it("renders the array_string leaf as a string array", () => {
    // A leaf tag, not ["string"]: an all-string list is a union by content,
    // so the one-element list would render as the literal "string".
    expect(renderShape("array_string", "", SHAPE_PRIMITIVES)).toBe("string[]");
  });

  it("renders the array_number leaf as a number array", () => {
    // Same reason as array_string: ["number"] renders as the literal
    // "number", so LayerData's numeric class breaks need their own leaf.
    expect(renderShape("array_number", "", SHAPE_PRIMITIVES)).toBe("number[]");
  });

  it("renders the object_unknown leaf as an open value bag", () => {
    // LayerData[].filter carries the normalized filter AST, whose inner shape is
    // arbitrary: Record<string, unknown> is the honest type and is a leaf
    // because the grammar has no inline open-object tag.
    expect(renderShape("object_unknown", "", SHAPE_PRIMITIVES)).toBe(
      "Record<string, unknown>",
    );
    expect(
      renderShape({ filter: [["object_unknown", "null"], "?"] }, "", SHAPE_PRIMITIVES),
    ).toBe("{ filter?: Record<string, unknown> | null }");
  });

  it("renders a list of primitive names as an unquoted primitive union", () => {
    expect(renderShape(["string", "number"], "", SHAPE_PRIMITIVES)).toBe(
      "string | number",
    );
    expect(renderShape(["bool", "null"], "", SHAPE_PRIMITIVES)).toBe("boolean | null");
  });

  it("keeps a mixed or single-element list a quoted literal union", () => {
    expect(renderShape(["base", "overlay"], "", SHAPE_PRIMITIVES)).toBe(
      '"base" | "overlay"',
    );
    expect(renderShape(["string", "base"], "", SHAPE_PRIMITIVES)).toBe(
      '"string" | "base"',
    );
    // Pinned against the array_string leaf: adding it must not change the
    // meaning of a one-element list. ["string"] is the literal "string"; a
    // string array is written "array_string".
    expect(renderShape(["string"], "", SHAPE_PRIMITIVES)).toBe('"string"');
    expect(renderShape(["string"], "", SHAPE_PRIMITIVES)).not.toBe("string[]");
  });

  it("renders a literal union beside null unquoted", () => {
    // A classification method is a literal ("equal") that may also be null;
    // the null is a primitive name and must not be quoted, while the literal
    // stays quoted. This is the mixed case the all-primitive union above
    // cannot reach (isPrimitiveUnion is false when a literal is present).
    expect(renderShape(["equal", "null"], "", SHAPE_PRIMITIVES)).toBe('"equal" | null');
    expect(renderShape(["equal", "heads", "null"], "", SHAPE_PRIMITIVES)).toBe(
      '"equal" | "heads" | null',
    );
  });

  it("renders an author scale's vmin/vmax as optional keys", () => {
    // The LayerData[].fillAuthor.scale shape marks vmin/vmax optional
    // (("number", "?")): a present vmin/vmax renders as an optional key, so a
    // scale that omits them is still a legal value and a scale that carries
    // them keeps them.
    expect(
      renderShape(
        {
          kind: ["continuous", "stepped"],
          vmin: ["number", "?"],
          vmax: ["number", "?"],
        },
        "",
        SHAPE_PRIMITIVES,
      ),
    ).toBe('{ kind: "continuous" | "stepped"; vmin?: number; vmax?: number }');
  });

  it("renders an author scale with no vmin/vmax", () => {
    // A scale that omits vmin/vmax is legal — the optional marker means the
    // key may be absent, so the shape renders without them.
    expect(renderShape({ kind: ["continuous", "stepped"] }, "", SHAPE_PRIMITIVES)).toBe(
      '{ kind: "continuous" | "stepped" }',
    );
  });

  it("treats Object.prototype names as literal values, not primitives", () => {
    // Own-property lookup only: `in` or `[]` would resolve "constructor" to
    // Object's constructor through the prototype chain. Even a genuine
    // primitive in the same list must not rescue it into primitive-union form:
    // the whole list degrades to a literal union instead.
    expect(renderShape(["constructor", "number"], "", SHAPE_PRIMITIVES)).toBe(
      '"constructor" | "number"',
    );
    expect(renderShape(["toString", "bool"], "", SHAPE_PRIMITIVES)).toBe(
      '"toString" | "bool"',
    );
  });

  it("renders a list whose item is not a string as an array", () => {
    expect(renderShape([{ id: "string" }], "", SHAPE_PRIMITIVES)).toBe(
      "{ id: string }[]",
    );
    expect(renderShape([[{ id: "string" }]], "", SHAPE_PRIMITIVES)).toBe(
      "{ id: string }[][]",
    );
  });

  it("parenthesizes a union used as an array item type", () => {
    expect(renderShape([["string", "number"]], "", SHAPE_PRIMITIVES)).toBe(
      "(string | number)[]",
    );
    expect(renderShape([["base", "overlay"]], "", SHAPE_PRIMITIVES)).toBe(
      '("base" | "overlay")[]',
    );
    // A union nested inside an object member does not make the object a union,
    // so the object itself stays unparenthesized.
    expect(renderShape([{ role: ["base", "overlay"] }], "", SHAPE_PRIMITIVES)).toBe(
      '{ role: "base" | "overlay" }[]',
    );
  });

  it("renders a Record whose value is a primitive union", () => {
    expect(renderShape({ "*": ["string", "number"] }, "", SHAPE_PRIMITIVES)).toBe(
      "Record<string, string | number>",
    );
  });

  it("renders a sole '*' key as a Record", () => {
    expect(renderShape({ "*": "string" }, "", SHAPE_PRIMITIVES)).toBe(
      "Record<string, string>",
    );
  });

  it("renders named keys with the optional marker and a null value", () => {
    expect(
      renderShape(
        { id: "string", tag: ["string", "?"], stamp: null },
        "",
        SHAPE_PRIMITIVES,
      ),
    ).toBe("{ id: string; tag?: string; stamp: null }");
  });

  it("renders an optional Record nested in an object", () => {
    expect(
      renderShape({ headers: [{ "*": "string" }, "?"] }, "", SHAPE_PRIMITIVES),
    ).toBe("{ headers?: Record<string, string> }");
  });

  it("rejects the optional marker outside a dict value, naming the path", () => {
    expect(() =>
      renderShape(["string", "?"], "ProviderOverrides.baseUrl", SHAPE_PRIMITIVES),
    ).toThrow(
      'Optional marker (X, "?") at ProviderOverrides.baseUrl is only valid as a dict value',
    );
  });

  it("rejects a shape value with no known type, naming the path", () => {
    expect(() => renderShape(42, "ProviderOverrides.id", SHAPE_PRIMITIVES)).toThrow(
      "Unknown shape type at ProviderOverrides.id: number",
    );
  });

  it("rejects an unknown primitive name, naming the path", () => {
    // Mirrors validate_shape's message on the Python side, which sorts the
    // accepted names.
    expect(() => renderShape("integer", "T.count", SHAPE_PRIMITIVES)).toThrow(
      `Unknown shape primitive "integer" at T.count — expected one of NormalizerSpec, array_number, array_string, bool, null, number, object_unknown, string`,
    );
    // A prototype-chain name must take this path too, not resolve to Object's
    // constructor and be returned as if it were a TS primitive.
    expect(() => renderShape("constructor", "T.count", SHAPE_PRIMITIVES)).toThrow(
      'Unknown shape primitive "constructor" at T.count',
    );
  });

  it("renders a named external shape leaf without inlining its definition", () => {
    // ProviderOverrides.normalize references the recursive NormalizerSpec owned
    // by core/geocode/normalizer.ts; the generator emits the name and imports
    // the type instead of trying to spell a recursive union grammar.
    expect(
      renderShape({ normalize: ["NormalizerSpec", "?"] }, "", SHAPE_PRIMITIVES),
    ).toBe("{ normalize?: NormalizerSpec }");
  });
});

describe("collectNamedTypes", () => {
  it("maps each named field to its rendered type, shape- or union-driven", () => {
    const named = collectNamedTypes(schema, SHAPE_PRIMITIVES);
    expect([...named.keys()].sort()).toEqual([
      "LayerData",
      "NumberStyle",
      "ProviderOverrides",
    ]);
    // No prettier here: this is the raw grammar output before layout.
    expect(named.get("LayerData")).toBe(
      '{ name: string; id: string; role: "base" | "overlay" }[]',
    );
    expect(named.get("ProviderOverrides")).toBe(
      "{ id: string; baseUrl?: string; headers?: Record<string, string>; params?: Record<string, string | number> }",
    );
    expect(named.get("NumberStyle")).toBe('"auto" | "int" | "comma"');
  });

  it("fails loud on a named field that has no renderable descriptor", () => {
    // The dumper cannot produce this — derive_schema requires a shape for a
    // named non-union type — but a hand-edited dump would otherwise reach the
    // renderer and emit a reference to an undeclared alias. Fail at generation
    // time instead of waiting for a downstream "Cannot find name" error.
    const orphan = {
      version: 1,
      common: {},
      controls: {
        SearchControl: {
          providerConfig: { ts: "ProviderOverrides", name: "ProviderOverrides" },
        },
      },
    };
    expect(() => collectNamedTypes(orphan, SHAPE_PRIMITIVES)).toThrow(
      /ProviderOverrides/,
    );
  });
});

// prettier's first format() in a worker pays for loading its parser and the
// repo plugins; under the suite's parallel load that single call was observed
// timing out even at the 30 s budget (junit: 16.5 s for the first call in a
// loaded run). Twelve assertions format the same fixture and the output is a
// pure function of the schema, so format it once and share. The determinism
// test still calls buildConfigSchema directly — memoizing there would make it
// compare a value with itself.
let schemaText: Promise<string> | null = null;
const formattedSchema = () =>
  (schemaText ??= buildConfigSchema(schema, TEST_FP, VOCAB));

describe("buildConfigSchema", () => {
  it(
    "per-control interfaces extend ConfigCommon",
    async () => {
      const text = await formattedSchema();
      expect(text).toContain("interface ConfigFullscreen extends ConfigCommon {");
      expect(text).toContain("interface ConfigScale extends ConfigCommon {");
      expect(text).toContain("interface ConfigSearch extends ConfigCommon {");
    },
    SLOW,
  );

  it(
    "keeps ConfigCommon standalone",
    async () => {
      const text = await formattedSchema();
      expect(text).toMatch(/interface ConfigCommon \{\n  name: string;/);
      // No `extends` on either standalone interface.
      expect(text).not.toContain("interface ConfigCommon extends");
    },
    SLOW,
  );

  it(
    "flat ComponentConfig: all fields optional except name, plus escape hatch",
    async () => {
      const text = await formattedSchema();
      expect(text).toMatch(/interface ComponentConfig \{\n  name: string;/);
      expect(text).toContain("isSelfHidden?: boolean;");
      expect(text).toContain("position?: ControlPosition;");
      expect(text).toContain("  [key: string]: unknown;");
    },
    SLOW,
  );

  it(
    "flat ComponentConfig keeps the first declaration on a name collision",
    async () => {
      // shared merges before controls and runtime_only, so ConfigCommon's type wins
      // and the duplicate declarations never reach the flat type. Scoped to the
      // flat block: ConfigCollision legitimately carries its own `position` spelling.
      const text = await formattedSchema();
      const flat = text.slice(text.indexOf("interface ComponentConfig"));
      expect(flat).toContain("position?: ControlPosition;");
      expect(flat).not.toContain("position?: string;");
    },
    SLOW,
  );

  it(
    "renders union and nullable types",
    async () => {
      const text = await formattedSchema();
      expect(text).toContain('mode: "coord" | "addr";');
      expect(text).toContain("providerConfig?: ProviderOverrides | null;");
      expect(text).toContain("entries?: LayerData;");
    },
    SLOW,
  );

  it(
    "imports a named external shape leaf from its owning module",
    async () => {
      const external = {
        version: 1,
        common: {},
        controls: {
          DemoControl: {
            config: {
              ts: "ProviderOverrides",
              name: "ProviderOverrides",
              shape: { normalize: ["NormalizerSpec", "?"] },
              optional: true,
              nullable: false,
              dynamic: false,
            },
          },
        },
      };
      const text = await buildConfigSchema(external, TEST_FP, VOCAB);
      expect(text).toContain(
        'import type { NormalizerSpec } from "#core/geocode/index.js";',
      );
      expect(text).toContain(
        "type ProviderOverrides = { normalize?: NormalizerSpec };",
      );
    },
    SLOW,
  );

  it(
    "merges same-named literal unions from different controls into the flat type",
    async () => {
      const twoControls = {
        version: 1,
        common: {},
        controls: {
          AlphaControl: {
            exportFormat: {
              ts: "union",
              optional: false,
              nullable: false,
              dynamic: false,
              values: ["png", "jpeg"],
              default: "png",
            },
          },
          BetaControl: {
            exportFormat: {
              ts: "union",
              optional: false,
              nullable: false,
              dynamic: false,
              values: ["geojson", "csv", "png"],
              default: "geojson",
            },
          },
        },
      };
      const text = await buildConfigSchema(twoControls, TEST_FP, VOCAB);
      const flat = text.slice(text.indexOf("interface ComponentConfig"));
      // Both controls' literals survive (deduped, in first-seen order), so the
      // flat type is not silently narrowed to the first control's union.
      expect(flat).toContain('exportFormat?: "png" | "jpeg" | "geojson" | "csv";');
    },
    SLOW,
  );

  it(
    "emits a single bottom export type block",
    async () => {
      const text = await formattedSchema();
      const tail = text.slice(text.indexOf("export type"));
      expect(tail).toContain("ConfigCommon");
      expect(tail).toContain("ConfigFullscreen");
      expect(tail).toContain("ConfigScale");
      expect(tail).toContain("ConfigSearch");
      expect(tail).toContain("ComponentConfig");
      // Named aliases are declared without `export` and re-exported here.
      expect(tail).toContain("LayerData");
      expect(tail).toContain("ProviderOverrides");
      // No inline exports anywhere else.
      expect(text.indexOf("export type")).toBe(text.lastIndexOf("export type"));
      expect(text).not.toContain("export type LayerData");
      expect(text).not.toContain("export type ProviderOverrides");
    },
    SLOW,
  );

  it(
    "declares each named alias once and lets fields reference it by name",
    async () => {
      const text = await formattedSchema();
      const flat = oneLine(text);
      expect(text.match(/^type \w+ = /gm)).toHaveLength(3);
      expect(flat).toContain(
        'type LayerData = { name: string; id: string; role: "base" | "overlay" }[];',
      );
      expect(flat).toContain(
        "type ProviderOverrides = { id: string; baseUrl?: string; headers?: Record<string, string>; params?: Record<string, string | number>; };",
      );
      expect(flat).toContain('type NumberStyle = "auto" | "int" | "comma";');
      // The field carries the alias, not an inlined copy of its shape.
      expect(flat).toContain("labelFormat?: NumberStyle;");
      expect(flat).not.toContain("labelFormat?: {");
    },
    SLOW,
  );

  it(
    "emits no alias block when no field declares a name",
    async () => {
      const bare = {
        version: 1,
        common: {
          name: {
            ts: "string",
            optional: false,
            nullable: false,
            runtime_only: false,
            dynamic: false,
          },
        },
        controls: {
          FullscreenControl: {
            isSelfHidden: {
              ts: "bool",
              optional: false,
              nullable: false,
              runtime_only: false,
              dynamic: false,
              default: true,
            },
          },
        },
      };
      const text = await buildConfigSchema(bare, TEST_FP, VOCAB);
      expect(text).not.toMatch(/^type \w+ = /m);
      expect(oneLine(text)).toContain(
        "export type { ConfigCommon, ConfigFullscreen, ComponentConfig };",
      );
    },
    SLOW,
  );

  it(
    "renders a short single-line note as a trailing comment",
    async () => {
      const text = await formattedSchema();
      expect(text).toContain("short_note?: string; // short");
    },
    SLOW,
  );

  it(
    "renders a long note as a JSDoc block above the field",
    async () => {
      // Dropping the note was the failure mode this guards against: a note that
      // would wrap badly in a trailing comment becomes a block instead.
      const text = await formattedSchema();
      const block = text
        .split("\n")
        .find(l => l.includes(LONG_NOTE) && l.trim().startsWith("/**"));
      expect(block).toBeDefined();
      expect(text).not.toContain("long_note?: string; //");
    },
    SLOW,
  );

  it(
    "renders a short multi-line note as a JSDoc block",
    async () => {
      // A line break forces the block form even when the note is short: a wrapped
      // trailing comment would silently keep only the first line.
      const text = await formattedSchema();
      expect(text).toContain("/** first line");
      expect(text).toContain("second line */");
      expect(text).not.toContain("multi_line_note?: string; //");
    },
    SLOW,
  );

  it("throws on a union without values", async () => {
    const bad = { ...schema, common: { mode: { ts: "union", values: [] } } };
    await expect(buildConfigSchema(bad, TEST_FP, VOCAB)).rejects.toThrow(
      "non-empty values",
    );
  });

  it("throws on an unknown ts tag", async () => {
    const bad = { ...schema, common: { bogus: { ts: "bogus" } } };
    await expect(buildConfigSchema(bad, TEST_FP, VOCAB)).rejects.toThrow(
      "Unknown FieldSpec.ts tag",
    );
  });

  it(
    "is deterministic across calls",
    async () => {
      const a = await buildConfigSchema(schema, TEST_FP, VOCAB);
      const b = await buildConfigSchema(schema, TEST_FP, VOCAB);
      expect(a).toBe(b);
    },
    SLOW,
  );
});

describe("main", () => {
  let dir: string | undefined;
  let jsonPath: string;
  let outPath: string;

  const withTmp = () => {
    dir = mkdtempSync(join(tmpdir(), "config-schema-"));
    jsonPath = join(dir, "config-schema.json");
    outPath = join(dir, "config-schema.ts");
    writeFileSync(jsonPath, JSON.stringify(schema), "utf-8");
  };

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it(
    "writes the generated file in write mode",
    async () => {
      withTmp();
      await main(mainOpts({ json: jsonPath, out: outPath }));
      const text = readFileSync(outPath, "utf-8");
      expect(text).toContain("AUTO-GENERATED by script/build/emit-config-schema.mjs");
      expect(text).toContain("interface ConfigSearch extends ConfigCommon {");
      expect(text).toContain("export type {");
      // Write mode embeds the fingerprint in the generated file — no separate
      // stamp beside it (the value is the dump hash, so it is regenerated with
      // the file and can never drift).
      const fp = createHash("sha256")
        .update(JSON.stringify(schema).replace(/\r\n/g, "\n"), "utf-8")
        .digest("hex")
        .slice(0, 12);
      expect(text).toContain(`const SCHEMA_FINGERPRINT = "${fp}";`);
      expect(text).toContain("export { SCHEMA_FINGERPRINT };");
      expect(existsSync(join(dirname(outPath), "config-schema.fingerprint"))).toBe(
        false,
      );
    },
    SLOW,
  );

  it(
    "verify accepts a CRLF checkout copy of the generated file",
    async () => {
      // git autocrlf re-emits CRLF on Windows checkouts while prettier emits LF,
      // so a raw byte compare failed locally and passed in CI.
      withTmp();
      await main(mainOpts({ json: jsonPath, out: outPath }));
      writeFileSync(
        outPath,
        readFileSync(outPath, "utf-8").replace(/\n/g, "\r\n"),
        "utf-8",
      );
      expect(await main(mainOpts({ json: jsonPath, out: outPath, verify: true }))).toBe(
        0,
      );
    },
    SLOW,
  );

  it(
    "verify reports a stale file and exits 1",
    async () => {
      withTmp();
      // Stale CONTENT but a valid embedded fingerprint: the fingerprint check
      // passes, so the byte compare is what catches the drift.
      writeFileSync(
        outPath,
        'const SCHEMA_FINGERPRINT = "b2f05631993b";\nstale\n',
        "utf-8",
      );
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        expect(
          await main(mainOpts({ json: jsonPath, out: outPath, verify: true })),
        ).toBe(1);
        expect(errorSpy.mock.calls.join("\n")).toContain(
          "carries a stale SCHEMA_FINGERPRINT",
        );
      } finally {
        errorSpy.mockRestore();
      }
    },
    SLOW,
  );

  it(
    "verify reports a missing committed file and exits 1",
    async () => {
      withTmp();
      const missing = join(dirname(outPath), "missing-config-schema.ts");
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        expect(
          await main(mainOpts({ json: jsonPath, out: missing, verify: true })),
        ).toBe(1);
        expect(errorSpy.mock.calls.join("\n")).toContain(`cannot read ${missing}`);
      } finally {
        errorSpy.mockRestore();
      }
    },
    SLOW,
  );

  it(
    "reports a missing --json input and exits 1",
    async () => {
      withTmp();
      const missing = join(dirname(outPath), "missing-schema.json");
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        expect(await main(mainOpts({ json: missing, out: outPath }))).toBe(1);
        expect(errorSpy.mock.calls.join("\n")).toContain(`cannot read ${missing}`);
      } finally {
        errorSpy.mockRestore();
      }
    },
    SLOW,
  );

  it(
    "reports a malformed --json input instead of a SyntaxError",
    async () => {
      withTmp();
      const malformed = join(dirname(outPath), "malformed-schema.json");
      writeFileSync(malformed, "{not json", "utf-8");
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        expect(await main(mainOpts({ json: malformed, out: outPath }))).toBe(1);
        const printed = errorSpy.mock.calls.join("\n");
        expect(printed).toContain(`${malformed} is not valid JSON`);
        expect(printed).not.toContain("SyntaxError");
      } finally {
        errorSpy.mockRestore();
      }
    },
    SLOW,
  );

  it(
    "reports a dump that is not a schema dump instead of a TypeError",
    async () => {
      // Parses but the wrong shape: buildConfigSchema reads `common` and
      // `controls` unconditionally, so `{}` / `null` used to escape as a
      // TypeError. Each shape must name itself on one line.
      withTmp();
      const shapes = ["{}", "null", "[]", "5", '{"common":{}}'];
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        for (const shape of shapes) {
          writeFileSync(jsonPath, shape, "utf-8");
          errorSpy.mockClear();
          expect(await main(mainOpts({ json: jsonPath, out: outPath }))).toBe(1);
          const printed = errorSpy.mock.calls.join("\n");
          expect(printed).toContain(`${jsonPath}: not a foliplus schema dump`);
          expect(printed).not.toContain("TypeError");
        }
      } finally {
        errorSpy.mockRestore();
      }
    },
    SLOW,
  );

  it(
    "verify reports a stale embedded SCHEMA_FINGERPRINT and exits 1",
    async () => {
      withTmp();
      // Generate the file, then hand-edit ONLY the embedded fingerprint to a
      // stale value. The rest of the file stays byte-identical, so this is the
      // exact drift --verify must catch on its own (the runtime guard would
      // otherwise compare the wrong schema build).
      await main(mainOpts({ json: jsonPath, out: outPath }));
      const text = readFileSync(outPath, "utf-8").replace(
        /const SCHEMA_FINGERPRINT = "[0-9a-f]{12}";/,
        'const SCHEMA_FINGERPRINT = "000000000000";',
      );
      writeFileSync(outPath, text, "utf-8");
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        expect(
          await main(mainOpts({ json: jsonPath, out: outPath, verify: true })),
        ).toBe(1);
        expect(errorSpy.mock.calls.join("\n")).toContain("stale SCHEMA_FINGERPRINT");
      } finally {
        errorSpy.mockRestore();
      }
    },
    SLOW,
  );

  it(
    "verify reports a missing SCHEMA_FINGERPRINT and exits 1",
    async () => {
      withTmp();
      // A generated file whose fingerprint line was deleted (hand-edit, or a
      // pre-embedding commit) must fail with the targeted message, not pass.
      await main(mainOpts({ json: jsonPath, out: outPath }));
      const text = readFileSync(outPath, "utf-8").replace(
        /const SCHEMA_FINGERPRINT = "[0-9a-f]{12}";\n/,
        "",
      );
      writeFileSync(outPath, text, "utf-8");
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        expect(
          await main(mainOpts({ json: jsonPath, out: outPath, verify: true })),
        ).toBe(1);
        expect(errorSpy.mock.calls.join("\n")).toContain("stale SCHEMA_FINGERPRINT");
      } finally {
        errorSpy.mockRestore();
      }
    },
    SLOW,
  );

  it(
    "reads from stdin when --json is omitted",
    async () => {
      const tmp = mkdtempSync(join(tmpdir(), "config-schema-stdin-"));
      const outPath = join(tmp, "config-schema.ts");
      const readFileSyncMock = vi.fn((p: number | string) => {
        if (p === 0) return JSON.stringify(schema);
        return "";
      });
      const writeFileSyncMock = vi.fn();

      vi.doMock("fs", () => ({
        default: {
          existsSync,
          readFileSync: readFileSyncMock,
          writeFileSync: writeFileSyncMock,
        },
        existsSync,
        readFileSync: readFileSyncMock,
        writeFileSync: writeFileSyncMock,
      }));
      vi.doMock("prettier", () => ({
        resolveConfig: vi.fn().mockResolvedValue(null),
        format: vi.fn().mockResolvedValue("formatted"),
      }));
      vi.resetModules();
      try {
        const mod = await import("#script/build/emit-config-schema.mjs");
        await mod.main(mainOpts({ out: outPath }));
        // The shared stdin reader uses the same "utf8" spelling as readTextOr.
        expect(readFileSyncMock).toHaveBeenCalledWith(0, "utf8");
        // Write mode emits only config-schema.ts — the fingerprint is embedded
        // in the file itself, so no stamp is written beside it.
        expect(writeFileSyncMock).toHaveBeenCalledTimes(1);
        expect(writeFileSyncMock).toHaveBeenCalledWith(outPath, "formatted", "utf-8");
      } finally {
        vi.doUnmock("fs");
        vi.doUnmock("prettier");
        vi.resetModules();
        rmSync(tmp, { recursive: true, force: true });
      }
    },
    SLOW,
  );

  it(
    "reports malformed stdin instead of a SyntaxError",
    async () => {
      // The usage advertises "default: stdin", so a malformed pipe is a real
      // input path — it must report one line, not a JSON.parse stack.
      const tmp = mkdtempSync(join(tmpdir(), "config-schema-stdin-bad-"));
      const outPath = join(tmp, "config-schema.ts");
      const readFileSyncMock = vi.fn((p: number | string) =>
        p === 0 ? "{not json" : "",
      );
      const writeFileSyncMock = vi.fn();
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      vi.doMock("fs", () => ({
        default: {
          existsSync,
          readFileSync: readFileSyncMock,
          writeFileSync: writeFileSyncMock,
        },
        existsSync,
        readFileSync: readFileSyncMock,
        writeFileSync: writeFileSyncMock,
      }));
      vi.doMock("prettier", () => ({
        resolveConfig: vi.fn().mockResolvedValue(null),
        format: vi.fn().mockResolvedValue("formatted"),
      }));
      vi.resetModules();
      try {
        const mod = await import("#script/build/emit-config-schema.mjs");
        expect(await mod.main({ out: outPath })).toBe(1);
        const printed = errorSpy.mock.calls.join("\n");
        expect(printed).toContain("stdin is not valid JSON");
        expect(printed).not.toContain("SyntaxError");
        expect(writeFileSyncMock).not.toHaveBeenCalled();
      } finally {
        vi.doUnmock("fs");
        vi.doUnmock("prettier");
        vi.resetModules();
        errorSpy.mockRestore();
        rmSync(tmp, { recursive: true, force: true });
      }
    },
    SLOW,
  );
});

describe("CLI entry", () => {
  it("--help prints the usage and returns 0", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(await runMain(["--help"])).toBe(0);
    expect(log.mock.calls.join("\n")).toContain("Usage:");
  });

  it("prints the error and returns 1 on an unknown flag", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await runMain(["--bogus"])).toBe(1);
    expect(error.mock.calls.join("\n")).toContain("Unknown flag: --bogus");
  });

  it(
    "renders the TS schema from argv through the same option pipeline",
    async () => {
      const tmp = mkdtempSync(join(tmpdir(), "config-schema-cli-"));
      const jsonPath = join(tmp, "config-schema.json");
      const outPath = join(tmp, "config-schema.ts");
      writeFileSync(jsonPath, JSON.stringify(schema), "utf-8");
      try {
        expect(await runMain(["--json", jsonPath, "--out", outPath])).toBe(0);
        const text = readFileSync(outPath, "utf-8");
        expect(text).toContain("AUTO-GENERATED by script/build/emit-config-schema.mjs");
        expect(text).toContain("interface ConfigCommon {");
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    },
    SLOW,
  );
});

describe("shape and alias fail-loud", () => {
  it("rejects multi-element array descriptors instead of truncating them", () => {
    expect(() =>
      renderShape([{ id: "string" }, { name: "string" }], "T.rows", SHAPE_PRIMITIVES),
    ).toThrow(/array shape must have exactly one element/);
    expect(() =>
      renderShape([["string", "number"], { x: "number" }], "T.rows", SHAPE_PRIMITIVES),
    ).toThrow(/array shape must have exactly one element/);
    expect(() =>
      renderShape({ rows: [{ id: "string" }, "string"] }, "T", SHAPE_PRIMITIVES),
    ).toThrow(/T.rows/);
  });

  it("rejects one alias name declared with two different shapes", () => {
    const collision = {
      version: 1,
      common: {
        a: { ts: "object", name: "Alias", shape: { x: "string" } },
      },
      controls: {
        DemoControl: {
          b: { ts: "object", name: "Alias", shape: { y: "number" } },
        },
      },
    };
    expect(() => collectNamedTypes(collision, SHAPE_PRIMITIVES)).toThrow(/Alias/);
  });

  it("rejects a named field whose alias has no renderable descriptor", () => {
    const orphan = {
      version: 1,
      common: {},
      controls: {
        SearchControl: {
          providerConfig: { ts: "ProviderOverrides", name: "ProviderOverrides" },
        },
      },
    };
    expect(() => collectNamedTypes(orphan, SHAPE_PRIMITIVES)).toThrow(
      /ProviderOverrides/,
    );
  });
});

describe("Python / JS IMPORTS mirror", () => {
  it("keeps the generator import list identical to tag.py", () => {
    const python = readFileSync(
      resolve(process.cwd(), "foliplus/_config_schema/tag.py"),
      "utf-8",
    );
    const mirror =
      python.match(/IMPORTS: dict\[str, str\] = \{([\s\S]*?)\}/)?.[1] ?? "";
    const pythonImports = [...mirror.matchAll(/"([A-Za-z0-9_]+)":\s*"([^"]+)"/g)]
      .map(match => [match[1], match[2]])
      .sort();
    expect(IMPORTS.map(item => [item.name, item.from]).sort()).toEqual(pythonImports);
  });
});

describe("collectUsedImports defensive branches", () => {
  it(
    "renders a named alias containing a null shape node",
    async () => {
      // renderShape accepts `null` as a shape node (the "null" primitive), so a
      // nullable dict value is a real schema shape. collectUsedImports walks it:
      // `null` is neither a string nor an array, and `null && ...` is falsy, so
      // the terminal else of visitShape is the branch that must be reached.
      const nullable = {
        version: 1,
        common: {
          maybe: {
            ts: "object",
            name: "MaybeShape",
            shape: { value: null },
            optional: true,
          },
        },
        controls: {},
      };
      const text = await buildConfigSchema(nullable, TEST_FP, VOCAB);
      expect(text).toContain("type MaybeShape = { value: null };");
      expect(text).toContain("maybe?: MaybeShape;");
    },
    SLOW,
  );

  it(
    "builds a named shape field that carries no ts tag",
    async () => {
      // A hand-edited dump may drop the `ts` tag on a named shape field; the
      // alias renderer uses `name` + `shape`, so the field still builds. The
      // `typeof field.ts === "string"` guard in collectUsedImports takes its
      // false branch here rather than assuming a string tag.
      const noTag = {
        version: 1,
        common: {
          alias_field: {
            name: "SomeAlias",
            shape: { x: "string" },
            optional: true,
          },
        },
        controls: {},
      };
      const text = await buildConfigSchema(noTag, TEST_FP, VOCAB);
      expect(text).toContain("type SomeAlias = { x: string };");
      expect(text).toContain("alias_field?: SomeAlias;");
    },
    SLOW,
  );
});
