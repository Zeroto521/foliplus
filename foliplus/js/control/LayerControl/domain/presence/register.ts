// control/LayerControl/domain/presence/register — the layer registration entry points.
//
// Pure relocation from controller.ts (G5 create* + G10 registerLayer). The part
// holds no state: every controller port is injected, lazily where the original
// read the live field (host.*), so a notify that destroys the control mid-call
// still observes the same values as before the move.
import type { FilterCache } from "../filterCache.js";
import type { LayerOrchestration } from "../orchestration.js";
import {
  type EventOrigin,
  ORIGIN_KIND,
  PROGRAMMATIC_VIA,
  type SettledOperation,
  VIEW_CHANGE_HINT_KIND,
  type ViewChangeHint,
} from "#core/event/index.js";
import {
  COMMAND_TYPES,
  type Command,
  type CreateCanvasAPI,
  type CreateCanvasOpts,
  type CreateColorAPI,
  type CreateColorOpts,
  type CreateLayersAPI,
  type CreateLayersOpts,
  type LayerFactory,
  type LayerFilter,
  type LayerFilterModel,
  type LayerInfoRegistry,
  type LayerKind,
  type LayerRole,
  type RegisterLayerOpts,
  type StyleApply,
  invalidateFilterLeafSet,
} from "#core/layer/index.js";
import type { LayerInfo } from "#core/layer/model/layer.js";
import type { Debounced } from "#platform/debounce.js";
import type { Logger } from "#platform/type.js";
import * as CONST from "#control/LayerControl/const.js";
import { type ProjectionBatch, collectDeltas } from "#control/LayerControl/ui/apply.js";
import type { LayerUI } from "#control/LayerControl/ui/index.js";

interface PresenceRegisterDeps {
  factory: LayerFactory;
  log: Logger;
  T: (key: string) => string;
  domain: LayerOrchestration;
  registryOf: () => LayerInfoRegistry;
  uiOf: () => LayerUI | null;
  mapOf: () => L.Map;
  uiContainerOf: () => HTMLElement | null;
  pendingRegistrationsOf: () => LayerInfo[];
  /** The shared per-layer derived filter cache; registration invalidates it. */
  filterCache: FilterCache;
  injectGenericFilterCapability: (
    target: {
      filterProvider?: (() => LayerFilterModel | null) | null;
      filterSetter?: ((filter: LayerFilter | undefined) => void) | null;
      canvas?: HTMLCanvasElement | null;
      styleApply?: StyleApply | null;
      role?: LayerRole;
    },
    id: string,
  ) => void;
  debouncedEnforce: Debounced;
  beginOperation: () => SettledOperation;
  markRetirementReplacement: (id: string) => void;
  announceViewChange: (
    hints: readonly ViewChangeHint[],
    operation: SettledOperation,
    origin: EventOrigin,
  ) => void;
  stopOnFailure: (operation: SettledOperation) => void;
  replayStoredState: (id: string) => ProjectionBatch;
  invalidateDerived: () => void;
  emitLayerChange: (id: string, kind: LayerKind, operation: SettledOperation) => void;
  apply: (cmd: Command) => void;
  isRetired: (id: string, entry: LayerInfo) => boolean;
}

