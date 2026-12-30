// core/event/origin — the one origin vocabulary.
//
// Every origin a semantic event can carry is a member of this single table, so
// a publish site can never spell a kind/via combination by hand and two sites
// cannot drift apart. `script/check/event-origin.mjs` requires each bus call's
// origin to be a constant reference; this table is its single source. The
// members are the kind×via combinations the runtime actually uses (plus the
// system reset, which completes the SYSTEM_VIA family), and the `satisfies`
// check keeps every member inside the `EventOrigin` union from ./type.ts.
import { INTENT_VIA, ORIGIN_KIND, PROGRAMMATIC_VIA, SYSTEM_VIA } from "./const.js";
import type { EventOrigin } from "./type.js";

const EVENT_ORIGIN = {
  /** A panel/user gesture wrote the fact (a checkbox, a slider, a mode pick). */
  PANEL: { kind: ORIGIN_KIND.INTENT, via: INTENT_VIA.PANEL },
  /** A host/programmatic write: a LayerApi call, the control's own state
   *  change or a core channel's projection pass. */
  PROGRAMMATIC: { kind: ORIGIN_KIND.PROGRAMMATIC, via: PROGRAMMATIC_VIA.SELF },
  /** A control initialized a fact (first registration seeded the value). */
  INIT: { kind: ORIGIN_KIND.PROGRAMMATIC, via: PROGRAMMATIC_VIA.INIT },
  /** A control re-synced a fact after an external change. */
  REFRESH: { kind: ORIGIN_KIND.PROGRAMMATIC, via: PROGRAMMATIC_VIA.REFRESH },
  /** The framework tore the fact down: registry retirement, control removal. */
  TEARDOWN: { kind: ORIGIN_KIND.SYSTEM, via: SYSTEM_VIA.TEARDOWN },
  /** The framework reset the fact to its default. */
  RESET: { kind: ORIGIN_KIND.SYSTEM, via: SYSTEM_VIA.RESET },
} as const satisfies Record<string, EventOrigin>;

export { EVENT_ORIGIN };
