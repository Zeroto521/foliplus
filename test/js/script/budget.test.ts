// test/js/script/budget — the loader returns the one budget table, frozen.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { BUDGETS } from "#script/budget.mjs";

const table = JSON.parse(readFileSync(resolve("script/budget.json"), "utf8")) as Record<
  string,
  unknown
>;

describe("budgets loader", () => {
  it("returns exactly the JSON table", () => {
    expect(BUDGETS).toEqual(table);
  });

  it("deep-freezes the table so a consumer cannot mutate it", () => {
    expect(Object.isFrozen(BUDGETS)).toBe(true);
    expect(Object.isFrozen(BUDGETS.bundle)).toBe(true);
    expect(Object.isFrozen(BUDGETS.bundle.fuse)).toBe(true);
    expect(Object.isFrozen(BUDGETS.bundle.fuse.caps)).toBe(true);
    expect(Object.isFrozen(BUDGETS.perf)).toBe(true);
    expect(Object.isFrozen(BUDGETS.perf.collision)).toBe(true);
    expect(Object.isFrozen(BUDGETS.perf.reads)).toBe(true);
  });
});