/** Zero-state part: the controller's registration methods over injected ports. */
const createPresenceRegister = (deps: PresenceRegisterDeps) => {
  const {
    factory,
    log,
    T,
    domain,
    registryOf,
    uiOf,
    mapOf,
    uiContainerOf,
    pendingRegistrationsOf,
    filterCache,
    injectGenericFilterCapability,
    debouncedEnforce,
    beginOperation,
    markRetirementReplacement,
    announceViewChange,
    stopOnFailure,
    replayStoredState,
    invalidateDerived,
    emitLayerChange,
    apply,
    isRetired,
  } = deps;
  // Lazy reads: the controller fields these mirror can change inside a notify
  // (destroy clears ui and the container), so a cached local would be wrong.
  const host = {
    get layerRegistry() {
      return registryOf();
    },
    get ui() {
      return uiOf();
    },
    get map() {
      return mapOf();
    },
    get uiContainer() {
      return uiContainerOf();
    },
  };
  // LayerAPI contract: createLayers / createCanvas delegate to the factory.
  const createLayers = (opts: CreateLayersOpts): CreateLayersAPI =>
    factory.createLayers(opts);
  const createCanvas = (opts: CreateCanvasOpts): CreateCanvasAPI =>
    factory.createCanvas(opts);
  const createColor = (opts: CreateColorOpts): CreateColorAPI =>
    factory.createColor(opts);

  const registerLayer = (opts: RegisterLayerOpts): HTMLElement | null => {
    if (!opts?.id) throw new Error(log.msg(T("id_required")));

    // Re-registering a user-deleted id is a RESTORE, not a refusal. Delete is
    // reversible: the order doc keeps the layer's node as a tombstone
    // (`OrderNode.tombstone`), and the PRESENT command below clears that marker,
    // so the layer returns to its saved slot.
    //
    // Keep the two "not displayed" words apart: `hidden` here is only the
    // delete marker derived from the doc tombstone. `suppressed` is the fold/role reason a row is
    // not shown (the deleted / dormant / suppressed reason set) and is never a
    // doc marker this path writes. The `isRetired` checks further down are
    // about this call's entry identity after a notify (a destroy or unregister
    // mid-flight), not a permanent ban on the id.

    // A layer's role is fixed for the id's whole lifetime — it picks the
    // z ladder, the attribution and basemap semantics, and which panel
    // role owns the row. Re-registering with a different role would be a
    // role change, which no code path models: the in-place upsert would
    // strand the row in the old role with a stale role boundary
    // (firstBaseIdx) and a partition invariant broken. Refuse before any
    // mutation — unregister first if the role really must change.
    const existingRole = host.layerRegistry.get(opts.id);
    if (existingRole && opts.role !== undefined && opts.role !== existingRole.role) {
      throw new Error(
        log.msg(
          `registerLayer: "${opts.id}" is registered as ${existingRole.role}; re-registering with role "${opts.role}" is a role change. Unregister the layer first, or register it under a new id.`,
        ),
      );
    }

    // Inject the generic filter capability for ordinary data layers. The
    // caller-explicit capability (Heatmap/Measure) wins; see the helper.
    injectGenericFilterCapability(opts, opts.id);
    // A (re-)registration can carry a different feature set than the one the
    // filter caches were built from: invalidate so the next probe/model
    // rebuilds. Cheap (no walk), and a first registration is a no-op bump
    // against the initial revision 0. The cache is controller-owned, so a
    // pre-attach registration invalidates the same instance the first read
    // will use.
    const staleFeatures = filterCache.invalidate(opts.id);
    invalidateFilterLeafSet(staleFeatures);

    const { layerInfo, hidden, mutation } = domain.registerEntry(
      opts,
      Boolean(host.ui),
    );
    // Runtime facts go in as one present command; its run step in
    // command/dispatch.ts uses the pure builder in command/present.ts. It seeds a declared folder idempotently and
    // restores a user-deleted tombstone in the same doc chain. The derived
    // mirror + registry still follow through the one apply funnel; persist:auto
    // writes only when the builder actually changed the doc.
    apply({
      type: COMMAND_TYPES.PRESENT,
      input: {
        id: layerInfo.id,
        role: layerInfo.role,
        folder: layerInfo.folder ?? null,
        baseInsert: opts.baseInsert ?? "top",
      },
      opts: { persist: "auto", force: true },
    });
    // The commit token reaches the factory inside `registerEntry`, at the
    // registry write point — the only place that knows the entry exists before
    // `materialize()`/pane work can throw. Nothing to forward from here.

    // If the layer was previously hidden by the user, keep it off the map on
    // re-entry so it isn't silently re-added by runtime re-registration. A
    // canvas-only hidden layer (no Leaflet layer, HIDDEN class carrier) is
    // handled by `applyIntentState` further below, which re-projects the hidden
    // intent and writes the carrier through the executor's single write path.
    if (!hidden && opts.layer && !host.map.hasLayer(opts.layer)) {
      host.map.addLayer(opts.layer);
    }

    const container = host.uiContainer;
    if (!container) {
      pendingRegistrationsOf().push(layerInfo);
      debouncedEnforce();
      return null;
    }

    const operation = beginOperation();
    if (host.ui) {
      // A replacement registered inside a retirement fan-out must be marked
      // directly — the old ITEM_ADDED/UPDATED listeners no longer exist.
      markRetirementReplacement(opts.id);
      if (mutation.kind === "insert") {
        // New row: the row is inserted by the membership view hint; the
        // stored-state projection is left to the single applyIntentState below.
        announceViewChange(
          [{ kind: VIEW_CHANGE_HINT_KIND.MEMBERSHIP, key: opts.id }],
          operation,
          {
            kind: ORIGIN_KIND.PROGRAMMATIC,
            via: PROGRAMMATIC_VIA.INIT,
          },
        );
      } else {
        // Re-registration is how the API says "this layer's content changed",
        // so the row's cached field list and resolved field are both stale.
        // It is not a membership change: the entry swap and the post-replay
        // refresh are two row hints, never a second insert.
        announceViewChange(
          [{ kind: VIEW_CHANGE_HINT_KIND.ROW, key: opts.id }],
          operation,
          {
            kind: ORIGIN_KIND.PROGRAMMATIC,
            via: PROGRAMMATIC_VIA.REFRESH,
          },
        );
      }
      // That view fan-out is this registration's first side effect: a throw
      // there dooms it, so stop before projecting state or announcing a layer
      // that is about to be rolled back.
      stopOnFailure(operation);
      // A stored dimension must be replayed on first registration too. Heatmap
      // and Measure register after LayerControl has attached, so this is the only
      // pass that reaches a late-arriving layer's own visibility, opacity, name
      // and order. On a re-registration it also re-applies opacity onto the fresh
      // layer/canvas object (no-op when the user never changed it).
      // The single replay entry (replay convergence): stored projection + name + order
      // + style dims + filter, in fixed order. Replaces the old two-site
      // applyIntentState(id)+filterHost.replay(id) pair so a new dimension cannot
      // be added to only one path.
      const moved = replayStoredState(opts.id);
      // Incremental: refresh only the new/updated row's cells instead of
      // re-scanning every row (initTypesAndVisibility is a full pass used on
      // attach/fold). Fires after applyIntentState so the row reflects the
      // fresh map state.
      announceViewChange(
        [{ kind: VIEW_CHANGE_HINT_KIND.ROW, key: opts.id }],
        operation,
        {
          kind: ORIGIN_KIND.PROGRAMMATIC,
          via: PROGRAMMATIC_VIA.REFRESH,
        },
      );
      // The registration changed row structure: the derived state (role
      // count / tri-state / tree connectors) is re-derived through the
      // barrier after the membership hint, so every view subscriber reads a
      // consistent panel. There is no second role-count event to publish.
      invalidateDerived();
      // Defer z-order enforcement so batch registration coalesces into one pass.
      debouncedEnforce();
      // REFRESHED / GROUP_COUNT consumers can also throw: those failures are
      // recorded in the same operation, and the projection batch below would
      // broadcast a CHANGE for a registration that is already rolling back.
      stopOnFailure(operation);
      // The round goes out last — after the row insert, the count sync and the
      // order replay — so a subscriber that re-enters reads the settled panel:
      // full role count, correct row state. The batch carries the entry it ran
      // against, so a retire inside that notify cannot announce for a
      // replacement holding the same id.
      collectDeltas(host.ui, moved, operation);
      // A projection CHANGE consumer can throw too. The registration CHANGE
      // below is the last broadcast that claims "this layer now exists", so a
      // known failure must stop it here rather than after the fact.
      stopOnFailure(operation);

      // A subscriber can retire the entry inside that notify: a destroy takes
      // the container and the registry with it, and an unregister leaves the id
      // mapped to a different instance. Either way this registration is over —
      // the registration CHANGE would announce for an entry that no longer
      // exists, and the row lookup below would deref a null container.
      if (isRetired(opts.id, layerInfo)) {
        operation.throwIfFailed();
        return null;
      }
    }
    // Registration never writes the saved order: the slot this layer just took
    // is where attach timing put it, not a user order. Only an explicit
    // user reorder (drag, moveLayerUp/Down, bringLayerToFront) snapshots the
    // live order. A layer the user *did* arrange still replays here through
    // insertOverlayAt / applyIntentState above.
    emitLayerChange(opts.id, layerInfo.kind, operation);
    // The registration CHANGE can retire this registration the same way the
    // projection notify above can: a destroy takes the container and the
    // registry with it, an unregister or a re-registration with the same id
    // leaves the id mapped to a different instance. The retirement is re-checked
    // after that notify rather than cached before it — a cached node would be
    // handed back after the entry that produced it is gone, and a re-lookup
    // would return another instance's row for the same id.
    if (isRetired(opts.id, layerInfo)) {
      operation.throwIfFailed();
      return null;
    }
    // The row lookup uses the container captured before any notify. A teardown
    // in the notify above empties that node's content (`destroy` clears
    // innerHTML), so the lookup returns null the same way a re-read would —
    // without needing a branch that can never be taken.
    operation.throwIfFailed();
    return container.querySelector(`[${CONST.DATA.LAYER_ID}="${CSS.escape(opts.id)}"]`);
  };

  return { createLayers, createCanvas, createColor, registerLayer };
};

export { createPresenceRegister };
