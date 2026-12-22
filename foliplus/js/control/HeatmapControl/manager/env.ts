// control/HeatmapControl/manager/env — the no-op manager environment.
import type { HeatmapManagerEnv } from "./type.js";
import { createLogger } from "#platform/log.js";
import type { Logger } from "#platform/type.js";

/** The no-op env is long-lived while tests swap CONFIG per case: keep the
 *  logger for the current name and rebuild only when the name changes. */
let cachedLog: { name: string; log: Logger } | null = null;
const noOpLog = (): Logger => {
  const name = CONFIG.name;
  if (cachedLog?.name !== name) cachedLog = { name, log: createLogger(name) };
  return cachedLog.log;
};

/** The env a manager falls back to when its caller has no control config:
 *  translated keys and a logger only. */
const NO_OP_ENV: HeatmapManagerEnv = {
  T: key => `HeatmapControl.${key}`,
  get log() {
    return noOpLog();
  },
};

export { NO_OP_ENV };
