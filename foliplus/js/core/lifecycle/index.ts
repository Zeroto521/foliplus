// core/lifecycle/index — the lifecycle-domain barrel.
//
// The lifecycle modules (component, controlEnv, defineControl, guard,
// mode, type) form the control-lifecycle subgraph: defineControl wraps
// component/controlEnv/guard; mode is the per-control mode state machine.
// (leafletAdapter + mapApi are zero-dependency leaves at the core/ root, so
// they are NOT re-exported here — import those two from their own paths.) This
// barrel lists what it actually exports — component, compatibility,
// controlEnv, defineControl, guard, mode, type; the individual modules stay
// the source of truth and this file adds no names of its own.
export {
  COMPONENTS,
  MAP_OWNING_COMPONENTS,
  blockedComponentsFor,
  assertComponentName,
  componentNameOf,
  generateId,
} from "./component.js";
export { assertCompatible } from "./compatibility.js";
export { identityOf } from "./componentIdentity.js";
export type { ExpectedIdentity } from "./compatibility.js";
export { createControlEnv } from "./controlEnv.js";
export { defineControl } from "./defineControl.js";
export type { ControlInstance } from "./defineControl.js";
export { requireFoliplus, requireRuntime } from "./guard.js";
export { ModeManager, ensureModes, guardBlocked, peekMode } from "./mode.js";
export type { ControlEnv } from "./type.js";
