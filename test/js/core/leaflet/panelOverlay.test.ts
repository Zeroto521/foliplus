import { describe, expect, it, vi } from "vitest";
import { panelOverlayFor } from "#core/leaflet/index.js";
import { rankForId } from "#core/overlay/index.js";

describe("panelOverlay", () => {
  it("delegates registration, detach and group-open to the overlay registry", () => {
    const map = { _leaflet_id: 881, on: vi.fn() } as unknown as L.Map;
    const port = panelOverlayFor(map);
    const close = vi.fn(() => true);
    const entry = {
      id: "test.port-panel",
      isOpen: () => true,
      close,
      panels: () => [],
      dismissOn: "mousedown" as const,
      pressPriority: 400,
      exclusiveGroup: "test.group",
    };
    const detach = port.register(entry);
    expect(detach).toBeTypeOf("function");
    const sibling = {
      ...entry,
      id: "test.port-sibling",
      close: vi.fn(() => true),
    };
    const detachSibling = port.register(sibling);
    port.open(entry);
    expect(sibling.close).toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    detach();
    detachSibling();
  });

  it("derives the rank for a fixed id and falls back to 0 for a dynamic one", () => {
    const map = { _leaflet_id: 882, on: vi.fn() } as unknown as L.Map;
    const port = panelOverlayFor(map);
    const base = {
      isOpen: () => true,
      close: vi.fn(() => true),
      panels: () => [],
      dismissOn: "mousedown" as const,
    };

    // A fixed id takes the central table's rank, overwriting the hand-filled one
    // on the same object the caller keeps (the registry keys by identity).
    const fixed = { ...base, id: "layer.menu", pressPriority: 1 };
    port.register(fixed);
    expect(fixed.pressPriority).toBe(rankForId("layer.menu"));
    expect(fixed.pressPriority).toBeGreaterThan(1);

    // A dynamic id outside the table keeps no -Infinity sentinel: it becomes the
    // documented 0 fallback so ordering still has a number to compare.
    const dynamic = { ...base, id: "test.dynamic-panel", pressPriority: undefined };
    port.open(dynamic);
    expect(dynamic.pressPriority).toBe(0);
  });
});
