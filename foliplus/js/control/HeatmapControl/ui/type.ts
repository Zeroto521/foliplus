// control/HeatmapControl/ui/type — the panel control shape.
import type { HeatmapManager } from "../manager/index.js";
import type { ConfigHeatmap } from "#foliplus/config-schema.js";
import type { Timers } from "#platform/type.js";
import type { SchemePicker } from "#ui/index.js";

/** Shape of the HeatmapControl instance as consumed by UI functions. */
interface HeatmapControlUI {
  /** The control's timer owner; the settle pass is named here so teardown can
   *  drop it instead of re-entering scan(). */
  timers: Timers;
  manager: HeatmapManager;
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
  translate: (key: string) => string;
  /** Unscoped translator (raw keys, e.g. the shared "foliplus.*" vocabulary). */
  _: (key: string) => string;
  ctrl: HTMLElement;
  /** Shared scheme picker instance. */
  schemePicker: SchemePicker | null;
  /** Destroy the scheme picker (called by HeatmapControl.destroy()). */
  schemePickerCleanup: (() => void) | null;
  toggleDropdown: (() => void) | null;
  selectScheme: ((index: number) => void) | null;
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

export type { HeatmapControlUI };
