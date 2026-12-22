// control/HeatmapControl/manager/env — the no-op manager environment.
import type { HeatmapManagerEnv } from "./type.js";
import { createLogger } from "#platform/log.js";

/** The env a manager falls back to when its caller has no control config:
 *  translated keys and a logger only. */
const NO_OP_ENV: HeatmapManagerEnv = {
  T: key => `HeatmapControl.${key}`,
  // Read at access time, not module load: tests swap window.CONFIG per case.
  get log() {
    return createLogger(CONFIG.name);
  },
};

export { NO_OP_ENV };
