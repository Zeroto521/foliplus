// test/js/script/build/emit-config-schema.ir.test.ts — the two-stage emitter:
// the pure-data IR built from a schema dump, and the pure table-driven
// renderers that turn IR nodes into TS text (member types dispatch through
// MEMBER_TYPE_RENDERERS rather than scattered template concatenation).
import { TAG_SECTION, VOCAB } from "./config-schema-vocab.fixture.js";
import { describe, expect, it } from "vitest";
import {
  buildSchemaIr,
  renderDeclaration,
  renderExportList,
  renderImports,
  renderInterface,
  renderMember,
  renderSchemaIr,
} from "#script/build/emit-config-schema.mjs";

const TEST_FP = "bbbbbbbbbbbb";

const LONG_NOTE =
  "This note is deliberately longer than the sixty character trailing-comment budget.";

// A small synthetic dump that exercises every IR node kind: a shared
// interface, a control interface with a union member, a nullable member, a
// long note, a shape-driven named alias, and an empty control (rendered as a
// never-keyed type alias instead of an empty interface).
const syntheticSchema = {
  version: 1,
  tags: TAG_SECTION,
  common: {
    name: { ts: "string", optional: false, nullable: false, dynamic: false },
    position: {
      ts: "ControlPosition",
      optional: true,
      nullable: false,
      dynamic: false,
    },
  },
  controls: {
    DemoControl: {
      mode: {
        ts: "union",
        values: ["a", "b"],
        optional: false,
        nullable: false,
        dynamic: false,
        note: "short",
      },
      count: {
        ts: "number",
        optional: true,
        nullable: true,
        dynamic: false,
        note: LONG_NOTE,
      },
      rows: {
        ts: "RowData",
        name: "RowData",
        shape: [{ id: "string" }],
        optional: true,
        nullable: false,
        dynamic: false,
      },
    },
    EmptyControl: {},
  },
};

type Ir = ReturnType<typeof buildSchemaIr>;
type Member = {
  name: string;
  tag?: string;
  type?: string;
  alias?: string;
  values?: string[];
  optional: boolean;
  nullable: boolean;
  note?: string;
  doc?: string;
};
type InterfaceDecl = {
  name: string;
  kind: "interface";
  members: Member[];
  extends?: string;
  exported: boolean;
};

/** Narrow an IR declaration to an interface node for assertions. */
const interfaceDecl = (ir: Ir, name: string): InterfaceDecl => {
  const decl = ir.declarations.find(d => d.name === name);
  if (!decl) throw new Error(`no declaration named ${name}`);
  return decl as InterfaceDecl;
};

const flatMembers = (ir: Ir): Member[] => ir.componentConfig.members as Member[];

describe("buildSchemaIr", () => {
  it("builds the pure-data IR from a small dump", () => {
    const ir = buildSchemaIr(syntheticSchema, TEST_FP, VOCAB);
    expect(ir.fingerprint).toBe(TEST_FP);
    expect(ir.header[0]).toContain("config-schema");
    expect(ir.imports).toEqual([{ name: "ControlPosition", from: "leaflet" }]);
    expect(ir.declarations.map(d => [d.name, d.kind])).toEqual([
      ["RowData", "type"],
      ["ConfigCommon", "interface"],
      ["ConfigDemo", "interface"],
      ["ConfigEmpty", "interface"],
    ]);
    expect(ir.declarations[0]).toMatchObject({
      name: "RowData",
      kind: "type",
      type: "{ id: string }[]",
      exported: true,
    });
    expect(interfaceDecl(ir, "ConfigCommon").members.map(m => m.name)).toEqual([
      "name",
      "position",
    ]);
    const demo = interfaceDecl(ir, "ConfigDemo");
    expect(demo).toMatchObject({
      name: "ConfigDemo",
      extends: "ConfigCommon",
      exported: true,
    });
    expect(demo.members[0]).toMatchObject({
      name: "mode",
      tag: "union",
      values: ["a", "b"],
      optional: false,
      nullable: false,
      note: "short",
    });
    expect(demo.members[1]).toMatchObject({
      name: "count",
      tag: "number",
      optional: true,
      nullable: true,
      note: LONG_NOTE,
    });
    expect(demo.members[2]).toMatchObject({
      name: "rows",
      alias: "RowData",
      optional: true,
    });
    // An empty control keeps kind "interface" with zero members; the renderer
    // is what turns it into a never-keyed type alias.
    expect(interfaceDecl(ir, "ConfigEmpty").members).toEqual([]);
    expect(ir.componentConfig.name).toBe("ComponentConfig");
    const flat = flatMembers(ir);
    expect(flat.map(m => m.name)).toEqual([
      "name",
      "position",
      "mode",
      "count",
      "rows",
      "[key: string]",
    ]);
    // In the flat type every field except `name` is optional.
    expect(flat.map(m => m.optional)).toEqual([false, true, true, true, true, false]);
    expect(flat.at(-1)).toMatchObject({
      name: "[key: string]",
      type: "unknown",
      optional: false,
      doc: "Escape hatch for truly dynamic keys not in the schema.",
    });
    expect(ir.exportList).toEqual({
      types: [
        "RowData",
        "ConfigCommon",
        "ConfigDemo",
        "ConfigEmpty",
        "ComponentConfig",
      ],
      values: ["SCHEMA_FINGERPRINT"],
    });
  });

  it("never mutates its input dump", () => {
    const before = JSON.stringify(syntheticSchema);
    buildSchemaIr(syntheticSchema, TEST_FP, VOCAB);
    expect(JSON.stringify(syntheticSchema)).toBe(before);
  });

  it("merges same-named literal unions into the flat type without touching the input", () => {
    const twoControls = {
      version: 1,
      tags: TAG_SECTION,
      common: {},
      controls: {
        AlphaControl: {
          exportFormat: {
            ts: "union",
            values: ["png", "jpeg"],
            optional: false,
            nullable: false,
            dynamic: false,
          },
        },
        BetaControl: {
          exportFormat: {
            ts: "union",
            values: ["geojson", "png"],
            optional: false,
            nullable: false,
            dynamic: false,
          },
        },
      },
    };
    const before = JSON.stringify(twoControls);
    const ir = buildSchemaIr(twoControls, TEST_FP, VOCAB);
    expect(JSON.stringify(twoControls)).toBe(before);
    const flat = flatMembers(ir).find(m => m.name === "exportFormat");
    expect(flat?.values).toEqual(["png", "jpeg", "geojson"]);
    // Each control's own interface keeps its own literal list.
    expect(interfaceDecl(ir, "ConfigAlpha").members[0].values).toEqual(["png", "jpeg"]);
    expect(interfaceDecl(ir, "ConfigBeta").members[0].values).toEqual([
      "geojson",
      "png",
    ]);
  });
});

