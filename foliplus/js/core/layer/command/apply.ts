// core/layer/command/apply — the single order-apply pipeline.
//
// Sequenced from the controller so the order doc has one write funnel: no-op
// gate, assign, one resolve, commit, normalize/persist/rebuild, publish. Every
// side effect is an injected port; this module is pure core (no DOM/Leaflet).
import type { OrderDoc } from "../model/doc.js";
import type { LayerInfo } from "../model/layer.js";
import {
  type OrderView,
  resolveOrderView as resolveOrderViewOf,
} from "../resolve/view.js";
import { runEffects } from "./effect.js";
import type { ViewChangeHint } from "#core/event/index.js";

interface ApplyOpts {
  /** `auto` persists only when the run step actually changed the doc. */
  persist: boolean | "auto";
  force?: boolean;
}

interface ApplyPorts {
  current: OrderDoc;
  layers: readonly LayerInfo[];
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
}

/** Apply one document. Returns null for a same-reference no-op; the caller
 *  keeps the same doc/view objects and skips every port. The result shape is
 *  inline because no consumer ever named it. */
const applyOrder = (
  next: OrderDoc,
  opts: ApplyOpts,
  ports: ApplyPorts,
): { doc: OrderDoc; view: OrderView } | null => {
  if (next === ports.current && !opts.force) return null;
  // Presence is produced by the resolve, not injected by the command layer:
  // one facade resolve per apply, no second presence set that could drift from the view.
  const view = runEffects({
    next,
    opts,
    ports,
    resolve: () => resolveOrderViewOf(next, ports.layers),
  });
  return { doc: next, view };
};

export type { ApplyOpts, ApplyPorts };
export { applyOrder };
