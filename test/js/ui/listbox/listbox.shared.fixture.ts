// test/js/ui/listbox/listbox.shared.fixture — registry and cleanup helpers shared by the listbox aspect fixtures.
import type * as L from "leaflet";
import { ensureOverlayRegistry } from "#core/overlay/index.js";

// The overlay id is the module's registry contract (private to dropdown.ts).
const DROPDOWN_OVERLAY_ID = "foliplus.popup.dropdown";

/** A registry stub for engine tests: the open list registers successfully and
 *  the stub unregisters it; dismissal itself is the real registry's business,
 *  proven end-to-end in ui/scheme/schemePicker.dismiss.test.ts. */
export const stubOverlay = () => ({
  register: () => () => {},
  id: "test.listbox",
  rank: 1,
});

export const cleanup: (() => void)[] = [];
export const drainCleanup = (): void => {
  while (cleanup.length > 0) cleanup.pop()?.();
  document.body.innerHTML = "";
};

// Escape/outside-press dispatcher the production dropdowns now use. The registry
// installs document-capture listeners while entries are open, so Escape and
// outside mousedown actually reach the surface.
export let activeRegistry: ReturnType<typeof ensureOverlayRegistry> | null = null;
export const mockOverlay = () => {
  const map = {
    on: (_event: string, _handler: () => void) => {},
  } as unknown as L.Map;
  const registry = ensureOverlayRegistry(map);
  activeRegistry = registry;
  cleanup.push(() => {
    activeRegistry = null;
    registry.destroy();
  });
  return {
    overlay: {
      register: registry.register.bind(registry),
      id: DROPDOWN_OVERLAY_ID,
      rank: 860,
    },
    registered: [] as unknown[],
    registry,
  };
};
