import { describe, expect, it } from "vitest";
import { readonlyMapOf } from "#core/layer/index.js";

describe("readonlyMapOf", () => {
  it("reads the live map through one stable facade", () => {
    const map = new Map([["a", 1]]);
    const view = readonlyMapOf(map);
    expect(view.get("a")).toBe(1);
    expect(view.has("b")).toBe(false);
    expect(view.size).toBe(1);
    expect([...view.keys()]).toEqual(["a"]);
    expect([...view.values()]).toEqual([1]);
    expect([...view.entries()]).toEqual([["a", 1]]);
    expect([...view]).toEqual([["a", 1]]);
    const seen: string[] = [];
    view.forEach((value, key) => seen.push(`${key}=${value}`));
    expect(seen).toEqual(["a=1"]);

    // The view is live: the owner's later writes are visible, the view owns none.
    map.set("b", 2);
    expect(view.size).toBe(2);
    expect(view.get("b")).toBe(2);
  });

  it("has no write methods", () => {
    const view = readonlyMapOf(new Map<string, number>());
    const asRecord = view as unknown as Record<string, unknown>;
    for (const write of ["set", "delete", "clear"]) {
      expect(asRecord[write]).toBeUndefined();
    }
  });
});
