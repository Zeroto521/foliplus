// test/js/script/build/config-schema-vocab.fixture.ts — tag-vocabulary fixtures shared by the config-schema emitter tests
/**
 * Tag-vocabulary fixtures for the config-schema emitter tests, mirroring the
 * Python single source (`foliplus/_config_schema/tag.py`'s ShapeTag members,
 * FOREIGN_TAGS and IMPORTS). `SHAPE_TAG_RENDERS` is what the dump's
 * `tags.renders` carries; `RENDERS` is the table readVocab hands the renderer
 * (foreign tags folded in as themselves); `TAG_SECTION` is the dump's `tags`
 * section. Kept in one place so both test files exercise the same tables.
 */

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

const SHAPE_TAG_RENDERS = {
  ...SHAPE_PRIMITIVES,
  any: "unknown",
  object: "Record<string, unknown>",
  object_string: "Record<string, string>",
  object_nested: "Record<string, Record<string, string>>",
  array_unknown: "unknown[]",
};

const FOREIGN_TAGS = ["ControlPosition", "NormalizerSpec", "string | CustomProvider"];

const IMPORTS_TABLE = {
  ControlPosition: "leaflet",
  CustomProvider: "#core/geocode/index.js",
  NormalizerSpec: "#core/geocode/index.js",
};

const RENDERS = {
  ...SHAPE_TAG_RENDERS,
  ...Object.fromEntries(FOREIGN_TAGS.map(t => [t, t])),
};

const VOCAB = {
  shapePrimitives: SHAPE_PRIMITIVES,
  renders: RENDERS,
  imports: Object.entries(IMPORTS_TABLE).map(([name, from]) => ({ name, from })),
};

const TAG_SECTION = {
  shapePrimitives: SHAPE_PRIMITIVES,
  renders: SHAPE_TAG_RENDERS,
  foreignTags: FOREIGN_TAGS,
  imports: IMPORTS_TABLE,
};

export {
  FOREIGN_TAGS,
  IMPORTS_TABLE,
  RENDERS,
  SHAPE_PRIMITIVES,
  SHAPE_TAG_RENDERS,
  TAG_SECTION,
  VOCAB,
};
