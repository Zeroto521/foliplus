// core/leaflet/panelOverlay — overlay-registry port for the DOM-only panel host.
//
// ui/panelHost owns the fold panel's DOM and close behaviour but cannot import
// #core; this adapter turns a map into a structural port the host can call.
import { type OverlayEntry, ensureOverlayRegistry } from "#core/overlay/index.js";

interface PanelOverlayEntry {
  id: string;
  exclusiveGroup?: string;
  isOpen(): boolean;
  close(opts: { restoreFocus: boolean }): boolean | void;
  panels(): Element[];
  dismissOn: "mousedown" | "click" | false;
  pressPriority: number;
}

interface PanelOverlayPort {
  register(entry: PanelOverlayEntry): () => void;
  open(entry: PanelOverlayEntry): void;
}

const panelOverlayFor = (map: L.Map): PanelOverlayPort => {
  const registry = ensureOverlayRegistry(map);
  return {
    register: entry => registry.register(entry as OverlayEntry),
    open: entry => registry.open(entry as OverlayEntry),
  };
};

export { panelOverlayFor };
