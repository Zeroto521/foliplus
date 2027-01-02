// core/lifecycle/defineControl — shared component entry factory.
//
// Collapses the skeleton every component index.ts used to repeat:
// createControlEnv → createScopedTranslator → optional bootstrap →
// `class XControl extends BaseControl` with the lazy `manager` / `get mgr()`
// pair → `new XControl({ position: CONFIG.position }).addTo(map)`.
//
// The factory collects only the genuine common skeleton. Differences stay in
// the spec: controls that keep state on the instance (Search, Fullscreen,
// Scale, Locate) omit `createManager` and get no `manager` / `mgr` at all;
// controls with a heavy class body (Search, Heatmap) extend the factory's
// return value instead.
//
// Lives in #core so it ships in the shared bundle and is externalized from
// every component; `config` is therefore a spec field, not a free-variable read
// — the IIFE scope only exists in the component bundle that calls the factory.
//
// Free-variable boundary: the IIFE free variables (`CONFIG`, `map`) that the
// Python Jinja template injects are legitimate ENTRY-LAYER input — the
// component index.ts reads them to build the spec and the runtime bootstrap.
// Logic modules must not read them as module-level free variables; they
// receive them via `env` / explicit parameters / the control instance
// (`ctrl.map`-style access where a module needs the map). A public `map`
// accessor on the factory's class is the planned direction for the ctrl path;
// until then the entry-layer `map` usage in index.ts and the logic layer's
// ctrl-mediated reads are the two sanctioned shapes.
//
// keepNames: the generated class name is `config.name`, so the Python
// browser-test `window.__xxxCtrl` probes keep the declared identity. The
// CONTROL_ATTACHED payload reads `CONFIG.name` directly, never the class name.
//
// `destroy` convention: the hook releases the manager's resources and does NOT
// touch `this.manager` — the factory nulls it once, unconditionally, so
// `map.removeControl()` + `map.addControl()` always rebuilds a fresh manager.
import { type ExpectedIdentity, assertCompatible } from "./compatibility.js";
import { requireRuntime } from "./guard.js";
import type { ControlEnv } from "./type.js";
import { OWNER_MULTIPLICITY, type OwnerMultiplicity } from "#core/controlIdentity.js";
import type { ComponentEventClaim, ControlEventProducer } from "#core/event/index.js";
import { type HintManager, ensureHint, registerHintIcon } from "#core/overlay/index.js";
import { BaseControl } from "#foliplus/BaseControl.js";
import { createScopedTranslator, createTranslator } from "#platform/locale.js";
import { createLogger } from "#platform/log.js";
import type { Logger } from "#platform/type.js";

/** The spec handed to {@link defineControl}. `C` is the component's CONFIG
 *  type: an entry narrows the flat global once (`CONFIG as Config<Name>`) and
 *  every `env.config` / `this.config` read in the component is checked against
 *  that schema instead of the flat escape-hatch type. */
type DefineControlSpec<M = never, C extends ConfigCommon = ComponentConfig> = {
  /** The component's CONFIG (the IIFE free variable). Drives env + class name. */
  config: C;
  /** Build facts embedded in this component artifact; checked once by the factory. */
  expectedIdentity?: ExpectedIdentity;
  /** Hint icon SVG. Omitted for ScaleControl (no toggle icon). */
  icon?: string;
  /** One-time bootstrap: ensureLayerApi / requireLayerApi / ensureHint / ... */
  setup?: (env: ControlEnv<C>) => void;
  /** Lazy manager factory. The second argument is this mounting's event
   *  producer (null for anonymous controls or a bus-less stub map). Omit when
   *  the control keeps state on the instance. */
  createManager?: (env: ControlEnv<C>, events: ControlEventProducer | null) => M;
  /** Stable owner namespace. Declared once per component entry; the identity
   *  is registered whether or not the component needs an event capability. */
  ownerNamespace?: string;
  /** Internal authority for the reserved `foliplus` root. Only the core-owned
   *  namespace helper supplies it; third-party specs omit it. */
  ownerAuthority?: symbol;
  /** Mounted-instance policy for this owner. Defaults to `single`: one
   *  first-party control per map. `multi` is the explicit opt-in for a
   *  component that carries real per-instance identity. */
  multiplicity?: OwnerMultiplicity;
  /** Component-owned events this owner claims, with their policies. */
  ownerEvents?: readonly ComponentEventClaim[];
  /** Build the control DOM. Called by BaseControl.onAdd. `this` is the
   *  mounted instance of the class this factory returns. */
  buildDom?: (this: ControlInstance<M, C>) => HTMLElement;
  /** Component teardown; runs before the factory nulls `this.manager`. */
  destroy?: (this: ControlInstance<M, C>) => void;
};

/** The constructable class returned by {@link defineControl}. */
type ControlClass<C extends ConfigCommon = ComponentConfig> = new (
  options?: L.ControlOptions,
) => BaseControl & {
  config: C;
  translate: (key: string) => string;
  _: (key: string) => string;
  log: Logger;
};

/** The mounted instance type the spec hooks run against. The factory class
 *  carries `config`/`translate`/`_`/`log`; the lazy manager pair (`manager`/`mgr`)
 *  exists only when the spec supplies `createManager`. Pass the real
 *  manager type as `M` in that case; manager-less entries pass `never`
 *  (the default), and the conditional keeps the pair out of their type
 *  entirely — `this.mgr` there is a type error instead of a runtime
 *  `undefined` dereference. */
