// core/layer/command/apply — the single order-apply pipeline.
//
// Sequenced from the controller so the order doc has one write funnel: no-op
// gate, assign, one resolve, commit, normalize/persist/rebuild, publish. Every
// side effect is an injected port; this module is pure core (no DOM/Leaflet).
import type { LayerRecord, OrderDoc } from "../model/type.js";
import {
  type OrderView,
  resolveOrderView as resolveOrderViewOf,
} from "../resolve/view.js";
import { runEffects } from "./effect.js";
import type { ViewChangeHint } from "#core/event/index.js";

/** `auto` persists only when the run step actually changed the doc. The table
 *  is the only source of the string: the union indexes it and every
 *  construction / compare uses its member. */
const PERSIST_MODE = {
  AUTO: "auto",
} as const;

type PersistMode = boolean | (typeof PERSIST_MODE)[keyof typeof PERSIST_MODE];

interface ApplyOptions {
  /** `auto` persists only when the run step actually changed the doc. */
  persistMode: PersistMode;
  /** Replay the whole sequence even when `next` is the current reference.
   *  Reserved for an explicit recalculation; an ordinary command leaves it
   *  unset so a pure document-to-document no-op stays free. */
  force?: boolean;
}

interface ApplyPorts {
  /** The exact document reference last committed through this port.
   *
   *  Apply's no-op gate is reference equality (`next === current`), not a
   *  deep compare: a deep compare costs O(doc) on every command and can call
   *  two different documents "equal" when their identity is what the
   *  persistence and view layers rely on. A port must therefore return the
   *  same reference while nothing changed; a fresh object with equal content
   *  is treated as a real change and re-runs the sequence. `opts.force` is
   *  the controlled replay hook for a caller that needs the sequence anyway. */
  current: OrderDoc;
  layers: readonly LayerRecord[];
  assign(doc: OrderDoc): void;
  commit(view: OrderView): void;
  normalizeGroups(z: string[]): void;
  persist(): void;
  /** Allocate the one view version for this resolve. Monotonic, once per apply. */
  nextViewVersion(): number;
  /** Lets the core skip hint work for a channel nobody subscribes to. */
  hasViewChangedListeners(): boolean;
  rebuild(version: number): void;
  publish(version: number, hints: readonly ViewChangeHint[]): void;
  /** Re-derive the panel from the written doc after one effect threw. Must be
   *  idempotent: it neither allocates a version nor emits. Best effort only. */
  repair?(input: { effect: string; error: unknown; view: OrderView }): void;
}

/** One apply's answer: the written doc and its resolved view, or null for a
 *  same-reference no-op (the caller keeps the same doc/view objects and skips
 *  every port). Named because the command outcome carries it across the funnel. */
type ApplyResult = { doc: OrderDoc; view: OrderView } | null;

/** Apply one document through the one effect sequence. */
const applyOrder = (
  next: OrderDoc,
  opts: ApplyOptions,
  ports: ApplyPorts,
): ApplyResult => {
  if (next === ports.current && !opts.force) return null;
  // Presence is produced by the resolve, not injected by the command layer:
  // one facade resolve per apply, no second presence set that could drift from the view.
  const view = runEffects({
    next,
    options: opts,
    ports,
    resolve: () => resolveOrderViewOf(next, ports.layers),
  });
  return { doc: next, view };
};

export type { ApplyOptions, ApplyPorts, ApplyResult, PersistMode };
export { PERSIST_MODE, applyOrder };
