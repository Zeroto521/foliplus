// test/js/core/layer/filterPredicate — compiled predicate equivalence matrix.
//
// The interpreter is the oracle. Every AST shape that can reach the generic
// filter is compiled once and compared against matchesValues on a generated
// bag corpus that includes missing fields, non-numeric values, NaN and ±Infinity.
import { describe, expect, it } from "vitest";
import {
  type FilterExpr,
  compileFilter,
  matchesValues,
} from "#core/layer/index.js";

const cases: ReadonlyArray<readonly [string, FilterExpr]> = [
  ["between", { kind: "atom", field: "v", op: "between", range: [100, 900] }],
  ["eq", { kind: "atom", field: "v", op: "eq", value: 42 }],
  ["ne", { kind: "atom", field: "v", op: "ne", value: 42 }],
  ["in", { kind: "atom", field: "v", op: "in", values: [3, 77, 1911] }],
  ["enum", { kind: "enum", field: "status", values: ["a", "c"] }],
  ["empty enum", { kind: "enum", field: "status", values: [] }],
  ["empty and", { kind: "and", children: [] }],
  ["empty or", { kind: "or", children: [] }],
  [
    "nested and/or",
    {
      kind: "and",
      children: [
        { kind: "atom", field: "v", op: "between", range: [0, 1500] },
        {
          kind: "or",
          children: [
            { kind: "enum", field: "status", values: ["a"] },
            { kind: "atom", field: "v", op: "eq", value: 1234 },
          ],
        },
      ],
    },
  ],
  ["missing field", { kind: "atom", field: "absent", op: "eq", value: 0 }],
  ["boolean bag on enum", { kind: "enum", field: "flag", values: ["true"] }],
  ["string bag on atom", { kind: "atom", field: "status", op: "eq", value: 1 }],
];

const bags = (() => {
  const out: Array<Record<string, unknown>> = [
    {},
    { v: NaN },
    { v: Infinity },
    { v: -Infinity },
    { v: "7" },
  ];
  for (let i = 0; i < 12000; i += 1) {
    out.push({
      v: i % 13 === 0 ? NaN : i % 17 === 0 ? Infinity : i % 2000,
      status: i % 3 === 0 ? "a" : i % 3 === 1 ? "b" : "c",
      flag: i % 2 === 0,
    });
  }
  return out;
})();

describe("compiled filter predicate", () => {
  it.each(cases)("is equivalent to matchesValues for %s", (_name, expr) => {
    const predicate = compileFilter(expr);
    for (const bag of bags) {
      expect(predicate(bag)).toBe(matchesValues(bag, expr));
    }
  });

  it("treats an absent filter as a constant true", () => {
    expect(compileFilter(undefined)({})).toBe(true);
  });
});
