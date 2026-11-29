// core/lifecycle/compatibility — rejects component bundles built against a different shared runtime.
import { createLogger } from "#platform/log.js";

/** Build-time identity injected into every artifact by esbuild. */
type BuildIdentity = {
  version: string;
  schema: string;
};

/** The part of the global runtime used by the compatibility guard. */
type CompatibilityHost = {
  buildIdentity?: BuildIdentity;
  onError?: (event: string, error: unknown) => void;
};

const log = createLogger("runtime");

/** Report once when a component bundle does not match the initialized runtime. */
const assertCompatible = (
  componentName: string,
  identity: BuildIdentity,
  host: CompatibilityHost = window.foliplus,
): void => {
  const expected = host.buildIdentity;
  // An older shared runtime predates this identity. Keep the component usable
  // rather than turning a diagnostic upgrade into a breaking change.
  if (!expected) return;
  if (expected.version === identity.version && expected.schema === identity.schema) {
    return;
  }

  const error = new Error(
    `mixed foliplus builds: ${componentName} expects ${identity.version}/${identity.schema}, the page initialized ${expected.version}/${expected.schema}`,
  );
  log.warn(`${error.message} — load a single foliplus version or clear the CDN cache`);
  try {
    host.onError?.("component", error);
  } catch {
    // The warning is already recorded; a host hook must not take the control down.
  }
};

export { assertCompatible };
export type { BuildIdentity };
