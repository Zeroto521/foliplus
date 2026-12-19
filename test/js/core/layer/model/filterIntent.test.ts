// core/layer/model/filters — pure filter-intent storage on the order document.
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  FILTER_SOURCE,
  type FilterValue,
  type ResolvedFilterIntent,
  filterNamespaceOf,
  isBuiltinFilterSource,
  parseFilterState,
  projectFilterSlots,
  readFilterIntent,
  resetFilterIntent,
  resolveFilterIntent,
  setFilterIntent,
} from "#core/layer/index.js";

const ATOM = { kind: "atom", field: "v", op: "between", range: [1, 2] } as const;
const OTHER = { kind: "atom", field: "w", op: "eq", value: 3 } as const;

describe("filter namespace", () => {
  it("uses FILTER_SOURCE names for built-in slots", () => {
    expect(filterNamespaceOf(FILTER_SOURCE.GENERIC)).toBe(FILTER_SOURCE.GENERIC);
    expect(filterNamespaceOf(FILTER_SOURCE.MEASURE)).toBe(FILTER_SOURCE.MEASURE);
  });
  it("namespaces dynamic sources under one neutral prefix", () => {
    expect(filterNamespaceOf("points")).toBe("dynamic:points");
  });
  it("round-trips every dynamic source through the neutral prefix", () => {
    // The reverse mapping strips exactly one prefix, so any name (even one
    // that already contains the prefix or a colon) comes back unchanged.
    for (const name of ["points", "a:b", "dynamic:x"]) {
      const ns = filterNamespaceOf(name);
      expect(ns.startsWith("dynamic:")).toBe(true);
      expect(ns.slice("dynamic:".length)).toBe(name);
    }
    // Built-in names are the reserved exception: they are not prefixed, which
    // is why a dynamic source may not reuse them.
    expect(isBuiltinFilterSource("measure")).toBe(true);
    expect(isBuiltinFilterSource("points")).toBe(false);
  });
  it("decodes any owner prefix without knowing the control", () => {
    // The read path can see a record before its control mounts, so the prefix
    // is an opaque segment rather than one hard-coded owner name.
    expect(
      Object.keys(
        projectFilterSlots({
          "other:points": { value: null, owned: true },
          "dynamic:cells": { value: null, owned: true },
        }),
      ),
    ).toEqual(["points", "cells"]);
  });
});

describe("filter intent writes", () => {
  it("sets one slot without mutating the input", () => {
    const before = { a: { generic: { touched: true as const, value: ATOM } } };
    const after = setFilterIntent(before, "a", "generic", OTHER);
    expect(after.a.generic.value).toEqual(OTHER);
    expect(before.a.generic.value).toEqual(ATOM);
  });
  it("writes a tombstone, not an absence", () => {
    const next = setFilterIntent(undefined, "a", "generic", null);
    expect(readFilterIntent(next, "a", "generic")).toEqual({
      touched: true,
      value: null,
    });
  });
  it("reset deletes the slot and prunes an empty layer", () => {
    const one = setFilterIntent(undefined, "a", "generic", ATOM);
    expect(resetFilterIntent(one, "a", "generic")).toEqual({});
  });
  it("reset leaves sibling sources intact", () => {
    const both = setFilterIntent(
      setFilterIntent(undefined, "a", "generic", ATOM),
      "a",
      "dynamic:pts",
      OTHER,
    );
    expect(resetFilterIntent(both, "a", "generic").a["dynamic:pts"].value).toEqual(
      OTHER,
    );
  });
  it("reset is a no-op for an absent slot", () => {
    expect(resetFilterIntent(undefined, "a", "generic")).toEqual({});
  });
});

describe("filter intent reads", () => {
  it("falls back to the declaration when no user intent exists", () => {
    expect(resolveFilterIntent(undefined, "a", "generic", ATOM)).toEqual({
      value: ATOM,
      source: "declared",
    });
  });
  it("a tombstone wins over the declaration", () => {
    const next = setFilterIntent(undefined, "a", "generic", null);
    expect(resolveFilterIntent(next, "a", "generic", ATOM)).toEqual({
      value: null,
      source: "intent",
    });
  });
  it("a committed value wins over the declaration", () => {
    const next = setFilterIntent(undefined, "a", "generic", OTHER);
    expect(resolveFilterIntent(next, "a", "generic", ATOM)).toEqual({
      value: OTHER,
      source: "intent",
    });
  });
  it("returns no value when neither intent nor declaration exists", () => {
    expect(resolveFilterIntent(undefined, "a", "generic", undefined)).toEqual({
      value: undefined,
      source: "declared",
    });
  });
  it("names the resolved slot type on the public barrel", () => {
    // A consumer that stores the resolved slot (value + source) must be able to
    // name the type it holds instead of inlining an anonymous mirror. The
    // assignment is the type-level half: it fails to compile if the barrel
    // stops exporting ResolvedFilterIntent.
    const resolved: ResolvedFilterIntent = resolveFilterIntent(
      undefined,
      "a",
      "generic",
      ATOM,
    );
    expect(resolved).toEqual({ value: ATOM, source: "declared" });
  });
  it("pins the resolved slot shape at the type level", () => {
    // Shape, not existence: exact type equality fails when a field is deleted,
    // renamed or re-typed (a mere assignability check would stay green for a
    // widened `source` or a dropped `value` field).
    expectTypeOf<ResolvedFilterIntent>().toEqualTypeOf<{
      readonly value: FilterValue | undefined;
      readonly source: "intent" | "declared";
    }>();
  });
});

describe("filter source projection", () => {
  it("projects each stored namespace as its own source, never merged", () => {
    const state = {
      generic: { value: ATOM, owned: true as const },
      "dynamic:points": { value: OTHER, owned: true as const },
    };
    expect(projectFilterSlots(state)).toEqual({
      generic: { value: ATOM, owned: true },
      points: { value: OTHER, owned: true },
    });
  });
  it("projects an absent record as no sources", () => {
    expect(projectFilterSlots(undefined)).toEqual({});
  });
});

describe("filter state parse", () => {
  it("keeps owned slots with a value key, including an explicit clear", () => {
    expect(
      parseFilterState({
        generic: { value: ATOM, owned: true },
        "dynamic:points": { value: null, owned: true },
      }),
    ).toEqual({
      generic: { value: ATOM, owned: true },
      "dynamic:points": { value: null, owned: true },
    });
  });

  it("rejects a raw value that is not a plain record", () => {
    for (const raw of [undefined, null, 7, "x", [ATOM]]) {
      expect(parseFilterState(raw), JSON.stringify(raw)).toBeUndefined();
    }
  });

  it("drops each invalid slot alone and answers undefined when none survive", () => {
    expect(
      parseFilterState({
        "": { value: ATOM, owned: true }, // empty namespace
        notRecord: 5, // the slot is not a record
        notOwned: { value: ATOM, owned: false }, // ownership gate
        missingValue: { owned: true }, // no value key at all
        primitiveValue: { value: "x", owned: true }, // value must be null or a record
        arrayValue: { value: [1], owned: true }, // arrays are not records
      }),
    ).toBeUndefined();
  });

  it("keeps a valid slot beside invalid ones", () => {
    expect(
      parseFilterState({
        good: { value: null, owned: true },
        bad: { value: 7, owned: true },
      }),
    ).toEqual({ good: { value: null, owned: true } });
  });
});
