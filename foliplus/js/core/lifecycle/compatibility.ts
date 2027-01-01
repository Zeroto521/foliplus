// core/lifecycle/compatibility — diagnoses component bundles built against a different shared runtime.
import { isString } from "#core/value/index.js";
import { createLogger } from "#platform/log.js";

/** The build facts embedded in one component artifact. */
type ExpectedIdentity = {
  version: string;
  schema: string;
};

/** The flat runtime fields used by the compatibility guard. */
type CompatibilityHost = {
  version?: string;
  runtimeFingerprint?: string;
  onError?: (event: string, error: unknown) => void;
};

const log = createLogger("runtime");
const reportedComponents = new Set<string>();

/** Report once per component name when its bundle differs from the initialized runtime. */
const assertCompatible = (
  componentName: string,
  expectedVersion: string,
  expectedSchema: string,
  host: CompatibilityHost = window.foliplus,
): void => {
  const runtimeVersion = host.version;
  const runtimeSchema = host.runtimeFingerprint;
  // An older shared runtime predates these fields. Keep the component usable
  // rather than turning a diagnostic upgrade into a breaking change.
  if (!isString(runtimeVersion) || !isString(runtimeSchema)) {
    return;
  }
  if (runtimeVersion === expectedVersion && runtimeSchema === expectedSchema) {
    return;
  }

  if (reportedComponents.has(componentName)) return;
  reportedComponents.add(componentName);

  const message = `mixed foliplus builds: ${componentName} expects ${expectedVersion}/${expectedSchema}, the page initialized ${runtimeVersion}/${runtimeSchema}`;
  const error = new Error(log.msg(message));
  log.warn(
    `${message} — diagnostic only; the control will still initialize. Load a single foliplus version or clear the CDN cache`,
  );
  try {
    host.onError?.("component", error);
  } catch {
    // The warning is already recorded; a host hook must not take the control down.
  }
};

export { assertCompatible };
export type { ExpectedIdentity };
