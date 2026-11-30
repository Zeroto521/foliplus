import { describe, expect, it, vi } from "vitest";
import { isolatePanelElement } from "#core/leaflet/index.js";

describe("panelIsolation", () => {
  it("hands the whole shell to Leaflet gesture isolation", () => {
    const on = vi.fn();
    const off = vi.fn();
    const prev = window.L.DomEvent;
    window.L.DomEvent = {
      ...prev,
      disableClickPropagation: on,
      disableScrollPropagation: off,
    };
    try {
      const el = document.createElement("div");
      isolatePanelElement(el);
      expect(on).toHaveBeenCalledWith(el);
      expect(off).toHaveBeenCalledWith(el);
    } finally {
      window.L.DomEvent = prev;
    }
  });
});
