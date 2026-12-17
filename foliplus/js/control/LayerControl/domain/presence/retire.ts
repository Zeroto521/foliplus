// control/LayerControl/domain/presence/retire — the layer retirement and delete transaction.
//
// Pure relocation from controller.ts (G13 unregister/retire/delete). The part
// holds no state: every controller port is injected, lazily where the original
// read the live field (host.*), so a notify that re-enters the controller
// observes the same values as before the move.
import { type createCounts } from "../count.js";
import type { FilterCache } from "../filterCache.js";
import type { LayerOrchestration } from "../orchestration.js";
import {
  EVENTS,
  type EventOrigin,
  ORIGIN_KIND,
  SYSTEM_VIA,
  type SettledOperation,
  VIEW_CHANGE_HINT_KIND,
  type ViewChangeHint,
} from "#core/event/index.js";
import {
  COMMAND_TYPES,
  type Command,
  FILTER_SOURCE,
  type FilterStore,
  type FolderView,
  type LayerInfoRegistry,
  type LayerKind,
  type OrderDoc,
  ROLE,
  type createLeafElementCache,
  type createLeafHiddenIndex,
  invalidateFilterLeafSet,
  isLeafKind,
  layerIdOf,
  layerKeyOf,
} from "#core/layer/index.js";
import type { LayerInfo } from "#core/layer/model/layer.js";
import { finalize } from "#platform/finalize.js";
import type { Logger } from "#platform/type.js";
import { finishSlidersIn } from "#ui/index.js";
import * as CONST from "#control/LayerControl/const.js";
import type { LabelManager } from "#control/LayerControl/label/index.js";
import type { LayerPersistence } from "#control/LayerControl/persistence/index.js";
import type { LayerUI } from "#control/LayerControl/ui/index.js";
import {
  type CursorRef,
  cursorRef,
  reconcileCursorByIdentity,
} from "#control/LayerControl/ui/listPanel/cursor.js";
import { clearDragState } from "#control/LayerControl/ui/listPanel/drag.js";

interface PresenceRetireDeps {
  log: Logger;
  domain: LayerOrchestration;
  registryOf: () => LayerInfoRegistry;
  uiOf: () => LayerUI | null;
  mapOf: () => L.Map;
  uiContainerOf: () => HTMLElement | null;
  folderViewOf: () => FolderView;
  orderDocOf: () => OrderDoc;
  retirementReplacementsOf: () => Set<string> | null;
  retirementReplacementsSet: (next: Set<string> | null) => void;
  hiddenIndex: ReturnType<typeof createLeafHiddenIndex>;
  leafClassCache: ReturnType<typeof createLeafElementCache>;
  filterProbe: Map<string, { revision: number; has: boolean }>;
  filterCache: FilterCache;
  filterStore: FilterStore;
  counts: ReturnType<typeof createCounts>;
  persistence: LayerPersistence;
  label: LabelManager;
  apply: (cmd: Command) => void;
  beginOperation: () => SettledOperation;
  announceViewChange: (
    hints: readonly ViewChangeHint[],
    operation: SettledOperation,
    origin: EventOrigin,
  ) => void;
  emitLayerChange: (id: string, kind: LayerKind, operation: SettledOperation) => void;
  invalidateDerived: () => void;
  dropOrderSlot: (id: string) => boolean;
  clearAllLayers: (layer: L.Layer | null) => void;
}

