import { describe, expect, it } from "vitest";
import { LayerIntentStore } from "#control/LayerControl/domain/index.js";
import type { LayerUI } from "#control/LayerControl/ui/index.js";
import { LIVE, getIntent, setIntent } from "#control/LayerControl/ui/intent.js";

const ui = (): LayerUI =>
  ({ intentStore: new LayerIntentStore() }) as unknown as LayerUI;

describe("LayerIntent helpers", () => {
  it("setIntent writes one dimension and getIntent reads it back", () => {
    const u = ui();
    setIntent(u, "a", "visible", false);
    setIntent(u, "a", "opacity", 0.5);
    setIntent(u, "a", "zoomRange", [3, 12]);
    setIntent(u, "a", "name", "Renamed");
    expect(getIntent(u, "a", "visible")).toBe(false);
    expect(getIntent(u, "a", "opacity")).toBe(0.5);
    expect(getIntent(u, "a", "zoomRange")).toEqual([3, 12]);
    expect(getIntent(u, "a", "name")).toBe("Renamed");
  });

  it("setIntent writes through an always-present LayerIntentStore", () => {
    const u = ui();
    setIntent(u, "a", "fillColor", "#ff0000");
    expect(getIntent(u, "a", "fillColor")).toBe("#ff0000");
  });

  it("clearValue drops one dimension and collapses an empty record", () => {
    const u = ui();
    setIntent(u, "a", "fillColor", "#123456");
    setIntent(u, "a", "fillOpacity", 0.25);
    u.intentStore.clearValue("a", "fillColor");
    expect(getIntent(u, "a", "fillColor")).toBeUndefined();
    expect(getIntent(u, "a", "fillOpacity")).toBe(0.25);
    u.intentStore.clearValue("a", "fillOpacity");
    expect(u.intentStore.dumpIntents().a).toBeUndefined();
  });

  it("clearValue is a no-op when the id has no record", () => {
    const u = ui();
    u.intentStore.clearValue("ghost", "opacity");
    expect(u.intentStore.dumpIntents()).toEqual({});
  });

  it("LIVE distinguishes typed presence from absence", () => {
    const u = ui();
    setIntent(u, "a", "visible", true);
    setIntent(u, "a", "fillColor", "#abcdef");
    setIntent(u, "a", "borderWeight", 0);
    setIntent(u, "a", "zoomRange", [0, 18]);
    setIntent(u, "a", "name", "N");
    setIntent(u, "a", "label", {
      is_shown: false,
      field: "count",
      format: "auto",
      color: "#111",
      size: 11,
      is_collision_avoided: true,
    });
    expect(LIVE.visible(getIntent(u, "a", "visible"))).toBe(true);
    expect(LIVE.fillColor(getIntent(u, "a", "fillColor"))).toBe(true);
    expect(LIVE.borderWeight(getIntent(u, "a", "borderWeight"))).toBe(true); // 0 is a live value
    expect(LIVE.zoomRange(getIntent(u, "a", "zoomRange"))).toBe(true);
    expect(LIVE.name(getIntent(u, "a", "name"))).toBe(true);
    expect(LIVE.label(getIntent(u, "a", "label"))).toBe(true);
    expect(LIVE.opacity(getIntent(u, "a", "opacity"))).toBe(false);
    expect(LIVE.visible(getIntent(u, "b", "visible"))).toBe(false);
    expect(LIVE.fillOpacity(getIntent(u, "a", "fillOpacity"))).toBe(false);
    expect(LIVE.borderColor(getIntent(u, "a", "borderColor"))).toBe(false);
    expect(LIVE.borderWeight(getIntent(u, "a", "borderWeight"))).toBe(true);
  });

  it("seedValues fills a whole dimension from a record", () => {
    const u = ui();
    u.intentStore.seedValues("visible", { a: false, b: true });
    expect(getIntent(u, "a", "visible")).toBe(false);
    expect(getIntent(u, "b", "visible")).toBe(true);
  });
});
