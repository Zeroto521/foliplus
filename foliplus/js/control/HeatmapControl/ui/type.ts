// control/HeatmapControl/ui/type — panel control shape, scheme clamp and persisted-config write-through.
import type { HeatmapManager } from "../manager/index.js";
import { type ConfigHeatmap } from "#foliplus/config-schema.js";
import { type Timers } from "#platform/type.js";
import type { SchemePicker } from "#ui/index.js";

/** Shape of the HeatmapControl instance as consumed by UI functions. */
interface HeatmapControlUI {
  /** The control's timer owner; the settle pass is named here so teardown can
   *  drop it instead of re-entering scan(). */
  timers: Timers;
  mgr: HeatmapManager;
  /** BaseControl.on — DOM listeners bound through the control's mounting
   *  signal, so a removed control tears them down with everything else. */
  on: (
    target: EventTarget,
    type: string,
    fn: EventListenerOrEventListenerObject,
    options?: AddEventListenerOptions,
  ) => () => void;
  /** Component config — carried on the state object instead of a module-level
   *  free variable, so every UI function is unit-testable with its own CONFIG. */
  config: ConfigHeatmap;
  /** Translator bound to `config`, created once by the control / test fixture. */
  T: (key: string) => string;
  /** Unscoped translator (raw keys, e.g. the shared "foliplus.*" vocabulary). */
  _: (key: string) => string;
  ctrl: HTMLElement;
  /** Shared scheme picker instance. */
  schemePicker: SchemePicker | null;
  expandHookDone: boolean;
  /** Destroy the scheme picker (called by HeatmapControl.destroy()). */
  schemePickerCleanup: (() => void) | null;
  toggleDropdown: (() => void) | null;
  selectScheme: ((idx: number) => void) | null;
  observer: MutationObserver | null;
  layerSelect: HTMLSelectElement;
  extraBody: HTMLElement;
  aggSelect: HTMLSelectElement;
  fieldWrap: HTMLElement;
  fieldSelect: HTMLSelectElement;
  methodSelect: HTMLSelectElement;
  classSelect: HTMLSelectElement;
  schemeControlWrap: HTMLElement;
  schemeBar: HTMLElement;
  schemeBarInner: HTMLElement;
  schemeSelectHidden: HTMLSelectElement;
}

/** Clamp a manager scheme to the configured list. A value persisted under an
 *  older Python `schemes` kwarg (or hand-edited storage) can name a palette
 *  this render does not offer; the shared picker throws on such a value, so
 *  resolve it to the list's first entry instead of failing the whole build. */
const resolveScheme = (ctrl: HeatmapControlUI): string => {
  const schemes = ctrl.config.schemes;
  const current = ctrl.mgr.scheme;
  return schemes.length === 0 || schemes.includes(current) ? current : schemes[0];
};

/** Save the current config after any user-initiated change. */
const persist = (ctrl: HeatmapControlUI) => {
  ctrl.mgr.saveConfig();
  // Field/layer changes rewrite the canvas — mirror source layer + field into
  // the attrs panel and stamp Updated so the panel tracks the latest render.
  ctrl.mgr.syncSourceMeta();
};

export type { HeatmapControlUI };

export { resolveScheme, persist };