describe("renderImports", () => {
  it("renders one import line per used name, in order", () => {
    expect(
      renderImports([
        { name: "ControlPosition", from: "leaflet" },
        { name: "CustomProvider", from: "#core/geocode/index.js" },
      ]),
    ).toEqual([
      'import type { ControlPosition } from "leaflet";',
      'import type { CustomProvider } from "#core/geocode/index.js";',
    ]);
  });

  it("renders no lines when no import is used", () => {
    expect(renderImports([])).toEqual([]);
  });
});

describe("renderExportList", () => {
  it("renders the type export block, a blank line, then the value export block", () => {
    expect(
      renderExportList({
        types: ["Alpha", "Beta"],
        values: ["SCHEMA_FINGERPRINT"],
      }),
    ).toEqual(["export type { Alpha, Beta };", "", "export { SCHEMA_FINGERPRINT };"]);
  });
});

describe("renderMember", () => {
  const member = (overrides: Record<string, unknown>) => ({
    name: "flag",
    tag: "bool",
    optional: false,
    nullable: false,
    ...overrides,
  });

  it("renders an optional member", () => {
    expect(renderMember(member({ optional: true }), VOCAB)).toEqual([
      "  flag?: boolean;",
    ]);
  });

  it("renders a nullable member", () => {
    expect(
      renderMember(member({ name: "count", tag: "number", nullable: true }), VOCAB),
    ).toEqual(["  count: number | null;"]);
  });

  it("renders a short single-line note as a trailing comment", () => {
    expect(renderMember(member({ note: "short" }), VOCAB)).toEqual([
      "  flag: boolean; // short",
    ]);
  });

  it("renders a long note as a JSDoc block above the member", () => {
    expect(renderMember(member({ note: LONG_NOTE }), VOCAB)).toEqual([
      `  /** ${LONG_NOTE} */`,
      "  flag: boolean;",
    ]);
  });

  it("renders a short multi-line note as a JSDoc block", () => {
    expect(renderMember(member({ note: "first\nsecond" }), VOCAB)).toEqual([
      "  /** first\nsecond */",
      "  flag: boolean;",
    ]);
  });

  it("falls back to line comments when the note carries a block-comment terminator", () => {
    // A closing block-comment terminator inside a JSDoc block would end the
    // comment early and break the generated syntax. Line comments cannot be
    // broken by note content and leave no visible escape backslash.
    expect(renderMember(member({ note: `${"x".repeat(60)} */ still` }), VOCAB)).toEqual(
      [`  // ${"x".repeat(60)} */ still`, "  flag: boolean;"],
    );
  });

  it("renders an explicit doc block above an index-signature member", () => {
    expect(
      renderMember(
        {
          name: "[key: string]",
          type: "unknown",
          optional: false,
          nullable: false,
          doc: "Escape hatch for truly dynamic keys not in the schema.",
        },
        VOCAB,
      ),
    ).toEqual([
      "  /** Escape hatch for truly dynamic keys not in the schema. */",
      "  [key: string]: unknown;",
    ]);
  });

  it("renders a generated alias member by its alias name", () => {
    expect(
      renderMember(
        member({ name: "rows", alias: "RowData", tag: "RowData", optional: true }),
        VOCAB,
      ),
    ).toEqual(["  rows?: RowData;"]);
  });

  it("renders a literal union member with JSON-escaped values", () => {
    expect(
      renderMember(
        member({ name: "mode", tag: "union", values: ['a"b', "c\\d"] }),
        VOCAB,
      ),
    ).toEqual(['  mode: "a\\"b" | "c\\\\d";']);
  });

  it("fails loud on an unknown tag", () => {
    expect(() => renderMember(member({ tag: "bogus" }), VOCAB)).toThrow(
      'Unknown FieldSpec.ts tag: "bogus"',
    );
  });

  it("fails loud on a union with no values", () => {
    expect(() => renderMember(member({ tag: "union", values: [] }), VOCAB)).toThrow(
      "non-empty values",
    );
  });
});

