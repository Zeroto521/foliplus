// control/HeatmapControl/manager/type — manager construction types and the no-op env used by unit tests.
import { type ConfigHeatmap } from "#foliplus/config-schema.js";
import { createLogger } from "#platform/log.js";
import { type Logger } from "#platform/type.js";

/** A point layer collected from LayerControl. */
interface PointLayerInfo {
  id: string;
  name: string;
  layer: L.Layer | null;
  count: number;
}

type HeatmapManagerEnv = {
  readonly T: (key: string) => string;
  readonly log: Logger;
  /** The control's narrowed CONFIG. Optional so unit tests can build a manager
   *  without one (they fall back to the IIFE global, as before). */
  readonly config?: ConfigHeatmap;
};

const NO_OP_ENV: HeatmapManagerEnv = {
  T: key => `HeatmapControl.${key}`,
  log: createLogger("HeatmapControl"),
};
export { NO_OP_ENV };
export type { HeatmapManagerEnv, PointLayerInfo };