/** Zero-state part: the controller's retirement transaction over injected ports. */
const createPresenceRetire = (deps: PresenceRetireDeps) => {
  const {
    log,
    domain,
    registryOf,
    uiOf,
    mapOf,
    uiContainerOf,
    folderViewOf,
    orderDocOf,
    retirementReplacementsOf,
    retirementReplacementsSet,
    hiddenIndex,
    leafClassCache,
    filterProbe,
    filterCache,
    filterStore,
    counts,
    persistence,
    label,
    apply,
    beginOperation,
    announceViewChange,
    emitLayerChange,
    invalidateDerived,
    dropOrderSlot,
    clearAllLayers,
  } = deps;
  // Lazy reads: a retire notify can re-enter and change these fields.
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
    get folderView() {
      return folderViewOf();
    },
    get orderDoc() {
      return orderDocOf();
    },
    get retirementReplacements() {
      return retirementReplacementsOf();
    },
    set retirementReplacements(next: Set<string> | null) {
      retirementReplacementsSet(next);
    },
  };

  /**
   * Unregister and remove a layer from the map and panel.
   *
   * Generic teardown only — it never touches persisted user state. A layer
   * unregistering itself may simply be temporarily empty: HeatmapControl
   * unregisters its canvas when the data goes empty, and nothing about that
   * says the user's stored opacity, zoom range, or hidden state is wanted
   * back at the author default. Erasing stored state is an explicit user
   * action, and it has its own entry point: {@link deleteLayer}.
   *
   * @param {string} id - The layer ID previously passed to registerLayer().
   * @returns {boolean} true if layer was found and removed, false otherwise.
   */
  const unregisterLayer = (id: string): boolean => {
    const retired = retireEntry(id);
    if (!retired) return false;

    // The layer left the registry: its filter caches are stale and must
    // not answer for a re-registered layer with different data.
    filterProbe.delete(id);
    invalidateFilterLeafSet(filterCache.getFeatures(id)?.features);
    filterCache.drop(id);
    hiddenIndex.delete(id);
    leafClassCache.invalidate();
    // The count cache must not answer for a re-registered layer either, and
    // a long session of add/remove must not grow the two count maps forever.
    counts.forgetCount(id);

    const operation = beginOperation();
    // Presence changed (registry dropped the id) but the doc node stays as a
    // tombstone: re-derive the projection so the folder mirror/rows drop the
    // retired member. The absent command carries no doc; force re-applies the
    // unchanged doc so the registry follows the new presence.
    apply({
      type: COMMAND_TYPES.ABSENT,
      opts: { persist: false, force: true },
    });
    // Flush before any fan-out: the registry is already updated, and a
    // throwing consumer must not leave the persisted order listing the id.
    persistence.flushAll();
    announceRetirement(retired.layerInfo, operation);
    // A map-teardown error captured by retireEntry surfaces only after the
    // local ledger (persistence, events) has converged.
    if (retired.error) throw retired.error;
    operation.throwIfFailed();
    return true;
  };
  /** The panel row currently carrying this id, or null. */
  const findRow = (id: string): Element | null => {
    return (
      host.uiContainer?.querySelector(`[${CONST.DATA.LAYER_ID}="${CSS.escape(id)}"]`) ??
      null
    );
  };
  /** Remove one retired layer's panel row: finalise an in-flight slider edit,
   *  drop the row, and take the role header with it when the role empties.
   *  Split out of `retireEntry` so the teardown lists it as one named step —
   *  inline, this segment was the one a try/catch could silently skip.
   *
   *  Takes the row element, not the id: the registry entry is already gone when
   *  the steps run, so a listener inside `clear-layer-tree` can register the
   *  same id again and mount a second row. Re-querying by id here would delete
   *  the replacement's row; the element captured before the steps is the one
   *  this retirement owns. */
  const retireRow = (target: Element | null, layerInfo: LayerInfo): void => {
    if (!target) return;
    // Finalise an in-flight user edit before its panel leaves the DOM: the
    // drag value is the user's, not teardown state.
    finishSlidersIn(target);
    target.remove();
    const container = host.uiContainer;
    if (!container) return;
    // Check if the role is now empty and remove the toggle-all row if so.
    const role = layerInfo.role;
    const anchorSel =
      role === ROLE.BASE
        ? `${CONST.SEL.LEAF_ITEM}[${CONST.DATA.LAYER_TYPE}="${ROLE.BASE}"]:not([${CONST.DATA.LAYER_ID}="${CONST.SOLID_BASEMAP_ID}"])`
        : `${CONST.SEL.LEAF_ITEM}:not([${CONST.DATA.LAYER_TYPE}="${ROLE.BASE}"])`;
    // Keep the header while the role still owns a folder key: the
    // empty-folder cleanup button must stay reachable after the last layer
    // goes (hard constraint 1 / builder-4 ④). Only FOLDER keys count — a
    // root-layer entry (`layer:<id>`) in the order mirror is not a folder.
    const roleKeys = (host.folderView.order[role] ?? []).filter(
      key => layerIdOf(key) === null,
    );
    if (!container.querySelector(anchorSel) && roleKeys.length === 0) {
      container
        .querySelector(`.${CONST.CLASSES.TOGGLE_ALL}[${CONST.DATA.ROLE}="${role}"]`)
        ?.remove();
    }
  };
  /** Local retirement as one guaranteed-finalization pass: every throwable
   *  step runs isolated through `finalize` — a map-removal listener, a
   *  `clearLayers` `remove` event, a panel read that throws — and all local
   *  ledgers (drag, map membership, DOM row, cursor, label) converge
   *  before the first failure is handed back. The caller owes persistence and
   *  the retirement events; it rethrows after ITS commits have landed. */
  const retireEntry = (
    id: string,
  ): { layerInfo: LayerInfo; error?: unknown } | null => {
    const { layerInfo, layer } = domain.unregisterEntry(id);
    if (!layerInfo) return null;

    // The row is resolved first and by element: the registry entry is already
    // gone, so a `remove` handler inside `clear-layer-tree` can register this
    // id again and mount a fresh row — a later id lookup would delete the
    // replacement's row and leave the dead one behind.
    let row: Element | null = null;
    // Cursor identity is captured before the rows move, and re-homed after:
    // the removal shifts every later row's index, and the ledger must follow
    // the row it described, not the position. Removing the active row itself
    // clears the cursor and hands the tab stop to the first visible row —
    // the roving contract never lapses.
    let cursor: CursorRef = null;
    const failed = finalize(
      [
        // The hidden Set is a strong reference keyed by id: it must die with
        // the registry entry even on a retireEntry bypass.
        [
          "forget-hidden-set",
          () => {
            hiddenIndex.delete(id);
            leafClassCache.invalidate();
          },
        ],
        // A drag started with the retiring entry has no future: the source row
        // is about to leave the panel, and a native dragend off a detached
        // source cannot be relied on to bubble back. It is a throwable DOM
        // step like every other one, so it runs inside the pass — a failure
        // here must not skip the row, map or cursor convergence below. The
        // identity check re-reads the entry the registry just returned, so a
        // listener that re-registered the id mid-teardown cannot confuse it.
        [
          "cancel-drag",
          () => {
            const ui = host.ui;
            if (ui?.listPanel?.dragEntry === layerInfo) clearDragState(ui);
          },
        ],
        ["snapshot-row", () => (row = findRow(id))],
        [
          "snapshot-cursor",
          () => (cursor = host.ui?.listPanel ? cursorRef(host.ui) : null),
        ],
        [
          "detach-from-map",
          () => {
            if (layer && host.map.hasLayer(layer)) host.map.removeLayer(layer);
          },
        ],
        // A separate step, not part of the detach: `clearLayers()` fires Leaflet
        // `remove` events synchronously, so user code can throw here. Bundled,
        // it would be the one segment inside a step that still short-circuits.
        ["clear-layer-tree", () => layer && clearAllLayers(layer)],
        ["retire-row", () => retireRow(row, layerInfo)],
        [
          "reconcile-cursor",
          () => {
            if (host.ui?.listPanel) reconcileCursorByIdentity(host.ui, cursor);
          },
        ],
        // Nothing here writes persisted state. The rename and the per-layer
        // intent both survive this teardown, so a component that unregisters an
        // empty layer and registers it again comes back with the name and the
        // settings the user chose. Tear down the label RENDERING state; the
        // label config stays — it is part of that surviving intent (a flush after
        // this point must not erase `layers[id].label` from storage).
        ["unload-label", () => label.unloadLayer(id)],
      ],
      // Every failure is reported, not just the one handed to the caller: a
      // second failing step used to be invisible once the first was returned.
      failure => log.warn(`retire step "${failure.name}" threw`, failure.error),
    );
    return { layerInfo, error: failed.failures[0]?.error };
  };
  /** Queue the signals one retirement owes, in their established order.
   *  LAYER_CHANGE lands first for consumers that drop the layer off their own
   *  list; LAYER_REMOVED is the teardown signal itself. A user delete routes
   *  through deleteLayer, which owns the same retirement plus the permanent
   *  prune; component-owned clears emit LAYER_DELETED instead.
   *
   *  Every remaining event is gated on the operation's entry identity. A
   *  subscriber can re-register the same id inside an earlier event (most
   *  naturally inside this CHANGE), and can even unregister that replacement
   *  again before the fan-out ends — existence alone cannot tell the old
   *  operation that its retirement was consumed. Registration marks that
   *  replacement directly on the in-flight retirement set; once marked, no
   *  remaining retirement event fires —
   *  `LAYER_REMOVED` in particular promises "this entry left the registry"
   *  and must not be repeated for an id that was re-registered in between.
   *  Returns whether the full retirement was announced (used to gate the
   *  caller's post-announcement housekeeping). */
  const announceRetirement = (
    layerInfo: LayerInfo,
    operation: SettledOperation,
  ): boolean => {
    const id = layerInfo.id;
    const outerReplacements = host.retirementReplacements;
    const replacements = new Set<string>();
    host.retirementReplacements = replacements;
    try {
      const gate = (): boolean => {
        const current = host.layerRegistry.get(id);
        if (current !== undefined && current !== layerInfo) replacements.add(id);
        return !replacements.has(id) && host.layerRegistry.get(id) === undefined;
      };
      // No gate before the first event: retireEntry just removed the entry and
      // nothing has had a chance to re-register it yet. Every subsequent event
      // is gated.
      announceViewChange(
        [{ kind: VIEW_CHANGE_HINT_KIND.MEMBERSHIP, key: id }],
        operation,
        {
          kind: ORIGIN_KIND.SYSTEM,
          via: SYSTEM_VIA.TEARDOWN,
        },
      );
      if (!gate()) return false;
      // The row was just removed: rescan the role's count so the toggle-all
      // checkbox reflects the removal in the same frame. The barrier owns the
      // notification now (see invalidateDerived); a bare emit here would read
      // aggregates before the removal had settled into the registry.
      invalidateDerived();
      if (!gate()) return false;
      emitLayerChange(id, layerInfo.kind, operation);
      if (!gate()) return false;
      operation.emit(
        EVENTS.LAYER_REMOVED,
        { id },
        { kind: ORIGIN_KIND.SYSTEM, via: SYSTEM_VIA.TEARDOWN },
      );
      return true;
    } finally {
      host.retirementReplacements = outerReplacements;
    }
  };
  /**
   * Delete a layer: two semantics, dispatched by layer ownership.
   *
   * Component-owned layers (Measure, Heatmap) clear their data — no id is
   * retired, so the component can re-register after redraw. The event bus
   * carries the notification; the component owns the wipe.
   *
   * User-added layers are deleted for good: the order-doc node is marked
   * hidden (orderSuppress), so the registry refuses the id again, and the
   * per-layer stores that key by layer id — the rename, the label config,
   * the intent row — are pruned. Only a user who pointed at a row and chose
   * "delete" knows the layer is gone for good; per-dimension resets drop one
   * provenance marker instead, which is the same guarantee at the dimension
   * level. Deletion is one level deeper still — nothing about generic
   * teardown can say the id is retired.
   *
   * @param {string} id - The layer ID previously passed to registerLayer().
   * @returns {boolean} true if the layer existed, false otherwise.
   */
  /** Freeze a role's entry order when a folder is about to lose its
   *  LAST member. Called from the delete path with the
   *  PRE-removal registry snapshot, so the emptied folder's own branch is part
   *  of the materialised order. Returns true when a freeze was written to
   *  the folder layout (the caller persists it). */

  const deleteLayer = (id: string): boolean => {
    const layerInfo = host.layerRegistry.get(id);
    if (!layerInfo) return false;

    // Component-owned layers clear their data instead of being retired —
    // MeasureControl and HeatmapControl still own a live handle and need the
    // id to stay registerable for the next draw.
    if (layerInfo.styleApply) {
      const operation = beginOperation();
      // The component's LAYER_DELETED handler wipes its own canvas and its own
      // saved config, and LayerControl prunes what it owns below. Both halves
      // of a clear must erase, or the next draw inherits the half nobody
      // pruned. The operation collects the handler failures, so the cleanup
      // still runs even when an earlier consumer throws.
      operation.emit(
        EVENTS.LAYER_DELETED,
        { id },
        { kind: ORIGIN_KIND.SYSTEM, via: SYSTEM_VIA.TEARDOWN },
      );
      const { intentDropped } = domain.deleteEntry(id);
      // A clear drops the previous draw's leaves; keep no strong hidden set.
      hiddenIndex.delete(id);
      leafClassCache.invalidate();
      // The cleared id stays registerable; drop its doc slot (the doc is the
      // order source) so a re-add lands by baseInsert rather than a stale rank.
      const orderDropped = dropOrderSlot(id);
      if (host.ui && (orderDropped || intentDropped)) host.ui.saveState();
      persistence.flushAll();
      operation.throwIfFailed();
      return true;
    }

    // The color basemap is also component-owned: clearing it unregisters the
    // surface and resets the fill state so the map returns to the grid empty
    // state. The id stays registerable so the color can be re-picked.
    if (id === CONST.SOLID_BASEMAP_ID) {
      const retired = retireEntry(id);
      if (!retired) return false;
      const operation = beginOperation();
      persistence.flushAll();
      const announced = announceRetirement(retired.layerInfo, operation);
      if (host.ui && announced) {
        host.ui.resetSolidBasemap();
        // The base role header's derived state (count / tri-state) is stale
        // now; the barrier re-derives it and the membership view hint below
        // lets every subscriber read the re-derived state.
        invalidateDerived();
        announceViewChange(
          [{ kind: VIEW_CHANGE_HINT_KIND.MEMBERSHIP, key: CONST.SOLID_BASEMAP_ID }],
          operation,
          { kind: ORIGIN_KIND.SYSTEM, via: SYSTEM_VIA.TEARDOWN },
        );
      }
      persistence.flushAll();
      if (retired.error) throw retired.error;
      operation.throwIfFailed();
      return true;
    }

    // The tree is the single order source: the emptied folder's branch survives
    // the drop by construction (dropLeaf removes only the leaf), so no freeze
    // is owed — the branch stays put for the clean button.
    const retired = retireEntry(id);
    if (!retired) return false;

    // The user delete marks the doc node tombstone (the reversible delete) —
    // the ONLY path that hides a layer node; unregister keeps it as a
    // tombstone so a re-register restores the same slot. The emptied folder's
    // branch survives by construction (no branch is removed here), so the folder
    // stays put for the clean button. The tombstone marker IS the deleted id
    // record (no separate removedIds set / removed persistence).
    const key = layerKeyOf(id);
    const node = host.orderDoc.nodes[key];
    // A repeat delete sees the tombstone node, so orderDropped stays false and
    // saveState is skipped — unchanged by this refactor; order persistence is
    // driven separately by persist:auto on the command.
    const orderDropped =
      node !== undefined && isLeafKind(node.kind) && node.tombstone !== true;
    // The tombstone marker is written by the request-delete command's pure run
    // step, not by a caller-built doc; auto-persist only on a real mutation.
    apply({
      type: COMMAND_TYPES.REQUEST_DELETE,
      input: { id },
      opts: { persist: "auto" },
    });

    // User delete commits every persistent effect before the public fan-out:
    // once the registry entry is gone a retry cannot re-run the prune, so a
    // throwing consumer must never leave the delete half-applied. The events
    // are queued afterwards and all of them are attempted.
    // retireEntry keeps the label config (a teardown is not a delete); this is
    // the delete, so forget it here — `configEntries` must stop answering for
    // a removed id.
    label.destroyLayer(id);

    // Drop every persisted value for this id (stored order + per-layer intent
    // + name rider) through the domain. `saveState` / `saveNamesState` are
    // called only when something actually dropped, so a delete of an untuned
    // layer no longer rewrites the whole `layers` map.
    const { intentDropped, nameCleared } = domain.deleteEntry(id, {
      clearName: true,
    });

    if (host.ui) {
      if (orderDropped || intentDropped) host.ui.saveState();
      if (nameCleared) host.ui.saveNamesState();
    }
    persistence.flushAll();

    // Drop the layer's generic filter record: a departed layer must not
    // leave a persisted filter that a later re-add of the same id would
    // resurrect. filterStore.drop clears the value AND the declaration
    // without applying or publishing (the layer's DOM is already gone).
    filterStore.drop(id, FILTER_SOURCE.GENERIC);
    // Drop the controller-side filter caches with the layer: a departed id
    // must not leave a probe/features-revision entry behind, or a later
    // re-add of the same id would hit the stale cached answer (P2 leak:
    // 50k layers churned through add/drop would grow these maps).
    filterProbe.delete(id);
    filterCache.drop(id);
    hiddenIndex.delete(id);
    leafClassCache.invalidate();
    // A deleted layer's count cache is gone with it; a re-add of the same id
    // must recompute, and a long session of add/delete must not grow the
    // two count maps forever.
    counts.forgetCount(id);

    const operation = beginOperation();
    const announced = announceRetirement(retired.layerInfo, operation);
    if (host.ui && announced) {
      // The deletion changed the role's row structure: the barrier re-derives
      // the derived state and the membership view hint below carries it.
      invalidateDerived();
      announceViewChange(
        [{ kind: VIEW_CHANGE_HINT_KIND.MEMBERSHIP, key: CONST.SOLID_BASEMAP_ID }],
        operation,
        { kind: ORIGIN_KIND.SYSTEM, via: SYSTEM_VIA.TEARDOWN },
      );
    }
    if (retired.error) throw retired.error;
    operation.throwIfFailed();
    return true;
  };

  return { unregisterLayer, deleteLayer };
};

export { createPresenceRetire };
