// control/LayerControl/env — the environment a LayerController runs against (translator, logger, CONFIG), with a no-op default for tests.
import type { ControlEventProducer } from "#core/event/index.js";
import type { ConfigLayer } from "#foliplus/config-schema.js";
import { createLogger } from "#platform/log.js";
import type { Logger } from "#platform/type.js";

type LayerControllerEnv = {
  readonly T: (key: string) => string;
  readonly log: Logger;
  readonly config: ConfigLayer;
  /** This mounting's owner capability; absent in bare unit-test environments. */
  readonly eventProducer?: ControlEventProducer | null;
};

const NO_OP_ENV: LayerControllerEnv = {
  T: key => `LayerControl.${key}`,
  log: createLogger("LayerControl"),
  // Read at construction time, not module load: tests swap window.CONFIG per case.
  get config(): ConfigLayer {
    return window.CONFIG as ConfigLayer;
  },
};

export type { LayerControllerEnv };
export { NO_OP_ENV };
