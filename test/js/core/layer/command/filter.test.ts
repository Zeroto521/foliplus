// test/js/core/layer/command/filter — pure condition commands over OrderDoc.filters.
import { describe, expect, it } from "vitest";
import {
  FILTER_SOURCE,
  clearFilterCondition,
  clearFilterConditions,
  filterNamespaceOf,
  isFilterConditionOwned,
  readFilterIntent,
  writeFilterCondition,
} from "#core/layer/index.js";

const atom = { kind: "atom", field: "mag", op: "eq", value: 1 } as const;
type RecordShape = Parameters<typeof writeFilterCondition>[0];

describe("filter condition commands", () => {
  it("clears every owned slot for one layer without mutating the record", () => {
    const before: RecordShape = {
      a: { generic: { touched: true, value: atom } },
      b: { generic: { touched: true, value: atom } },
    };
    const after = clearFilterConditions(before, "a");
    expect(after).toEqual({ b: before.b });
    expect(before.a).toEqual({ generic: { touched: true, value: atom } });
    expect(clearFilterConditions(before, "missing")).toBe(before);
    expect(clearFilterConditions(undefined, "a")).toBeUndefined();
  });

  it("writes one owned slot immutably, without touching other layers or sources", () => {
    const before: RecordShape = {
      other: { generic: { touched: true, value: atom } },
      a: { [FILTER_SOURCE.MEASURE]: { touched: true, value: atom } },
    };
    const next = writeFilterCondition(before, "a", FILTER_SOURCE.GENERIC, atom);
    expect(before.a).not.toHaveProperty(FILTER_SOURCE.GENERIC);
    expect(next.a).toEqual({
      [FILTER_SOURCE.MEASURE]: { touched: true, value: atom },
      [FILTER_SOURCE.GENERIC]: { touched: true, value: atom },
    });
    expect(next.other).toEqual(before.other);
  });

  it("encodes an explicit clear as an owned null tombstone, never a missing key", () => {
    const next = writeFilterCondition(
      undefined,
      "dormant",
      FILTER_SOURCE.GENERIC,
      undefined,
    );
    expect(next).toEqual({
      dormant: { generic: { touched: true, value: null } },
    });
    expect(isFilterConditionOwned(next, "dormant", FILTER_SOURCE.GENERIC)).toBe(true);
    expect(
      readFilterIntent(next, "dormant", filterNamespaceOf(FILTER_SOURCE.GENERIC))
        ?.value,
    ).toBeNull();
  });

  it("namespaces a dynamic source and keeps two sources on one layer separate", () => {
    const first = writeFilterCondition(undefined, "a", "points", atom);
    const both = writeFilterCondition(first, "a", "cells", atom);
    expect(Object.keys(both.a!)).toEqual(["heatmap:points", "heatmap:cells"]);
    expect(readFilterIntent(both, "a", filterNamespaceOf("points"))?.value).toEqual(
      atom,
    );
    expect(readFilterIntent(both, "a", filterNamespaceOf("cells"))?.value).toEqual(
      atom,
    );
  });

  it("reports an absent slot as unowned, and clear removes only that slot", () => {
    const original = writeFilterCondition(undefined, "a", FILTER_SOURCE.GENERIC, atom);
    expect(isFilterConditionOwned(original, "a", FILTER_SOURCE.MEASURE)).toBe(false);
    expect(
      readFilterIntent(original, "a", filterNamespaceOf(FILTER_SOURCE.MEASURE))?.value,
    ).toBeUndefined();
    const cleared = clearFilterCondition(original, "a", FILTER_SOURCE.GENERIC);
    expect(cleared).toEqual({});
    expect(original.a).toHaveProperty(FILTER_SOURCE.GENERIC);
  });
});
