// core/leaflet/panelOverlay — overlay-registry port for the DOM-only panel host.
//
// ui/panel/host owns the fold panel's DOM and close behaviour but cannot import
// #core; this adapter turns a map into a structural port the host can call. It
// injects the rank from the one central table so a ui caller cannot hand-fill it.
import {
  type OverlayEntry,
  ensureOverlayRegistry,
  rankForId,
} from "#core/overlay/index.js";

interface PanelOverlayEntry {
  id: string;
  exclusiveGroup?: string;
  isOpen(): boolean;
  close(opts: { restoreFocus: boolean }): boolean | void;
  panels(): Element[];
  dismissOn: "mousedown" | "click" | false;
  /** Fallback only for ids outside the central table (dynamic/test surfaces). */
  pressPriority?: number;
}

interface PanelOverlayPort {
  register(entry: PanelOverlayEntry): () => void;
  open(entry: PanelOverlayEntry): void;
}

const panelOverlayFor = (map: L.Map): PanelOverlayPort => {
  const registry = ensureOverlayRegistry(map);
  // The rank crosses the tier boundary through the port: derived from the
  // entry id by the one table, never hand-filled by the DOM-only caller.
  // The registry keys entries by object identity (open() skips `other === entry`),
  // so stamp the derived rank in place on the SAME object the caller keeps.
  const withRank = (entry: PanelOverlayEntry): OverlayEntry => {
    const ranked = entry as OverlayEntry;
    const r = rankForId(entry.id);
    ranked.pressPriority = Number.isFinite(r) ? r : (entry.pressPriority ?? 0);
    return ranked;
  };
  return {
    register: entry => registry.register(withRank(entry)),
    open: entry => registry.open(withRank(entry)),
  };
};

export { panelOverlayFor };