type ControlInstance<M = never, C extends ConfigCommon = ComponentConfig> = [
  M,
] extends [never]
  ? InstanceType<ControlClass<C>>
  : InstanceType<ControlClass<C>> & { manager: M | null; mgr: M };

/** Type teeth for the manager-less default, checked only by the production
 *  program (the test program's `L.Control = any` hides this entirely): with
 *  `M = never` the `mgr` slot must not exist on the instance type, so a spec
 *  reading `this.mgr` is a compile error instead of a runtime undefined.
 *  Expressed as conditional-type assertions rather than a directive (the
 *  production tree bans error-swallowing directives outright): if the
 *  default ever drifts back to `unknown`, the receiver gains the slot, the
 *  condition flips, and the constrained alias below rejects `false` —
 *  root `tsc` reds, which is the pin working. The positive twin keeps the
 *  conditional itself honest. */
type DefaultSpecReceiver = ThisParameterType<
  NonNullable<DefineControlSpec["buildDom"]>
>;
type AssertTrue<T extends true> = T;
type ManagerlessInstanceHasNoMgr = AssertTrue<
  [DefaultSpecReceiver] extends [{ mgr: unknown }] ? false : true
>;
type ManagedInstanceHasMgr = AssertTrue<
  ControlInstance<{ readonly probe: true }> extends {
    mgr: { readonly probe: true };
  }
    ? true
    : false
>;

/** Create the standard control environment (runtime guard + hint icon
 *  registration). Replaces the boilerplate at the top of every component entry
 *  file; the one entry factory (defineControl) is its only caller. */
const createControlEnv = (config: { name: string }, icon?: string): void => {
  requireRuntime(config.name);
  if (icon) registerHintIcon(config.name, icon);
};

/** Build the shared control shell and return it as a constructable class. */
const defineControl = <M = never, C extends ConfigCommon = ComponentConfig>(
  spec: DefineControlSpec<M, C>,
): ControlClass<C> => {
  const {
    config,
    expectedIdentity,
    icon,
    setup,
    createManager,
    ownerNamespace,
    ownerAuthority,
    multiplicity = OWNER_MULTIPLICITY.SINGLE,
    ownerEvents,
    buildDom,
    destroy,
  } = spec;

  if (expectedIdentity) {
    assertCompatible(config.name, expectedIdentity.version, expectedIdentity.schema);
  }
  createControlEnv(config, icon);
  // Locale utilities take the structural LocaleConfig (name/locale_tables/
  // locale_code), which a generated Config<Name> satisfies without a cast.
  // One translator per control: translate only prefixes the shared base, so the env
  // and the instance `_` are the same function.
  const _ = createTranslator(config);
  const translate = createScopedTranslator(config, _);
  const log = createLogger(config.name);
  const env: ControlEnv<C> = { config, translate, _, log };
  setup?.(env);

  class Control extends BaseControl {
    readonly config: C = config;
    readonly translate: (key: string) => string = translate;
    readonly _: (key: string) => string = _;
    readonly log: Logger = log;

    /** A refused single-instance claim still owes the user a reason. This runs
     *  before any DOM or manager exists, so it only touches the map hint; the
     *  shared key keeps the wording identical across every first-party control. */
    protected override onOwnerRefused(): void {
      // `ensureHint` returns the per-map HintManager; naming the type keeps the
      // hint manager part of the public hint-module type surface (the dead
      // export rule counts a production type reference as a live consumer).
      const hint: HintManager = ensureHint(this._map);
      hint.set(this.config.name, "", this._("foliplus.single_control"));
    }
  }

  if (createManager) {
    Object.defineProperty(Control.prototype, "manager", {
      value: null,
      writable: true,
      enumerable: true,
      configurable: true,
    });
    Object.defineProperty(Control.prototype, "mgr", {
      configurable: true,
      enumerable: false,
      get(this: Control) {
        const control = this as Control & { manager: M | null };
        return (control.manager ??= createManager(env, this.eventProducer));
      },
    });
  }

  if (buildDom) {
    Object.assign(Control.prototype, {
      buildDom(this: ControlInstance<M, C>) {
        return buildDom.call(this);
      },
    });
  }
  // The factory owns the manager-nulling contract documented above: whenever a
  // manager exists, the generated destroy nulls it unconditionally — after the
  // component's own destroy hook, if the spec supplies one. Keying the nulling
  // on `destroy` alone would trap a createManager-only spec into retaining a
  // stale manager across removeControl + addControl.
  if (destroy || createManager) {
    const hasManager = !!createManager;
    Object.assign(Control.prototype, {
      destroy(this: ControlInstance<M, C>) {
        destroy?.call(this);
        if (hasManager) {
          (this as InstanceType<ControlClass<C>> & { manager: M | null }).manager =
            null;
        }
      },
    });
  }

  Object.defineProperty(Control, "name", { value: config.name });
  if (ownerNamespace) {
    Object.defineProperty(Control, "ownerNamespace", { value: ownerNamespace });
  }
  if (ownerAuthority) {
    Object.defineProperty(Control, "ownerAuthority", { value: ownerAuthority });
  }
  Object.defineProperty(Control, "ownerMultiplicity", { value: multiplicity });
  if (ownerEvents) {
    Object.defineProperty(Control, "ownerEvents", { value: ownerEvents });
  }

  return Control;
};

export { createControlEnv, defineControl };
export type { ControlInstance, ManagedInstanceHasMgr, ManagerlessInstanceHasNoMgr };
