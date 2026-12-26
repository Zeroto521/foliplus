import { CLASSES, IDENTITY } from "./const.js";
import { coreOwnerNamespace } from "#core/controlIdentity.js";
import { primeControlMap, scaleUpdateFn } from "#core/leafletAdapter.js";
import { type ControlInstance, defineControl } from "#core/lifecycle/index.js";
import type { ConfigScale } from "#foliplus/config-schema.js";
import { dom } from "#platform/dom.js";
import { SCALE_CLASS } from "#ui/index.js";

const config = CONFIG as ConfigScale;

const ScaleControl = defineControl<unknown, ConfigScale>({
  config,
  ...coreOwnerNamespace(IDENTITY.namespace),
  expectedIdentity: { version: __FOLIPLUS_VERSION__, schema: __FOLIPLUS_SCHEMA__ },
  buildDOM(
    this: ControlInstance<unknown, ConfigScale> & {
      scaleCtrl?: ReturnType<typeof L.control.scale> & { _update?: () => void };
    },
  ) {
    const scaleCtrl = L.control.scale({ metric: true, imperial: false });
    this.scaleCtrl = scaleCtrl;
    primeControlMap(scaleCtrl, this._map);
    const ctrl = (scaleCtrl.onAdd as (map: L.Map) => HTMLElement)(this._map);
    ctrl.classList.add(SCALE_CLASS.WRAP);

    if (config.show_zoom) {
      const zoomLabel = dom.el("span", {
        class: CLASSES.ZOOM_LABEL,
        parent: ctrl,
      });
      const updateZoom = () => {
        zoomLabel.textContent = this.T("zoom_label").replace(
          "{zoom}",
          String(this._map.getZoom()),
        );
      };
      updateZoom();
      // Tracked via onMap — auto-unbound in onRemove.
      this.onMap("zoomend", updateZoom);
    }

    return ctrl;
  },
  destroy(
    this: ControlInstance<unknown, ConfigScale> & {
      scaleCtrl?: ReturnType<typeof L.control.scale> & { _update?: () => void };
    },
  ) {
    // scaleCtrl's onAdd bound a 'move' listener on the map directly; it is
    // invisible to BaseControl.mapListeners, so unbind it here, symmetric to
    // the manual onAdd in buildDOM. The same onAdd also parks its first
    // update on the map's 'load' event via whenReady when the map is not
    // loaded yet, and Leaflet's onRemove never unbinds that one — remove it
    // by the scale instance's own identity so a loaded map (no parked
    // listener) is untouched.
    const update = this.scaleCtrl ? scaleUpdateFn(this.scaleCtrl) : null;
    if (update) this._map.off("load", update, this.scaleCtrl);
    this.scaleCtrl?.onRemove?.(this._map);
    this.scaleCtrl = undefined;
  },
});

new ScaleControl({ position: CONFIG.position }).addTo(map);
