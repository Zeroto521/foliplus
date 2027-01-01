// test/js/script/build/emit-config-schema.vocab.test.ts — the emitter consumes
// the tag vocabulary from the dump's tags section, with no JS-side mirror of
// the Python ShapeTag / FOREIGN_TAGS / IMPORTS tables.
import { FOREIGN_TAGS, RENDERS, TAG_SECTION } from "./config-schema-vocab.fixture.js";
import { describe, expect, it } from "vitest";
import { buildConfigSchema, readVocab } from "#script/build/emit-config-schema.mjs";

const SLOW = 30000;
const TEST_FP = "aaaaaaaaaaaa";

describe("readVocab — the dump's tags section consumption", () => {
  it("extracts shapePrimitives, renders and imports from a dump carrying the tags section", () => {
    const vocab = readVocab({ tags: TAG_SECTION });
    expect(vocab.shapePrimitives).toBe(TAG_SECTION.shapePrimitives);
    expect(vocab.renders).toEqual(RENDERS);
    expect(vocab.imports).toEqual([
      { name: "ControlPosition", from: "leaflet" },
      { name: "CustomProvider", from: "#core/geocode/index.js" },
      { name: "NormalizerSpec", from: "#core/geocode/index.js" },
    ]);
  });

  it("folds foreign tags into the render table as themselves", () => {
    const vocab = readVocab({
      tags: { ...TAG_SECTION, foreignTags: [...FOREIGN_TAGS, "CustomForeign"] },
    });
    expect(vocab.renders.CustomForeign).toBe("CustomForeign");
    expect(vocab.renders.ControlPosition).toBe("ControlPosition");
    expect(vocab.renders["string | CustomProvider"]).toBe("string | CustomProvider");
  });

  it("RED: a dump without a tags section is rejected loudly", () => {
    expect(() => readVocab({ common: {}, controls: {} })).toThrow(
      /tags\.shapePrimitives/,
    );
  });

  it("RED: a non-string leaf render is rejected loudly", () => {
    expect(() =>
      readVocab({ tags: { ...TAG_SECTION, shapePrimitives: { string: 42 } } }),
    ).toThrow(/expected a TS render string/);
  });

  it("RED: a dump without tags.renders is rejected loudly", () => {
    const { renders: _omitted, ...tags } = TAG_SECTION;
    expect(() => readVocab({ tags })).toThrow(/tags\.renders/);
  });

  it("RED: a non-string tag render is rejected loudly", () => {
    expect(() =>
      readVocab({
        tags: { ...TAG_SECTION, renders: { ...TAG_SECTION.renders, bool: 42 } },
      }),
    ).toThrow(/tags\.renders\[bool\] is number, expected a TS render string/);
  });

  it("RED: a dump without tags.imports is rejected loudly", () => {
    const { imports: _omitted, ...tags } = TAG_SECTION;
    expect(() => readVocab({ tags })).toThrow(/tags\.imports/);
  });

  it("RED: a non-string import specifier is rejected loudly", () => {
    expect(() =>
      readVocab({
        tags: {
          ...TAG_SECTION,
          imports: { ...TAG_SECTION.imports, ControlPosition: 42 },
        },
      }),
    ).toThrow(
      /tags\.imports\[ControlPosition\] is number, expected a module specifier string/,
    );
  });

  it("RED: a dump without tags.foreignTags is rejected loudly", () => {
    const { foreignTags: _omitted, ...tags } = TAG_SECTION;
    expect(() => readVocab({ tags })).toThrow(/tags\.foreignTags/);
  });

  it("RED: a non-string foreign tag is rejected loudly", () => {
    expect(() => readVocab({ tags: { ...TAG_SECTION, foreignTags: [42] } })).toThrow(
      /tags\.foreignTags/,
    );
  });

  it("RED: a shape leaf missing from the render tables is rejected loudly", () => {
    // shapePrimitives and renders are two views of one vocabulary; a leaf
    // named in one table only would let the shape renderer and the field
    // renderer disagree about a tag. The dump's own tables always pass (they
    // are derived from the same ShapeTag members), so this only fires on a
    // hand-edited or half-merged dump.
    const { bool: _omitted, ...renders } = TAG_SECTION.renders;
    expect(() => readVocab({ tags: { ...TAG_SECTION, renders } })).toThrow(
      /tags\.shapePrimitives\[bool\] has no matching entry/,
    );
  });

  it("RED: a shape leaf whose render disagrees with renders is rejected loudly", () => {
    expect(() =>
      readVocab({
        tags: {
          ...TAG_SECTION,
          shapePrimitives: { ...TAG_SECTION.shapePrimitives, bool: "Boolean" },
        },
      }),
    ).toThrow(
      /tags\.shapePrimitives\[bool\] renders to "Boolean" but the tag render table maps bool to "boolean"/,
    );
  });
});

describe("the emitter reads renders and imports from the dump, not a JS constant", () => {
  const dump = (tags: object) => ({
    version: 1,
    tags,
    common: {
      flag: { ts: "bool", optional: false, nullable: false, dynamic: false },
      position: {
        ts: "ControlPosition",
        optional: true,
        nullable: false,
        dynamic: false,
      },
    },
    controls: {},
  });

  it(
    "renders a FieldSpec tag through the dump's renders table",
    async () => {
      const text = await buildConfigSchema(
        dump(TAG_SECTION),
        TEST_FP,
        readVocab({ tags: TAG_SECTION }),
      );
      expect(text).toContain("flag: boolean;");
      expect(text).toContain("position?: ControlPosition;");
      expect(text).toContain('import type { ControlPosition } from "leaflet";');
    },
    SLOW,
  );

  it(
    "RED: a changed render in the dump reaches the output instead of a JS constant",
    async () => {
      // Both views of the tag change together: the dump's tables are checked
      // against each other by readVocab, so a render that differs between
      // shapePrimitives and renders is rejected as inconsistent.
      const tags = {
        ...TAG_SECTION,
        renders: { ...TAG_SECTION.renders, bool: "CustomBool" },
        shapePrimitives: { ...TAG_SECTION.shapePrimitives, bool: "CustomBool" },
      };
      const text = await buildConfigSchema(dump(tags), TEST_FP, readVocab({ tags }));
      expect(text).toContain("flag: CustomBool;");
      expect(text).not.toContain("flag: boolean;");
    },
    SLOW,
  );

  it(
    "RED: a changed import specifier in the dump reaches the output",
    async () => {
      const tags = {
        ...TAG_SECTION,
        imports: { ...TAG_SECTION.imports, ControlPosition: "#custom/position.js" },
      };
      const text = await buildConfigSchema(dump(tags), TEST_FP, readVocab({ tags }));
      expect(text).toContain(
        'import type { ControlPosition } from "#custom/position.js";',
      );
    },
    SLOW,
  );
});
