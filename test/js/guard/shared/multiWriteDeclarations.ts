// test/js/guard/shared/multiWriteDeclarations - the disposition of every storage
// multiWriteStorage discovers: one commit funnel, one revision gate, or an
// exemption whose reason explains why the writers cannot contradict.
//
// A funnel or revision row may also pin a storage the scanner does not find
// multi-write today: the pin turns a new second writer red even when that
// writer only resets. An exemption is only valid for a real hit.
//
// `producers` is the exact set the scanner must find, not prose: a new write
// path, a renamed one, a misspelling or a duplicate all fail. The reason stays
// an explanation and never carries the enumeration.

/** How a multi-write storage stays consistent. */
type StorageDisposition =
  /** Every write runs through the one declared commit function. */
  | {
      readonly kind: "funnel";
      readonly funnels: readonly string[];
      readonly reason: string;
    }
  /** Every read validates a revision before trusting the stored value. */
  | {
      readonly kind: "revision";
      readonly revision: string;
      readonly checkedIn: readonly string[];
      readonly reason: string;
    }
  /** Neither shape applies; the reason must say why the writes cannot
   *  contradict each other. An exemption is only valid for a real hit. */
  | { readonly kind: "exempt"; readonly reason: string };

/** One storage under declared governance. `funnel` and `revision` rows may also
 *  pin a storage the scanner does not currently find multi-write (a deliberate
 *  single commit point); an `exempt` row may not. */
