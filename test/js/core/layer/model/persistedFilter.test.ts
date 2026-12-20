// test/js/core/layer/model/persistedFilter — the persisted filter AST schema gate.
import { describe, expect, it } from "vitest";
import { parsePersistedFilter } from "#core/layer/index.js";

describe("parsePersistedFilter", () => {
  it("accepts every atom op and rejects malformed payloads", () => {
    expect(
      parsePersistedFilter({ kind: "atom", field: "c", op: "between", range: [1, 2] }),
    ).toEqual({
      kind: "atom",
      field: "c",
      op: "between",
      range: [1, 2],
    });
    expect(
      parsePersistedFilter({ kind: "atom", field: "c", op: "eq", value: 2 }),
    ).toEqual({
      kind: "atom",
      field: "c",
      op: "eq",
      value: 2,
    });
    expect(
      parsePersistedFilter({ kind: "atom", field: "c", op: "ne", value: 2 }),
    ).toEqual({
      kind: "atom",
      field: "c",
      op: "ne",
      value: 2,
    });
    expect(
      parsePersistedFilter({ kind: "atom", field: "c", op: "in", values: [1, 2] }),
    ).toEqual({
      kind: "atom",
      field: "c",
      op: "in",
      values: [1, 2],
    });
    for (const bad of [
      null,
      5,
      [],
      { kind: "atom" },
      { kind: "atom", field: "", op: "eq", value: 1 },
      { kind: "atom", field: "c", op: "nope" },
      { kind: "atom", field: "c", op: "between", range: [1] },
      { kind: "atom", field: "c", op: "between", range: [2, 1] },
      { kind: "atom", field: "c", op: "between", range: ["1", 2] },
      { kind: "atom", field: "c", op: "eq" },
      { kind: "atom", field: "c", op: "in" },
      { kind: "atom", field: "c", op: "in", values: [] },
      { kind: "atom", field: "c", op: "in", values: ["1"] },
      { kind: "nope" },
    ]) {
      expect(parsePersistedFilter(bad)).toBeUndefined();
    }
  });

  it("rebuilds and/or trees and rejects one with any malformed child", () => {
    const child = { kind: "atom", field: "c", op: "eq", value: 1 };
    // A malformed child rejects the whole node: keeping the valid sibling would
    // apply half of the saved tree (an AND would silently widen).
    expect(
      parsePersistedFilter({ kind: "and", children: [child, { kind: "bad" }] }),
    ).toBeUndefined();
    expect(
      parsePersistedFilter({ kind: "or", children: [{ kind: "bad" }, child] }),
    ).toBeUndefined();
    expect(
      parsePersistedFilter({
        kind: "and",
        children: [child, { kind: "or", children: [child, { kind: "bad" }] }],
      }),
    ).toBeUndefined();
    expect(parsePersistedFilter({ kind: "or", children: [child, child] })).toEqual({
      kind: "or",
      children: [child, child],
    });
    expect(parsePersistedFilter({ kind: "and", children: [] })).toBeUndefined();
    expect(parsePersistedFilter({ kind: "and", children: [42] })).toBeUndefined();
    expect(parsePersistedFilter({ kind: "or" })).toBeUndefined();
  });
});

describe("parsePersistedFilter enum", () => {
  it("accepts an enum node and dedupes its values", () => {
    expect(
      parsePersistedFilter({
        kind: "enum",
        field: "type",
        values: ["distance", "distance", "circle"],
      }),
    ).toEqual({ kind: "enum", field: "type", values: ["distance", "circle"] });
  });

  it("rejects malformed enum nodes as no filter", () => {
    for (const bad of [
      { kind: "enum", field: "", values: ["a"] },
      { kind: "enum", field: "type" },
      { kind: "enum", field: "type", values: [] },
      { kind: "enum", field: "type", values: [1] },
      { kind: "enum", field: "type", values: [""] },
      { kind: "enum", field: "type", values: "a" },
    ]) {
      expect(parsePersistedFilter(bad)).toBeUndefined();
    }
  });

  it("round-trips an enum node through the shared parser", () => {
    const node = { kind: "enum", field: "type", values: ["distance", "circle"] };
    expect(JSON.stringify(parsePersistedFilter(node))).toBe(JSON.stringify(node));
  });

  it("parses a legacy numeric atom byte-identically to the pre-enum schema", () => {
    const legacy = { kind: "atom", field: "c", op: "between", range: [1.5, 2] };
    expect(JSON.stringify(parsePersistedFilter(legacy))).toBe(
      '{"kind":"atom","field":"c","op":"between","range":[1.5,2]}',
    );
  });

  it("keeps and/or trees containing enum children", () => {
    const child = { kind: "enum", field: "type", values: ["circle"] };
    expect(parsePersistedFilter({ kind: "and", children: [child] })).toEqual(child);
  });

  it("round-trips a legal nested tree", () => {
    const tree = {
      kind: "and",
      children: [
        { kind: "enum", field: "type", values: ["circle", "marker"] },
        {
          kind: "or",
          children: [
            { kind: "atom", field: "c", op: "between", range: [1.5, 2] },
            { kind: "enum", field: "type", values: ["distance"] },
          ],
        },
      ],
    };
    expect(JSON.stringify(parsePersistedFilter(tree))).toBe(JSON.stringify(tree));
  });

  it("unwraps a single-child or", () => {
    const child = { kind: "enum", field: "type", values: ["circle"] };
    expect(parsePersistedFilter({ kind: "or", children: [child] })).toEqual(child);
  });
});
