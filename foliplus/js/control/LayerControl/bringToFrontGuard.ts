// control/LayerControl/bringToFrontGuard — keep Leaflet's bringToFront off a detached path while the order pass migrates layers.
import { hasAttachedPath } from "#core/leafletAdapter.js";

// Guard Leaflet's bringToFront against null parentNode during enforceOrder
// layer migration (enforceOrder briefly removes layers from the map, and a
// concurrent mousemove event may call bringToFront on a detached path element).
const origBringToFront = L.Path.prototype.bringToFront;
// Reference count: multiple LayerControl instances (multi-map pages) may patch
// the prototype; only the last unpatch restores the original implementation.
let bringToFrontPatchRefs = 0;

const installBringToFrontPatch = () => {
  bringToFrontPatchRefs++;
  if (bringToFrontPatchRefs > 1) return;
  L.Path.prototype.bringToFront = function () {
    if (hasAttachedPath(this)) origBringToFront.call(this);
    return this;
  };
};

const uninstallBringToFrontPatch = () => {
  if (bringToFrontPatchRefs <= 0) return;
  bringToFrontPatchRefs--;
  if (bringToFrontPatchRefs > 0) return;
  L.Path.prototype.bringToFront = origBringToFront;
};

/** Run one control build under the shared patch and release it again when the
 *  build throws. A successful build keeps the patch installed: the control's
 *  destroy hook owns the matching uninstall for the rest of its lifetime. */
const withBringToFrontPatch = <T>(build: () => T): T => {
  installBringToFrontPatch();
  try {
    return build();
  } catch (error) {
    uninstallBringToFrontPatch();
    throw error;
  }
};

export { installBringToFrontPatch, uninstallBringToFrontPatch, withBringToFrontPatch };
