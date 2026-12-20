// test/js/guard/shared/applyDomainRegistry - the three persisted domains of
// layer_doc, each with its one declared write entry and the guards that own it.
//
// The order domain has applyCommand; the intent domain has writeIntent; the ui
// domain (fold/panel open) still writes through its own helpers until it folds
// them into writeUiPreference, so its row is registered as planned. The table is
// the machine-readable boundary fact: a domain without an entry, or an owner
// guard that disappears from the guard tree, is a hole the meta-guard reports.

/** One persisted domain: store, the one allowed write entry, who persists it,
 *  and the guards that own the boundary today. */
type ApplyDomain = {
  readonly domain: "order" | "intent" | "ui";
  /** Store symbol and module. */
  readonly store: string;
  /** The one symbol allowed to reach the store's write surface. */
  readonly writeEntry: string;
  /** Who schedules the layer_doc write for this domain. */
  readonly persistFn: string;
  /** Guard stems (without .test.ts) that own this domain's boundary. */
  readonly ownerGuards: readonly string[];
  /** guarded = the entry exists and is pinned; planned = registered, not yet folded. */
  readonly status: "guarded" | "planned";
  readonly reason: string;
};

const APPLY_DOMAINS: readonly ApplyDomain[] = [
  {
    domain: "order",
    store: "OrderDoc (core/layer/model/doc.ts)",
    writeEntry: "applyCommand",
    persistFn: "persistOrderDoc",
    ownerGuards: ["order-write-funnel", "derived-field-write-points"],
    status: "guarded",
    reason: "the order document has one write funnel; persistence is a separate owner",
  },
  {
    domain: "intent",
    store: "LayerIntentStore (control/LayerControl/domain/layerIntentStore.ts)",
    writeEntry: "writeIntent",
    persistFn: "saveState",
    ownerGuards: ["derived-field-write-points"],
    status: "guarded",
    reason:
      "every store mutator dispatches through writeIntent; the guard pins the call shape",
  },
  {
    domain: "ui",
    store: "fold maps + panelOpen (fold/foldStore.ts, persistence/controlState.ts)",
    writeEntry: "writeUiPreference",
    persistFn: "saveState",
    ownerGuards: ["derived-field-write-points", "ui-state-not-in-doc"],
    status: "guarded",
    reason:
      "every ui preference write dispatches through writeUiPreference; the guard pins the call shape",
  },
];

export { APPLY_DOMAINS };
export type { ApplyDomain };
