import { CLASSES, IDENTITY, type LocateClass } from "./const.js";
import { locateMe, removeMarker } from "./logic.js";
import { coreOwnerNamespace } from "#core/controlIdentity.js";
import { type ControlInstance, defineControl } from "#core/lifecycle/index.js";
import { ensureHint } from "#core/overlay/index.js";
import type { ConfigLocate } from "#foliplus/config-schema.js";
import { createIconButton, dom } from "#platform/dom.js";
import * as Icons from "#platform/icon.js";
import { PANEL_CLASS } from "#ui/index.js";

// AMap-style crosshair locate icon (stroke-rendered, inherits common button SVG styles).
const CROSSHAIR = `
  <svg viewBox="0 0 24 24">
    <circle cx="12" cy="12" r="6"/>
    <circle cx="12" cy="12" r="1.8"/>
    <line x1="12" y1="1.5" x2="12" y2="5"/>
    <line x1="12" y1="19" x2="12" y2="22.5"/>
    <line x1="1.5" y1="12" x2="5" y2="12"/>
    <line x1="19" y1="12" x2="22.5" y2="12"/>
  </svg>`;

// Idle crosshair + shared foliplus spinner, toggled by the locating state class.
const BTN_HTML = `
  <span class="locate-btn-icon">${CROSSHAIR}</span>
  <span class="locate-btn-loading">${Icons.ICON_LOADING}</span>`;

const config = CONFIG as ConfigLocate;

/** Instance fields this entry keeps on the mounting (assigned in buildDom,
 *  read by destroy and by logic.ts's LocateCtrl surface). */
interface LocateInstanceFields {
  btn?: HTMLButtonElement;
  marker?: L.Marker | null;
  delIcon?: L.Marker | null;
}

const LocateControl = defineControl<never, ConfigLocate>({
  config,
  ...coreOwnerNamespace(IDENTITY.namespace),
  expectedIdentity: { version: __FOLIPLUS_VERSION__, schema: __FOLIPLUS_SCHEMA__ },
  icon: CROSSHAIR,
  setup: () => ensureHint(map),
  buildDom(this: ControlInstance<never, ConfigLocate> & LocateInstanceFields) {
    const outer = dom.el("div", { class: "leaflet-bar leaflet-control" });
    const container = dom.el("div", { class: PANEL_CLASS.FOLD, parent: outer });
    this.btn = createIconButton({
      class: `${PANEL_CLASS.TOOL_BTN} ${CLASSES.LOCATE_BTN satisfies LocateClass}`,
      title: this.translate("title"),
      ariaLabel: this.translate("title"),
      svg: BTN_HTML,
      parent: container,
      onclick: event => {
        L.DomEvent.stopPropagation(event);
        locateMe(this);
      },
    });
    L.DomEvent.disableClickPropagation(outer);
    L.DomEvent.disableScrollPropagation(outer);
    return outer;
  },
  destroy(this: ControlInstance<never, ConfigLocate> & LocateInstanceFields) {
    // The "locating…" hint is PERSIST (duration 0) on the per-map hint
    // manager, which outlives this control: without this clear it stays
    // until the next locate or page unload. Only this control's own name
    // slot is cleared, so no other control's hint is touched.
    removeMarker(this);
    this._map.foliplus!.hint.clear(this.config.name);
    if (this.btn) this.btn.classList.remove(CLASSES.LOCATING);
  },
});

new LocateControl({ position: CONFIG.position }).addTo(map);
