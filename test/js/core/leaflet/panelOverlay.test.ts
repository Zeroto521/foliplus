import { describe, expect, it, vi } from "vitest";
import { panelOverlayFor } from "#core/leaflet/index.js";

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
});
