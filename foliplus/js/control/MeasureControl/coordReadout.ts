// control/MeasureControl/coordReadout — coordinate readout for measurements
// MeasureControl coordReadout — cursor-following readout chip, pure helpers.
//
// All state stays on the owning manager (coordReadoutEl / coordReadoutEvents);
// these functions only read and update it through the explicit host argument.
import * as CONST from "./const.js";
import type { MeasureHost } from "./manager/type.js";
import * as Util from "./util.js";
import { bindMapEvents, unbindMapEvents } from "#core/leaflet/index.js";
import { dom } from "#platform/dom.js";
import { PLACEMENT_ALIGN, PLACEMENT_ORIGIN, placeSurface } from "#ui/index.js";

/** Build the readout chip inside the map container, hidden until a mode starts. */
const buildCoordReadout = (mgr: MeasureHost): HTMLElement => {
  const container = dom.el("div", {
    class: CONST.READOUT.CLASS_PREFIX,
    role: "status",
    "aria-live": "off",
    hidden: true,
  });
  mgr.map.getContainer().appendChild(container);
  return container;
};

/** Track the pointer while a drawing mode is active. */
const showCoordReadout = (mgr: MeasureHost): void => {
  if (!mgr.coordReadoutEl || mgr.coordReadoutEvents.length) return;
  const container = mgr.coordReadoutEl;
  const move = (event: L.LeafletMouseEvent): void => {
    // Derive the pixel point from `latlng` rather than reading
    // `event.containerPoint`: Leaflet fills that only for browser-driven
    // events, while tests (and the mode's own mousemove handlers) dispatch
    // a bare `{ latlng }`. `latlng` is the contract both share.
    const { x, y } = mgr.map.latLngToContainerPoint(event.latlng);
    const size = mgr.map.getSize();
    // The chip is a point-anchored popup in the container's coordinate space:
    // the shared DOM adapter runs the below-first flip, the horizontal clamp,
    // the gap and the center conversion the CSS transform expects.
    placeSurface(container, {
      anchor: { left: x, right: x, top: y, bottom: y },
      bounds: { left: 0, top: 0, right: size.x, bottom: size.y },
      gap: CONST.READOUT.ANCHOR_GAP,
      align: PLACEMENT_ALIGN.CENTER,
      prefer: "below",
      origin: PLACEMENT_ORIGIN.CENTER,
      sideAttribute: "side",
    });
    container.textContent = Util.coordText(mgr.map, event.latlng, mgr.log);
    // Reveal only once it has a real position. Showing it before the first
    // mousemove would leave it at the container's default spot (by the hint)
    // with no inline left/top.
    container.hidden = false;
  };
  const handlers: [string, L.LeafletEventHandlerFn][] = [
    ["mousemove", event => move(event as L.LeafletMouseEvent)],
    ["mouseout", () => (container.hidden = true)],
  ];
  bindMapEvents(mgr.map, handlers);
  mgr.coordReadoutEvents = handlers;
};

/** Stop tracking the pointer and hide the chip. */
const hideCoordReadout = (mgr: MeasureHost): void => {
  if (!mgr.coordReadoutEl) return;
  if (mgr.coordReadoutEvents.length) {
    unbindMapEvents(mgr.map, mgr.coordReadoutEvents);
    mgr.coordReadoutEvents = [];
  }
  mgr.coordReadoutEl.hidden = true;
};

export { buildCoordReadout, hideCoordReadout, showCoordReadout };