type StorageDeclaration = {
  readonly file: string;
  readonly storage: string;
  /** Every function the scanner must find producing a value for it. Compared
   *  as an exact set: missing, extra and duplicate names all fail. */
  readonly producers: readonly string[];
  readonly disposition: StorageDisposition;
};
const STORAGE_DECLARATIONS: readonly StorageDeclaration[] = [
  // --- A1 LayerRegistry: #2483 made commitItems the one commit point. ----
  {
    file: "foliplus/js/core/layer/runtime/layerRegistry.ts",
    storage: "this.list",
    producers: ["commitItems"],
    disposition: {
      kind: "funnel",
      funnels: ["commitItems"],
      reason:
        "commitItems validates ids and the overlay/base partition, writes the validated list in place and rebuilds every index from it before a reader can run; no other method mutates list",
    },
  },
  {
    file: "foliplus/js/core/layer/runtime/layerRegistry.ts",
    storage: "this.byId",
    producers: ["commitItems"],
    disposition: {
      kind: "funnel",
      funnels: ["commitItems"],
      reason:
        "commitItems replaces byId with the map built from the same validated list it just stored, so a reader never sees an id that list does not contain",
    },
  },
  {
    file: "foliplus/js/core/layer/runtime/layerRegistry.ts",
    storage: "this.positionById",
    producers: ["commitItems"],
    disposition: {
      kind: "funnel",
      funnels: ["commitItems"],
      reason:
        "commitItems clears and refills positionById from the validated list in one pass; a position outside it would mean a second writer, which the pin forbids",
    },
  },
  {
    file: "foliplus/js/core/layer/runtime/layerRegistry.ts",
    storage: "this.baseIndex",
    producers: ["commitItems"],
    disposition: {
      kind: "funnel",
      funnels: ["commitItems"],
      reason:
        "commitItems computes baseIndex while walking the same validated list, so the first-base answer and the list cannot disagree",
    },
  },
  // --- Revision gates: the reader validates a counter before trusting it. --
  {
    file: "foliplus/js/control/LayerControl/domain/filterCache.ts",
    storage: "this.rows",
    producers: ["row"],
    disposition: {
      kind: "revision",
      revision: "row.revision",
      checkedIn: ["getFresh", "deleteFeatures"],
      reason:
        "getFresh answers only when row.builtRevision === row.revision and deleteFeatures drops a row only at revision 0; invalidate is the one bump, setFeatures stamps builtRevision from it",
    },
  },
  {
    file: "foliplus/js/core/layer/runtime/change.ts",
    storage: "this.revisions",
    producers: ["claim"],
    disposition: {
      kind: "revision",
      revision: "this.revisions",
      checkedIn: ["publishIntent"],
      reason:
        "publishIntent drops the INTENT half unless this.revisions still holds the claimed revision; claim is the only writer, so a superseded round cannot deliver an older intent",
    },
  },
  {
    file: "foliplus/js/control/MeasureControl/mode/marker.ts",
    storage: "bindPinDrag::generation",
    producers: ["onEnd", "bindPinDrag"],
    disposition: {
      kind: "revision",
      revision: "generation",
      checkedIn: ["onEnd"],
      reason:
        "onEnd captures the generation it bumped and the detached geocode callback returns unless that captured value still equals generation; bindPinDrag's cleanup bumps it once more to invalidate any in-flight lookup",
    },
  },
  // --- Audited exemptions. ------------------------------------------------
  {
    file: "foliplus/js/control/LayerControl/label/canvas.ts",
    storage: "this.canvas",
    producers: ["setVisible", "resize"],
    disposition: {
      kind: "exempt",
      reason:
        "setVisible toggles the canvas visibility and resize sets its pixel size; both mutate properties of the one DOM node created in the constructor - it is a DOM handle, not a cache with a derived mirror",
    },
  },
  {
    file: "foliplus/js/control/LayerControl/controller.ts",
    storage: "this.retirementReplacements",
    producers: ["retirementReplacementsSet", "markRetirementReplacement"],
    disposition: {
      kind: "exempt",
      reason:
        "retirementReplacementsSet installs or clears the whole per-round set and markRetirementReplacement only adds one id to it; both run on the controller's single thread inside one apply round and readers ask membership only",
    },
  },
  {
    file: "foliplus/js/control/LayerControl/controller.ts",
    storage: "this.orderDocValue",
    producers: ["setOrderDoc", "assign"],
    disposition: {
      kind: "exempt",
      reason:
        "setOrderDoc is the boot seed before the panel exists and assign is the dispatch port; both replace the complete OrderDoc, never a field, so a reader sees the old or the new document",
    },
  },
  {
    file: "foliplus/js/control/LayerControl/controller.ts",
    storage: "this.applyQueue",
    producers: ["applyCommand", "drainApplyQueue"],
    disposition: {
      kind: "exempt",
      reason:
        "applyCommand only pushes a re-entrant command and drainApplyQueue only shifts from the front; the pair is a FIFO drained before applyInFlight is released, so no entry is lost or run twice",
    },
  },
  {
    file: "foliplus/js/control/LayerControl/controller.ts",
    storage: "this.lastView",
    producers: ["commit", "repair"],
    disposition: {
      kind: "exempt",
      reason:
        "commit publishes the facade's settled view and repair republishes that same facade view after a failed effect; both write a complete view together with folderViewValue, so the pair cannot diverge",
    },
  },
  {
    file: "foliplus/js/control/LayerControl/controller.ts",
    storage: "this.folderViewValue",
    producers: ["commit", "repair"],
    disposition: {
      kind: "exempt",
      reason:
        "commit and repair both derive it from the view they just stored in lastView (view.folderView) in the same statement sequence; no writer updates the folder mirror without its view",
    },
  },
  {
    file: "foliplus/js/control/LayerControl/label/index.ts",
    storage: "this.lastPlanned",
    producers: ["refresh", "refreshLayer", "refreshPan"],
    disposition: {
      kind: "exempt",
      reason:
        "refresh, refreshLayer and refreshPan rebuild the plan and its origins together; clearLabels, destroy and dropCanvas reset both. The pair is one plan mirrored in two fields with no single commit yet - convergence is pending and this exemption must be removed with it",
    },
  },
  {
    file: "foliplus/js/control/LayerControl/label/index.ts",
    storage: "this.planOrigins",
    producers: ["refresh", "refreshLayer", "refreshPan"],
    disposition: {
      kind: "exempt",
      reason:
        "refresh, refreshLayer and refreshPan write it next to lastPlanned in every branch; the reset paths clear both. Two Maps mirror one plan, so the pairing is the invariant - a convergence refactor is pending",
    },
  },
  {
    file: "foliplus/js/control/LayerControl/label/index.ts",
    storage: "this.cachedSpec",
    producers: ["refresh", "layerSpec"],
    disposition: {
      kind: "exempt",
      reason:
        "refresh and layerSpec both use ??= on one shared spec: the first successful CSS read wins and neither site overwrites a different value, so they read the same container tokens",
    },
  },
  {
    file: "foliplus/js/control/LayerControl/ui/focus/pane.ts",
    storage: "bringFocusedLayerToFront::restores",
    producers: ["lift", "liftZ", "bringFocusedLayerToFront"],
    disposition: {
      kind: "exempt",
      reason:
        "bringFocusedLayerToFront creates a fresh restore list per call; lift and liftZ only append their own undo step and the list is handed to focusedPaneRestores at the end. Writes append, never replace",
    },
  },
  {
    file: "foliplus/js/control/LayerControl/ui/scope.ts",
    storage: "createScope::steps",
    producers: ["step", "unsubscribe", "dispose"],
    disposition: {
      kind: "exempt",
      reason:
        "step appends a teardown, unsubscribe removes exactly the wrapped one and dispose drains the list once after marking the scope disposed; all three go through the scope's own protocol, so the array is the source",
    },
  },
  {
    file: "foliplus/js/control/MeasureControl/mode/base.ts",
    storage: "this.previewLayers",
    producers: ["addPreview", "removePreview"],
    disposition: {
      kind: "exempt",
      reason:
        "addPreview pushes and removePreview splices the same layer it also removes from the Leaflet group; clearPreviews is a reset. The array is the preview inventory the two methods keep in step with the map",
    },
  },
  {
    file: "foliplus/js/control/MeasureControl/mode/distance.ts",
    storage: "this.modeCleanup",
    producers: ["start", "finishDist"],
    disposition: {
      kind: "exempt",
      reason:
        "start installs the one cleanup closure and finishDist consumes it and replaces it with a no-op; the field is a single-slot teardown handle and both sites assign a complete function",
    },
  },
  {
    file: "foliplus/js/control/MeasureControl/mode/polygon.ts",
    storage: "this.modeCleanup",
    producers: ["start", "finishPoly"],
    disposition: {
      kind: "exempt",
      reason:
        "start installs the one cleanup closure and finishPoly consumes it and replaces it with a no-op; the field is a single-slot teardown handle and both sites assign a complete function",
    },
  },
  {
    file: "foliplus/js/control/MeasureControl/mode/polygon.ts",
    storage: "start::segLabels",
    producers: ["finishPoly", "onPolyClick"],
    disposition: {
      kind: "exempt",
      reason:
        "the list is created per measuring session in start; finishPoly and onPolyClick only append that session's segment labels and the finish path removes them from the map. Both write the same growing list",
    },
  },
  {
    file: "foliplus/js/control/MeasureControl/store.ts",
    storage: "this.list",
    producers: ["hydrate", "add", "remove", "clear"],
    disposition: {
      kind: "exempt",
      reason:
        "hydrate, add, remove and clear are the store's public mutators over its authoritative list; every one persists the same array and no derived copy is kept beside it",
    },
  },
  {
    file: "foliplus/js/control/SearchControl/index.ts",
    storage: "this.inp",
    producers: ["createDOM", "setMode"],
    disposition: {
      kind: "exempt",
      reason:
        "createDOM assigns the one input node and setMode only rewrites its placeholder and value properties; it is a UI handle, not derived state with a second representation",
    },
  },
  {
    file: "foliplus/js/control/SearchControl/index.ts",
    storage: "this.modeBtn",
    producers: ["createDOM", "initState", "setMode"],
    disposition: {
      kind: "exempt",
      reason:
        "createDOM assigns the one button node, initState reads it and setMode rewrites its icon, title and click handler; all writers address the same DOM element, so no value can go stale",
    },
  },
  {
    file: "foliplus/js/control/SearchControl/index.ts",
    storage: "this.mode",
    producers: ["initState", "setMode"],
    disposition: {
      kind: "exempt",
      reason:
        "initState seeds the configured mode once and immediately normalizes through setMode; setMode is the only later writer and both assign a complete SearchType",
    },
  },
  {
    file: "foliplus/js/core/controlIdentity.ts",
    storage: "registerOwner::bindings",
    producers: ["registerOwner", "release"],
    disposition: {
      kind: "exempt",
      reason:
        "registerOwner builds a per-call capability list and release unwinds it only in the catch of that same call; the list never outlives the call, so registerOwner and release are one acquire/release transaction",
    },
  },
  {
    file: "foliplus/js/core/event/eventBus.ts",
    storage: "this.failure",
    producers: ["emit", "emitSuperseding", "absorb"],
    disposition: {
      kind: "exempt",
      reason:
        "emit, emitSuperseding and absorb all use ??= on a write-once latch: the first failure wins and no site overwrites it, so the writers cannot disagree; hasFailure and throwIfFailed only read it",
    },
  },
  {
    file: "foliplus/js/core/interaction/interactionManager.ts",
    storage: "this.shortcuts",
    producers: [
      "register",
      "retire",
      "unregisterRegistration",
      "unregisterAllInstances",
    ],
    disposition: {
      kind: "exempt",
      reason:
        "shortcuts is the registration registry itself: register appends, retire splices one, unregisterRegistration and unregisterAllInstances filter, clear empties; each mutation detaches exactly the listeners of the entries it removes",
    },
  },
  {
    file: "foliplus/js/core/layer/model/default.ts",
    storage: "defaultDoc::nodes",
    producers: ["appendRoot", "appendChild"],
    disposition: {
      kind: "exempt",
      reason:
        "defaultDoc builds one nodes map per call; appendRoot and appendChild only add a new key to it and the map is returned at the end. It is per-call construction state, not a cache shared across calls",
    },
  },
  {
    file: "foliplus/js/core/layer/runtime/filterStore.ts",
    storage: "createFilterStore::adapterStack",
    producers: ["setAdapter", "releaseAdapter"],
    disposition: {
      kind: "exempt",
      reason:
        "adapterStack is the binding stack: setAdapter pushes and releaseAdapter splices exactly the released adapter. Both are one single-threaded bind protocol and every read uses the top or memorySeam",
    },
  },
  {
    file: "foliplus/js/core/layer/runtime/filterStore.ts",
    storage: "createFilterStore::persistence",
    producers: ["setAdapter", "releaseAdapter"],
    disposition: {
      kind: "exempt",
      reason:
        "persistence is the shadow of adapterStack's top ?? memorySeam; setAdapter and releaseAdapter are its only writers and both recompute it after every stack change, resetting the transient tracking before they return. A single working-copy refactor is the pending convergence",
    },
  },
  {
    file: "foliplus/js/core/leaflet/mapSync.ts",
    storage: "bindMapSync::handlers",
    producers: ["add", "bindMapSync"],
    disposition: {
      kind: "exempt",
      reason:
        "bindMapSync creates the handler list and its add helper pushes exactly the pairs it registers on the map; the returned teardown iterates the same list, so both writers append and no entry is removed before teardown",
    },
  },
  {
    file: "foliplus/js/core/layer/runtime/layerSurface.ts",
    storage: "this.capabilities",
    producers: ["refreshCapabilities", "auditCarrier"],
    disposition: {
      kind: "exempt",
      reason:
        "refreshCapabilities replaces the whole snapshot from detectCapabilities and auditCarrier patches the probed fields immediately after; both write one complete capability object, never a second copy",
    },
  },
  {
    file: "foliplus/js/core/persistence/record.ts",
    storage: "applyPendingOp::next",
    producers: ["settleGroup", "applyPendingOp"],
    disposition: {
      kind: "exempt",
      reason:
        "next is a per-call working copy: applyPendingOp builds it and settleGroup folds the group's nodes into it before applyPendingOp commits it; it never outlives the call, so the two writers are two phases of one operation",
    },
  },
  {
    file: "foliplus/js/platform/timer.ts",
    storage: "createTimers::live",
    producers: ["schedule", "timeout"],
    disposition: {
      kind: "exempt",
      reason:
        "live is the timer registry itself: schedule and timeout/raf set a name, fire and release delete it, dispose clears it. Every mutation is paired with the timer it starts or cancels and names() only snapshots the keys",
    },
  },
];

export { STORAGE_DECLARATIONS };
export type { StorageDeclaration, StorageDisposition };
