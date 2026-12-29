// test/js/guard/intent-axis-typed-read.test — the intent-axis typed readers
// are the single narrowing for string/number intent dimensions.
import { asDouble } from "../fixture.js";
import { describe, expect, it } from "vitest";
import type { LayerIntent } from "#core/layer/index.js";
import { LayerIntentStore } from "#control/LayerControl/domain/layerIntentStore.js";

const WRONG_TYPED: readonly unknown[] = [
  undefined,
  null,
  true,
  false,
  {},
  { color: "#fff" },
  [],
  [1, 2],
];

describe("LayerIntentStore typed intent-axis readers", () => {
  it("stays non-vacuous over the real store rows", () => {
    const store = new LayerIntentStore();
    store.setRaw("empty", "iconColor", "#ff0000");
    store.setRaw("empty", "iconColorOpacity", 0);
    expect(store.ids()).toContain("empty");
    expect(store.getString("empty", "iconColor")).toBe("#ff0000");
    expect(store.getNumber("empty", "iconColorOpacity")).toBe(0);
  });

  it("returns string/number values verbatim, explicit 0 included", () => {
    const store = new LayerIntentStore();
    store.setRaw("l1", "markerColor", "#38aadd");
    store.setRaw("l1", "markerColorOpacity", 0);
    store.setRaw("l1", "name", "");
    expect(store.getString("l1", "markerColor")).toBe("#38aadd");
    expect(store.getNumber("l1", "markerColorOpacity")).toBe(0);
    expect(store.getString("l1", "name")).toBe("");
  });

  it("rejects undefined/null/boolean/object/array on both axes", () => {
    const store = new LayerIntentStore();
    for (const bad of WRONG_TYPED) {
      store.replaceIntents(
        asDouble<Record<string, LayerIntent>>({
          bad: { iconColor: bad, iconColorOpacity: bad },
        }),
      );
      expect(store.getString("bad", "iconColor")).toBeUndefined();
      expect(store.getNumber("bad", "iconColorOpacity")).toBeUndefined();
    }
  });

  it("reads absent rows and absent keys as undefined", () => {
    const store = new LayerIntentStore();
    expect(store.getString("missing", "iconColor")).toBeUndefined();
    expect(store.getNumber("missing", "opacity")).toBeUndefined();
    store.setRaw("l1", "iconColor", "#fff");
    expect(store.getNumber("l1", "opacity")).toBeUndefined();
  });

  it("keeps snapshot/value axes consistent through setRaw", () => {
    const store = new LayerIntentStore();
    store.setRaw("l1", "iconColorOpacity", 40);
    // snapshot presence (either axis set) vs value segment: only the set
    // axis is defined, the other stays undefined — never a default of 100.
    expect(store.getString("l1", "iconColor")).toBeUndefined();
    expect(store.getNumber("l1", "iconColorOpacity")).toBe(40);
    store.setRaw("l1", "iconColor", "red");
    expect(store.getString("l1", "iconColor")).toBe("red");
    expect(store.getNumber("l1", "iconColorOpacity")).toBe(40);
  });
});
