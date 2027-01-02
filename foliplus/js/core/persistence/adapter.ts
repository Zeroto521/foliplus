// core/persistence/adapter — the domain-agnostic lifecycle of a projection adapter.
//
// An adapter projects one domain slice into a caller's view at load and writes
// only the paths a live change declares. The kernel still owns the authority,
// the ordered queue and the write; this factory owns one writer identity, the
// path/reducer plan and the release of that writer's handle. Everything
// domain-specific — the domain handle, the codec, the read projection and the
// path table — arrives through closures, so this module names no component, no
// stored field and no record key.
import type { DomainHandle, DomainReducer, LayerPath } from "./type.js";

/** One scheduled write: the paths this call declares and the reducer that
 *  applies them to the authority the kernel hands back at flush time. */
interface DomainWritePlan<D> {
  readonly paths: readonly LayerPath[];
  readonly reduce: DomainReducer<D>;
}

/** The domain-specific half of a projection adapter. */
interface DomainAdapterSpec<D, View, Input> {
  /** This writer's handle for the domain, keyed by the writer tag. The registry
   *  caches the handle per tag, so every call joins the same owner. */
  readonly domainOf: (writerTag: object) => DomainHandle<D>;
  /** Release this writer's handle; its paths become claimable again. */
  readonly dispose: (writerTag: object) => void;
  /** Project the stored slice into the caller's view. */
  readonly read: (doc: D | undefined) => View;
  /** Plan one write from the live input and the current slice. `null` or an
   *  empty path list means there is nothing to persist. */
  readonly plan: (input: Input, doc: D | undefined) => DomainWritePlan<D> | null;
  /** Bind the domain handle as soon as the adapter is created, for a caller
   *  that reads the domain before any load. */
  readonly bindOnCreate?: boolean;
}

/** The lifecycle an adapter exposes: read the projection, schedule a field-
 *  path write and release the writer's handle. No storage, timer or flush. */
interface DomainAdapter<View, Input> {
  load(): View;
  schedule(input: Input): void;
  dispose(): void;
}

/** One adapter over a domain slice. The writer tag is created once here, so
 *  every call from one adapter is one kernel owner; two adapters are two owners
 *  and never share paths. Construction is the only allocation the factory
 *  adds: a schedule allocates no more than the caller's own plan. */
const createDomainAdapter = <D, View, Input>(
  spec: DomainAdapterSpec<D, View, Input>,
): DomainAdapter<View, Input> => {
  const writerTag: object = {};
  const domainOf = (): DomainHandle<D> => spec.domainOf(writerTag);
  if (spec.bindOnCreate) domainOf();
  return {
    load: () => spec.read(domainOf().read()),
    schedule: input => {
      const domain = domainOf();
      const plan = spec.plan(input, domain.read());
      if (plan === null || plan.paths.length === 0) return;
      domain.patch(plan.paths, plan.reduce);
    },
    dispose: () => spec.dispose(writerTag),
  };
};

export { createDomainAdapter };
