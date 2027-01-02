// test/js/guard/kit/cacheExemptions - the burn-down list of mutable containers outside the cache registry.
//
// Every entry is count-exact by file and storage: a container that disappears
// leaves a stale entry (the registry validator fails), and a new container must
// be registered or exempted with a reason. The list is data only; the scanner
// and the rules live in invariantRegistry.ts.
//
// An exemption is one of three kinds, and the reason says which: an ownership
// book (lifecycle state whose writes are paired by a protocol), an asserted
// derived index (a source plus a mirror validated by the module's own
// assertConsistent), or a static lookup table built once at load. "Not a
// derived cache" alone is not a reason - it hides which of the three it is.

/** A container deliberately outside the registry. Burn-down: a gone one is stale. */
type CacheExemption = {
  readonly cache: string;
  readonly reason: string;
};

const CACHE_EXEMPTIONS: readonly CacheExemption[] = [
  {
    cache: "foliplus/js/control/LayerControl/controller.ts|this.attributedOwner",
    reason:
      "controller-owned runtime state; its writes follow the controller lifecycle, not a derived value",
  },
  {
    cache: "foliplus/js/control/LayerControl/controller.ts|this.capabilitySnapshot",
    reason:
      "controller-owned runtime state; its writes follow the controller lifecycle, not a derived value",
  },
  {
    cache: "foliplus/js/control/LayerControl/controller.ts|this.filterProbe",
    reason:
      "controller-owned runtime state; its writes follow the controller lifecycle, not a derived value",
  },
  {
    cache: "foliplus/js/control/LayerControl/controller.ts|this.layerRowById",
    reason:
      "controller-owned runtime state; its writes follow the controller lifecycle, not a derived value",
  },
  {
    cache: "foliplus/js/control/LayerControl/declared/key.ts|caches",
    reason: "declaration parse memo and its one-shot warning memo",
  },
  {
    cache: "foliplus/js/control/LayerControl/declared/key.ts|warned",
    reason: "declaration parse memo and its one-shot warning memo",
  },
  {
    cache: "foliplus/js/control/LayerControl/domain/filterCache.ts|this.rows",
    reason:
      "derived filter memo (feature snapshot + content revision); rebuilt on demand, never authoritative",
  },
  {
    cache: "foliplus/js/control/LayerControl/domain/layerIntentStore.ts|this.rows",
    reason: "the intent store itself; its rows are the single intent state",
  },
  {
    cache: "foliplus/js/control/LayerControl/label/index.ts|this.canvases",
    reason: "label renderer bookkeeping (canvas, plan and alpha state)",
  },
  {
    cache: "foliplus/js/control/LayerControl/label/index.ts|this.labelsByLayer",
    reason: "label renderer bookkeeping (canvas, plan and alpha state)",
  },
  {
    cache: "foliplus/js/control/LayerControl/label/index.ts|this.layerAlphas",
    reason: "label renderer bookkeeping (canvas, plan and alpha state)",
  },
  {
    cache: "foliplus/js/control/LayerControl/label/index.ts|this.planByLayer",
    reason: "label renderer bookkeeping (canvas, plan and alpha state)",
  },
  {
    cache: "foliplus/js/control/LayerControl/label/index.ts|this.config",
    reason:
      "ownership book: the label manager's per-layer config record; setConfig/deleteConfig own its writes and the manager lifecycle owns its lifetime",
  },
  {
    cache: "foliplus/js/control/LayerControl/label/index.ts|this.resolvedFieldCache",
    reason:
      "derived field memo: the field each layer's labels read, resolved from its config and features and dropped when either changes; never authoritative",
  },
  {
    cache: "foliplus/js/control/LayerControl/label/index.ts|this.declared",
    reason:
      "static lookup table: normalized author declarations read once from the static CONF at construction, then only read",
  },
  {
    cache: "foliplus/js/control/LayerControl/ui/apply.ts|appliedRows",
    reason:
      "per-ui last-write projection memo; a diff baseline rebuilt from the map, dropped on delete",
  },
  {
    cache: "foliplus/js/control/LayerControl/ui/apply.ts|authorOpacityBase",
    reason: "author-fact snapshot and repaint revision memo",
  },
  {
    cache: "foliplus/js/control/LayerControl/ui/apply.ts|authorZoomBounds",
    reason: "author-fact snapshot and repaint revision memo",
  },
  {
    cache: "foliplus/js/control/LayerControl/ui/index.ts|this.authorDefaults",
    reason:
      "author-default overrides for ids without a registry declaration (color basemap hidden policy)",
  },
  {
    cache:
      "foliplus/js/control/LayerControl/ui/listPanel/index.ts|this.authorFoldedFolders",
    reason: "author fold snapshot read by the fold resolver",
  },
  {
    cache: "foliplus/js/control/LayerControl/ui/listPanel/railAdapter.ts|adapters",
    reason: "per-ui rail adapter registry",
  },
  {
    cache: "foliplus/js/control/LayerControl/ui/listPanel/railSurfaceSync.ts|listeners",
    reason: "per-surface listener registry",
  },
  {
    cache: "foliplus/js/control/LayerControl/ui/listPanel/rowView.ts|paintedMarkup",
    reason: "painted-markup memo for DOM rows",
  },
  {
    cache:
      "foliplus/js/control/LayerControl/ui/overlayPanel/openSurface.ts|surfaceClosers",
    reason: "the one open-surface state machine and its closer table",
  },
  {
    cache: "foliplus/js/control/LayerControl/ui/overlayPanel/openSurface.ts|surfaces",
    reason: "the one open-surface state machine and its closer table",
  },
  {
    cache: "foliplus/js/control/LayerControl/ui/panelController.ts|attached",
    reason: "panel controller bookkeeping (internals, wires, destroyed, attached)",
  },
  {
    cache:
      "foliplus/js/control/LayerControl/ui/panelController.ts|destroyedControllers",
    reason:
      "panel controller bookkeeping (internals, wires, destroyedControllers, attached)",
  },
  {
    cache: "foliplus/js/control/LayerControl/ui/panelController.ts|internals",
    reason: "panel controller bookkeeping (internals, wires, destroyed, attached)",
  },
  {
    cache: "foliplus/js/control/LayerControl/ui/panelController.ts|wires",
    reason: "panel controller bookkeeping (internals, wires, destroyed, attached)",
  },
  {
    cache: "foliplus/js/control/LayerControl/ui/style/dimensionRegistry.ts|registry",
    reason: "style application bookkeeping owned by the style bag",
  },
  {
    cache: "foliplus/js/control/LayerControl/ui/style/fillValue.ts|inferredKindWarned",
    reason: "style application bookkeeping owned by the style bag",
  },
  {
    cache: "foliplus/js/control/LayerControl/ui/style/icon.ts|iconRowByUi",
    reason: "style application bookkeeping owned by the style bag",
  },
  {
    cache: "foliplus/js/control/LayerControl/ui/style/label.ts|fieldCache",
    reason: "per-ui label-field memo; recomputed on the next read after invalidation",
  },
  {
    cache: "foliplus/js/control/LayerControl/ui/style/pin.ts|pins",
    reason: "style application bookkeeping owned by the style bag",
  },
  {
    cache: "foliplus/js/control/LayerControl/ui/style/replay.ts|replays",
    reason: "style application bookkeeping owned by the style bag",
  },
  {
    cache: "foliplus/js/control/LayerControl/ui/style/size.ts|authorRadius",
    reason: "style application bookkeeping owned by the style bag",
  },
  {
    cache:
      "foliplus/js/control/LayerControl/ui/style/styleBag.ts|applyFailureReporters",
    reason: "style application bookkeeping owned by the style bag",
  },
  {
    cache: "foliplus/js/control/LayerControl/ui/style/styleBag.ts|applySchedulers",
    reason: "style application bookkeeping owned by the style bag",
  },
  {
    cache: "foliplus/js/control/LayerControl/ui/style/styleBag.ts|authorStyleBase",
    reason: "style application bookkeeping owned by the style bag",
  },
  {
    cache:
      "foliplus/js/control/LayerControl/ui/style/valuePaint.ts|degradedHintedLayers",
    reason: "style application bookkeeping owned by the style bag",
  },
  {
    cache: "foliplus/js/core/layer/model/order.ts|digitIndex",
    reason:
      "static reverse lookup of DIGITS, built once at module load and only read afterwards; not mutable layer state and not a derived cache",
  },
  {
    cache: "foliplus/js/core/layer/model/order.ts|intIndex",
    reason:
      "static reverse lookup of INT_DIGITS, built once at module load and only read afterwards; not mutable layer state and not a derived cache",
  },
  {
    cache: "foliplus/js/core/layer/runtime/change.ts|channels",
    reason:
      "per-owner intent channel registry; the baseline and revision live inside the channel, not in a derived cache",
  },
  {
    cache: "foliplus/js/core/layer/runtime/change.ts|this.baseline",
    reason:
      "the last resolved visible intent per layer id; the one diff source, not a derived cache",
  },
  {
    cache: "foliplus/js/core/layer/runtime/change.ts|this.revisions",
    reason:
      "cross-event revision per registry entry; shares the entry's lifetime, not a derived cache",
  },
  {
    cache: "foliplus/js/core/layer/runtime/pane.ts|this.childOwners",
    reason:
      "ownership book: child layer stamp -> owning parent stamp, written by rememberChildOwnership and deleted by the matching forget paths; not a derived cache",
  },
  {
    cache: "foliplus/js/core/layer/runtime/pane.ts|this.paneSpecs",
    reason:
      "ownership book: pane name -> registered spec, written by registerPaneSpecs and deleted with the pane; not a derived cache",
  },
  {
    cache: "foliplus/js/core/layer/runtime/paneLedger.ts|this.leasesByName",
    reason:
      "ownership book: pane name -> live lease, written only by the ledger's acquire/release protocol; not a derived cache",
  },
  {
    cache: "foliplus/js/core/layer/runtime/paneLedger.ts|this.ownedNames",
    reason:
      "ownership book: the names this ledger created, kept beside leasesByName by the same acquire/release protocol; not a derived cache",
  },
  {
    cache: "foliplus/js/core/layer/runtime/surfaceIndex.ts|this.byId",
    reason:
      "asserted derived index: the authoritative id -> surface direction, with the stamp edge derived from it; both directions are checked by SurfaceIndex.assertConsistent(registryIds), not by an invalidation",
  },
  {
    cache: "foliplus/js/core/layer/runtime/surfaceIndex.ts|this.byStamp",
    reason:
      "asserted derived index: L.stamp -> surface mirror written together with byId by register/delete/clear and dropped alone by deleteByStamp/deleteByLayer (the teardown path), validated by SurfaceIndex.assertConsistent(registryIds); not a cache with an invalidation",
  },
  {
    cache: "foliplus/js/core/layer/runtime/layerRegistry.ts|nestedFolderReports",
    reason:
      "one-shot warning memo: the nested-folder declaration reported once per layer+declaration, bounded and cleared wholesale like the Python shared warning filter; not a derived cache",
  },
];

export { CACHE_EXEMPTIONS };
export type { CacheExemption };