describe("renderInterface", () => {
  it("renders an extending interface with a doc block and indented members", () => {
    expect(
      renderInterface(
        {
          name: "ConfigDemo",
          kind: "interface",
          doc: "Demo doc.",
          extends: "ConfigCommon",
          members: [{ name: "flag", tag: "bool", optional: true, nullable: false }],
        },
        VOCAB,
      ),
    ).toEqual([
      "/** Demo doc. */",
      "interface ConfigDemo extends ConfigCommon {",
      "  flag?: boolean;",
      "}",
    ]);
  });

  it("renders a zero-member interface as a never-keyed type alias", () => {
    expect(
      renderInterface({ name: "ConfigEmpty", kind: "interface", members: [] }, VOCAB),
    ).toEqual(["type ConfigEmpty = Record<string, never>;"]);
  });

  it("honors an explicit indent for a nested interface", () => {
    expect(
      renderInterface(
        {
          name: "Inner",
          kind: "interface",
          members: [{ name: "flag", tag: "bool", optional: false, nullable: false }],
        },
        VOCAB,
        "    ",
      ),
    ).toEqual(["    interface Inner {", "      flag: boolean;", "    }"]);
  });
});

describe("renderDeclaration", () => {
  it("renders a type alias with its doc block", () => {
    expect(
      renderDeclaration(
        { name: "Mode", kind: "type", type: '"a" | "b"', doc: "Mode alias." },
        VOCAB,
      ),
    ).toEqual(["/** Mode alias. */", 'type Mode = "a" | "b";']);
  });

  it("delegates an interface declaration to renderInterface", () => {
    expect(
      renderDeclaration(
        {
          name: "Demo",
          kind: "interface",
          members: [{ name: "flag", tag: "bool", optional: false, nullable: false }],
        },
        VOCAB,
      ),
    ).toEqual(["interface Demo {", "  flag: boolean;", "}"]);
  });
});

describe("renderSchemaIr", () => {
  it("renders a small synthetic dump to the exact expected TS text", () => {
    const ir = buildSchemaIr(syntheticSchema, TEST_FP, VOCAB);
    const expected = [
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
      'import type { ControlPosition } from "leaflet";',
      "",
      'const SCHEMA_FINGERPRINT = "bbbbbbbbbbbb";',
      "",
      "type RowData = { id: string }[];",
      "",
      "interface ConfigCommon {",
      "  name: string;",
      "  position?: ControlPosition;",
      "}",
      "",
      "interface ConfigDemo extends ConfigCommon {",
      '  mode: "a" | "b"; // short',
      `  /** ${LONG_NOTE} */`,
      "  count?: number | null;",
      "  rows?: RowData;",
      "}",
      "",
      "type ConfigEmpty = Record<string, never>;",
      "",
      "/** Flat CONFIG type for all controls. All fields optional except `name`. */",
      "interface ComponentConfig {",
      "  name: string;",
      "  position?: ControlPosition;",
      '  mode?: "a" | "b"; // short',
      `  /** ${LONG_NOTE} */`,
      "  count?: number | null;",
      "  rows?: RowData;",
      "  /** Escape hatch for truly dynamic keys not in the schema. */",
      "  [key: string]: unknown;",
      "}",
      "",
      "export type { RowData, ConfigCommon, ConfigDemo, ConfigEmpty, ComponentConfig };",
      "",
      "export { SCHEMA_FINGERPRINT };",
      "",
    ].join("\n");
    expect(renderSchemaIr(ir, VOCAB)).toBe(expected);
  });

  it("is deterministic across calls", () => {
    const ir = buildSchemaIr(syntheticSchema, TEST_FP, VOCAB);
    expect(renderSchemaIr(ir, VOCAB)).toBe(renderSchemaIr(ir, VOCAB));
  });
});
