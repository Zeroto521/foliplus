// core/leaflet/mapSync — bind map events to keep a visual element in sync.
//
// Leaflet-event adapter split out of the panel shell: the panel host owns DOM
// and chrome, this module owns map.on/off and the throttled move handler.
import { throttleRaf } from "#platform/throttle.js";

/** Bind map events to keep a visual element in sync.
 *  Caller specifies which events trigger hide, update, and show.
 *  @returns Cleanup function */
const bindMapSync = (opts: {
  map: L.Map;
  hideEvents?: string[];
  updateEvents?: string[];
  showEvents?: string[];
  onHide?: () => void;
  onUpdate?: () => void;
  onShow?: () => void;
  onMove?: () => void;
}): (() => void) => {
  const handlers: Array<[string, () => void]> = [];
  const add = (events: string[] | undefined, fn: (() => void) | undefined) => {
    if (!events || !fn) return;
    events.forEach(event => {
      opts.map.on(event, fn);
      handlers.push([event, fn]);
    });
  };
  add(opts.hideEvents, opts.onHide);
  add(opts.updateEvents, opts.onUpdate);
  add(opts.showEvents, opts.onShow);

  let onMove: ((() => void) & { cancel: () => void }) | null = null;
  if (opts.onMove) {
    onMove = throttleRaf(opts.onMove);
    opts.map.on("move", onMove);
    handlers.push(["move", onMove]);
  }

  return () => {
    handlers.forEach(([event, fn]) => opts.map.off(event, fn));
    onMove?.cancel();
  };
};

export { bindMapSync };
