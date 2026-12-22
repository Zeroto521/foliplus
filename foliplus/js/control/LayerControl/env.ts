// control/LayerControl/env — the environment a LayerController runs against (translator, logger, CONFIG), with a no-op default for tests.
import type { ConfigLayer } from "#foliplus/config-schema.js";
import { createLogger } from "#platform/log.js";
import type { Logger } from "#platform/type.js";

type LayerControllerEnv = {
  readonly T: (key: string) => string;
  readonly log: Logger;
  readonly config: ConfigLayer;
};

/** The no-op env is long-lived while tests swap CONFIG per case: keep the
 *  logger for the current name and rebuild only when the name changes. */
let cachedLog: { name: string; log: Logger } | null = null;
const noOpLog = (): Logger => {
  const name = CONFIG.name;
  if (cachedLog?.name !== name) cachedLog = { name, log: createLogger(name) };
  return cachedLog.log;
};

const NO_OP_ENV: LayerControllerEnv = {
  T: key => `LayerControl.${key}`,
  get log() {
    return noOpLog();
  },
  // Read at construction time, not module load: tests swap window.CONFIG per case.
  get config(): ConfigLayer {
    return window.CONFIG as ConfigLayer;
  },
};

export type { LayerControllerEnv };
export { NO_OP_ENV };
