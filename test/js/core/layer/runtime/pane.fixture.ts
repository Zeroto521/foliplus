// test/js/core/layer/runtime/pane.fixture — Leaflet stubs and pane fixtures shared by the pane aspects.
import { vi } from "vitest";
import type { PaneManager, PaneSpec } from "#core/layer/index.js";

// Mock L.svg — needed by PaneManager.ensurePane
const resetLeafletMocks = (): void => {
  vi.clearAllMocks();
  window.L.svg = vi.fn(() => ({ addTo: vi.fn() }));
  window.L.stamp = vi.fn(obj => obj.__id ?? (obj.__id = ++count));
  window.L.Path = class {};
  window.L.Marker = class {};
  window.L.ImageOverlay = class {};
};
let count = 0;

/** The pane spec list `createLayers` derives from an ordered name list: the
 *  first name is the base pane, everything after it a `sub`, each one draw
 *  offset above the previous. */
const specs = (...names: string[]): PaneSpec[] =>
  names.map((name, i) => ({ role: i === 0 ? "base" : "sub", order: i, name }));
// Map stub. Pane renderers live in Leaflet's own `_paneRenderers`, keyed by pane
// name — the single registry the adapter reads and writes (`getRendererFor`).
const makeMap = (
  panes: Record<string, HTMLElement>,
  renderers: Record<string, unknown> = {},
) => {
  const map = {
    getPane: vi.fn(name => panes[name] ?? null),
    // Real Leaflet registers the pane it creates in `_panes`; the stub does
    // too, so `ensurePane`'s create branch yields a pane this tree owns.
    createPane: vi.fn((name: string) => {
      panes[name] = document.createElement("div");
      document.body.appendChild(panes[name]);
      return panes[name];
    }),
    removeLayer: vi.fn(),
    hasLayer: vi.fn(() => true),
    _panes: panes,
    _paneRenderers: renderers,
  };
  return map;
};

/** Private-index peek for the destroy end state: the teardown contract needs
 *  the bookkeeping itself empty, and those indexes have no public reader. */
const internals = (pm: PaneManager) =>
  pm as unknown as {
    discoveryCache: Map<number, unknown>;
    childOwners: Map<number, number>;
    paneLedger: { size: number };
    generation: number;
  };

export { internals, makeMap, resetLeafletMocks, specs };
