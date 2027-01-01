// control/HeatmapControl/ui/runtime — panel runtime helpers shared by the ui modules.
import type { HeatmapControlUI } from "./type.js";

/** Clamp a manager scheme to the configured list. A value persisted under an
 *  older Python `schemes` kwarg (or hand-edited storage) can name a palette
 *  this render does not offer; the shared picker throws on such a value, so
 *  resolve it to the list's first entry instead of failing the whole build. */
const resolveScheme = (ctrl: HeatmapControlUI): string => {
  const schemes = ctrl.config.schemes;
  const current = ctrl.manager.scheme;
  return schemes.length === 0 || schemes.includes(current) ? current : schemes[0];
};

/** Save the current config after any user-initiated change. */
const persist = (ctrl: HeatmapControlUI) => {
  ctrl.manager.saveConfig();
  // Field/layer changes rewrite the canvas — mirror source layer + field into
  // the attrs panel and stamp Updated so the panel tracks the latest render.
  ctrl.manager.syncSourceMeta();
};

export { resolveScheme, persist };
