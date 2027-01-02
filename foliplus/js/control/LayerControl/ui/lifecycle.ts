// control/LayerControl/ui/lifecycle — attach, detach and event binding for the layer panel
// LayerControl UI lifecycle — attach / detach, event binding, and the
// ready-signal re-entry. Split out of ui/index.ts (34.2). The LayerUi class
// in index.ts keeps one-line delegates; this module owns the actual wiring
// so index.ts stays a state + delegates shell.
import * as CONST from "../const.js";
import { handleMoreClick, registerInteractions } from "../interaction.js";
import type { LabelManager } from "../label/index.js";
import type { ControlStatePersistence } from "../persistence/controlState.js";
import type { LayerPersistence } from "../persistence/index.js";
import { CONTENT_CHANGE_KIND } from "../type.js";
import {
  type VisibilityCommit,
  announceCommit,
  announceCommits,
  applyProjection,
  applyProjectionAll,
  deleteApplied,
} from "./apply.js";
import { inFloatingPanel, isKeyboardVisibleFocus, owningRow } from "./context.js";
import { bindGeometryFocusMarquee } from "./focus/focusMarquee.js";
import { dismissFocus } from "./focus/index.js";
import { INTENT, getIntent } from "./intent.js";
import {
  blurActiveItem,
  clearActiveItem,
  getNavigableItems,
  syncListCursor,
} from "./listPanel/cursor.js";
import {
  clearDragState,
  handleDragEnd,
  handleDragLeave,
  handleDragOver,
  handleDragStart,
  handleDrop,
  toggleFold,
  toggleFolderFold,
} from "./listPanel/drag.js";
import { handleDblClick } from "./listPanel/keyboard.js";
import {
  insertLateRow,
  markSettled,
  renderInitialList,
  repaintRowContent,
  syncRowOrder,
} from "./listPanel/list.js";
import {
  bindRailAdapter,
  handleRailFocusIn,
  handleRailFocusOut,
} from "./listPanel/railAdapter.js";
import {
  getLayerItems,
  handleChange,
  syncNoBasemap,
  toggleAll,
  toggleTarget,
} from "./listPanel/visibility.js";
import { closeAttrsPanel } from "./overlayPanel/attr.js";
import { closeFilterPanel } from "./overlayPanel/filter.js";
import { closeMoreMenu } from "./overlayPanel/menu.js";
import { closeSurface } from "./overlayPanel/openSurface.js";
import { finishRename } from "./overlayPanel/rename.js";
import { type PanelScope, type ScopeSubscription, createScope } from "./scope.js";
import { loadPersistedState } from "./state.js";
import {
  closeStylePanel,
  invalidateFieldCache,
  invalidateFields,
  openStylePanel,
} from "./style/index.js";
import { listDimensions } from "./style/registry.js";
import {
  disposeStyleApplyOwner,
  disposeStyleDimApplies,
  scheduleStyleDimApply,
} from "./style/styleBag.js";
import { forgetDegradedHint } from "./style/valuePaint.js";
import type { LayerUi } from "./surface.js";
import {
  EVENTS,
  type EventBus,
  type EventPayloadMap,
  type SettledOperation,
  VIEW_CHANGE_HINT_KIND,
  ensureEvents,
} from "#core/event/index.js";
import {
  COMMAND_TYPES,
  type Command,
  type LayerApi,
  type LayerFilter,
  type LayerKind,
  type LayerRegistry,
  type OrderDoc,
  type PaneManager,
  ROLE,
  ensureLayerApi,
  findLayer,
  flushLayerDoc,
  layerControlOf,
  layerIdOf,
  registerLayerControl,
  unregisterLayerControl,
} from "#core/layer/index.js";
import { unregisterIconReplay } from "#core/leaflet/index.js";
import { isGroupLike } from "#core/leafletAdapter.js";
import { mountMapApi } from "#core/mapApi.js";
import { ensureOverlayRegistry } from "#core/overlay/index.js";
import type { Debounced } from "#platform/debounce.js";
import { finalize } from "#platform/finalize.js";
import type { FrameBatch } from "#platform/frameBatch.js";
import type { Logger } from "#platform/type.js";

/**
 * The teardown step name for one bus event: strip the bus prefix, then keep the
 * remaining separators as "/" ("foliplus:layer:content-changed" →
 * "layer/content-changed"). A failed unsubscribe then reports a name a reader
 * can grep instead of a queue index.
 *
 * The separator is injective: a bus event name uses ":" to separate segments
 * and "-" inside a segment, so flattening both to one character would collide
 * ("foliplus:foo-bar:baz" and "foliplus:foo:bar-baz" both become "foo-bar-baz").
 * "/" appears in neither, so the derivation stays one-to-one.
 * test/js/guard/teardown-step-name.test.ts pins the derivation.
 */
const teardownStepName = (event: string): string =>
  event.replace(/^foliplus:/, "").replace(/:/g, "/");

/**
 * Attach UI to the given container div.
 * @param {LayerUi} ui — the LayerUi shell this wires into.
 * @param {HTMLElement} containerDiv - The panel-content div.
 */
const attachUi = (ui: LayerUi, containerDiv: HTMLElement): void => {
  ui.c.uiContainer = containerDiv;
  loadPersistedState(ui);
  renderInitialList(ui);
  bindLayerEvents(ui);
  // The registry owns Escape for every floating surface; this subscription
  // only translates its outcome into the row-cursor rule. A handled close of a
  // cursor-owning surface clears the cursor once; an unhandled Escape whose
  // target sits inside the panel (no surface open) also clears it. Surfaces
  // such as the scheme picker do not own the row cursor, so their Escape
  // leaves it alone.
  ui.unsubscribeEscape = ensureOverlayRegistry(ui.c.map).onEscapeHandled(payload => {
    if (payload.isHandled) {
      if (payload.clearsCursorOnClose) blurActiveItem(ui);
      return;
    }
    if (payload.target && ui.uiContainer?.contains(payload.target)) {
      blurActiveItem(ui);
    }
  });

  while (ui.c.pendingRegistrations.length) {
    const layerInfo = ui.c.pendingRegistrations.shift();
    if (layerInfo) insertLateRow(ui, layerInfo);
  }
  // Last in the attach sequence: the single replay entry replays every
  // stored dimension for every registered layer — the A path for layers
  // seeded at construction, which never pass through registerLayer or
  // layeradd (the B path). One call site per path (replay convergence); a new dimension
  // is added to replayStoredState once and reaches both.
  const moved = ui.c.replayStoredStateAll();
  // Re-apply ARIA/roving after insertLateRow / applyIntentState may have
  // rebuilt rows.
  syncListCursor(ui);

  // Refresh counts synchronously now. Counts are cheap to compute (the
  // provider is invoked on demand; a missing Canvas just returns null),
  // and the user should not see an empty count column while we wait.
  // Heatmap in particular publishes its final count during initScan, so the
  // column may update a second time — that is driven by the event bus.
  repaintRowContent(ui);

  // Init pass, driven by a ready signal instead of a fixed timer: run once
  // right after the synchronous attach sequence (setTimeout 0 — every
  // control finishes attaching in the same script stack, and folium layers
  // are only linked into the registry after that), then re-run whenever a
  // control attaches later (Heatmap / Measure may register layers at
  // runtime). initTypesAndVisibility is idempotent — repeated runs are
  // cheap and converge on the final layer state.
  subscribeControlAttached(ui);
  // The settle pass is the panel's timer: teardown disposes the owner, so a
  // detached panel cannot replay the init sequence into a UI it no longer owns.
  ui.timers.timeout(
    "settle-pass",
    () => {
      if (!ui.uiContainer?.isConnected) return;
      const replayed = ui.initTypesAndVisibility();
      // Same replay here as the CONTROL_ATTACHED handler below: folium's layers
      // are added after the control's own script, so that event has already
      // fired by the time their registry entries exist, and a page with only a
      // LayerControl would never have its label config applied. Idempotent.
      ui.applyStyleLabelState();
      // Second, deliberate settle+notify: this is the compensation round for
      // late-bound layers (their IDs only resolve once the page's layer globals
      // exist). The synchronous attach round above already settled and announced
      // the registry-as-seen; keep the two rounds separate, because this one can
      // carry extra flips the outer one could not have known about.
      markSettled(ui);
      announceCommits(ui, replayed);
    },
    0,
  );

  markSettled(ui);
  // The round goes out last: every row is painted, the counts agree with them
  // and the readiness flag is up, so a subscriber that re-enters reads a
  // finished panel.
  announceCommits(ui, moved);
};

/** Re-run the init pass when another control finishes attaching. Unsubscribes
 *  in unbindEvents(). The first pass comes from the setTimeout(0) above —
 *  it lands after the synchronous attach sequence, so folium layers are
 *  already linked into the registry. Calls through the ui.initTypesAndVisibility
 *  / ui.applyStyleLabelState delegates (not the imported module functions) so
 *  `vi.spyOn(ui, ...)` in tests can still observe the re-run. */
const subscribeControlAttached = (ui: LayerUi): void => {
  ui.unsubscribeControlAttached = ui.events.on(EVENTS.CONTROL_ATTACHED, () => {
    if (!ui.uiContainer?.isConnected) return;
    const replayed = ui.initTypesAndVisibility();
    // Re-apply is idempotent: a late-registered layer may just now have
    // a resolvable feature set (and thus labelable fields).
    ui.applyStyleLabelState();
    markSettled(ui);
    announceCommits(ui, replayed);
  });
};

/** Load every persisted dimension in one call. */
const bindLayerEvents = (ui: LayerUi): void => {
  const container = ui.uiContainer;
  if (!container) return;

  ui.onChange = event => {
    const checkbox = (event.target as HTMLElement).closest(
      `[${CONST.DATA.ROLE}="${CONST.TOGGLE_ALL_ROLE}"]`,
    ) as HTMLInputElement | null;
    if (checkbox) {
      // Climb on the row's identity key, not its class: the checkbox carries
      // the sentinel role, so the climb skips it and lands on the row that owns
      // the role.
      const row =
        (checkbox.closest(CONST.SEL.TOGGLE_ALL_ROW) as HTMLElement | null) ??
        (checkbox.closest(CONST.SEL.TOGGLE_ALL) as HTMLElement | null);
      if (!row) return;
      // Derive the target state from the actual layer selection rather than
      // checkbox.checked — the browser resets indeterminate before the change
      // event fires, making it impossible to detect the pre-click state.
      const role = row.dataset.role ?? "";
      const items = getLayerItems(ui, role);
      const on = Array.from(items).filter((item: Element) => {
        const itemCheckbox = item.querySelector(
          'input[type="checkbox"]',
        ) as HTMLInputElement | null;
        return itemCheckbox?.checked;
      }).length;
      toggleAll(ui, role, toggleTarget(on));
      return;
    }
    handleChange(ui, event);
  };
  ui.onClick = event => {
    const el = event.target as HTMLElement;
    // A press inside a row's floating panel (attributes / style) is the
    // panel's business, not the row's. Taking the cursor over here would
    // steal DOM focus back to the row, and a native <select> popup closes
    // the instant it loses focus — so the dropdown looked like it retracted
    // the moment it opened. The panels carry their own click handling.
    if (inFloatingPanel(el)) return;
    // One ledger: pointer re-homes the index, Tab stop, and paints the
    // cursor visual. It stays until Escape, another row, or an outside
    // press takes over — same contract as the keyboard cursor.
    // (#278 only removed the accidental dblclick → focusLayer zoom.)
    const row = owningRow(el);
    if (row) {
      const index = getNavigableItems(ui).indexOf(row);
      if (index !== -1) {
        ui.listPanel.activeIdx = index;
        ui.listPanel.listCursor?.setIndex(index);
        blurActiveItem(ui);
        row.classList.add(CONST.CLASSES.FOCUSED);
        // Keep DOM focus on the row so Space/Enter resolve from focus, and
        // so Escape still reaches handleKeyDown — ownership is decided once
        // before dispatch by the interaction manager, so no container guard
        // lives here. The panel floats from the ⋮ press, so its own controls
        // hold focus, and this press must not park the cursor on the anchor
        // row for the whole time the user is flipping controls inside it.
        row.focus({ focusVisible: false } as FocusOptions);
      }
    }

    // The fold branch climbs on the header row's identity key, never on the
    // row class (see SEL.TOGGLE_ALL_ROW), and the click landing on the row's own
    // toggle-all checkbox is the onChange path, not a fold.
    // A folder row's whole row folds its folder, reusing the
    // role handler path: the click on the row body (not the checkbox or the
    // ⋮ button, which stopPropagation in their own handlers) toggles the
    // folder. A drag does not fold (didDrag guard lives in handleDragStart).
    const folderRow = el.closest(CONST.SEL.FOLDER_ROW) as HTMLElement | null;
    if (folderRow) {
      if (
        el.closest(`.${CONST.CLASSES.CHECKBOX}`) ||
        el.closest(`.${CONST.CLASSES.MORE_BTN}`)
      ) {
        return;
      }
      const fk = folderRow.getAttribute(CONST.DATA.FOLDER_KEY);
      const role = folderRow.getAttribute(CONST.DATA.ROLE) ?? "";
      if (fk && role) {
        toggleFolderFold(ui, role, fk);
      }
      return;
    }
    const toggleAllEl =
      (el.closest(CONST.SEL.TOGGLE_ALL_ROW) as HTMLElement | null) ??
      (el.closest(CONST.SEL.TOGGLE_ALL) as HTMLElement | null);
    // The checkbox is the onChange path, and the ⋮ button owns its own click
    // handler (it opens the overflow menu). Both bubble here, so both must be
    // excluded — the folder-row branch above already excludes the same pair.
    // Without the ⋮ exclusion the menu opens and the role folds in one
    // gesture, and the rebuild tears the menu down before it can be used.
    if (
      !toggleAllEl ||
      el.closest(`[${CONST.DATA.ROLE}="${CONST.TOGGLE_ALL_ROLE}"]`) ||
      el.closest(`.${CONST.CLASSES.MORE_BTN}`)
    ) {
      return;
    }
    toggleFold(ui, toggleAllEl.dataset.role ?? "");
  };

  ui.onDragStart = event => handleDragStart(ui, event);
  ui.onDragOver = event => handleDragOver(ui, event);
  ui.onDragLeave = event => handleDragLeave(event, ui);
  ui.onDrop = event => handleDrop(ui, event);
  ui.onDragEnd = () => handleDragEnd(ui);
  // A real focus move is the cursor: once focus lands on a row (or a child
  // control), that row is the keyboard target.
  //
  // `:focus-visible` is sampled once, at the moment focus arrives, and
  // mapped onto the row's JS cursor class. Child controls (checkbox /
  // more / fold) attribute to the row via closest(ROW). The CSS recipe
  // never keys on `:focus-visible`, so Escape is just "remove the class".
  ui.onFocusIn = event => {
    handleRailFocusIn(ui, event);
    const el = event.target as Element | null;
    if (!el || inFloatingPanel(el)) return;
    const row = owningRow(el);
    if (!row) return;
    const index = getNavigableItems(ui).indexOf(row);
    if (index !== -1) ui.listPanel.activeIdx = index;
    if (!isKeyboardVisibleFocus(el)) return;
    blurActiveItem(ui);
    row.classList.add(CONST.CLASSES.FOCUSED);
    ui.listPanel.listCursor?.setIndex(index);
  };
  // Focus left the row entirely (Tab away, click outside, browser chrome):
  // drop the JS cursor class. Moves within the same row keep it.
  //
  // A press inside a floating panel does NOT count as leaving: the panel is
  // nested in its own anchor row, so its controls are descendants of the
  // row the user pressed to open it, and `row.contains(relatedTarget)` is
  // true for every one of them. The user just asked the row to do a detail
  // task — they did not abandon it, so the cursor stays, and a native
  // <select> popup does not retract on losing focus.
  ui.onFocusOut = event => {
    handleRailFocusOut(ui, event);
    const row = owningRow(event.target);
    if (!row || inFloatingPanel(event.target)) return;
    const next = event.relatedTarget as Element | null;
    if (next && (next === row || row.contains(next))) return;
    if (inFloatingPanel(next)) return;
    row.classList.remove(CONST.CLASSES.FOCUSED);
  };
  const railCleanup = bindRailAdapter(ui);
  const interactionCleanup = registerInteractions(ui);
  ui.listPanel.interactionCleanup = () => {
    railCleanup();
    interactionCleanup?.();
  };
  ui.geometryMarqueeCleanup = bindGeometryFocusMarquee(
    ui.c.map.getContainer(),
    ui.c.map,
  );

  container.addEventListener("change", ui.onChange);
  container.addEventListener("click", ui.onClick);
  container.addEventListener("focusin", ui.onFocusIn);
  container.addEventListener("focusout", ui.onFocusOut);
  container.addEventListener("dragstart", ui.onDragStart);
  container.addEventListener("dragover", ui.onDragOver);
  container.addEventListener("dragleave", ui.onDragLeave);
  container.addEventListener("drop", ui.onDrop);
  container.addEventListener("dragend", ui.onDragEnd);
  // Double-click on a layer row → focus the map on that layer.
  ui.onDblClick = event => handleDblClick(ui, event as MouseEvent);
  container.addEventListener("dblclick", ui.onDblClick);

  // Overflow ("more") button → dropdown menu. Uses event delegation so it
  // works for rows created after bindLayerEvents (registerLayer at runtime).
  //
  // Registration order is part of the contract: the row/cursor/fold handler
  // above runs first, this menu handler second. Each handler also excludes the
  // other's controls (MORE_BTN in the fold branches, CHECKBOX/MORE_BTN in the
  // folder branch), so a press is owned by exactly one of them; a third
  // delegated click handler must state its position and its exclusions the
  // same way instead of relying on whichever addEventListener call ran first.
  ui.onMoreClick = event => handleMoreClick(ui, event);
  ui.onMoreMapClick = () => closeMoreMenu(ui, false);
  container.addEventListener("click", ui.onMoreClick);
  ui.c.map.on("click", ui.onMoreMapClick);
  // A zoom change re-evaluates every layer's effective-shown: a layer whose
  // stored range excludes the new level is hidden, and one whose range
  // includes it is brought back. This is the "inRange" half of
  // effectiveShown = intent && inRange, and it writes through the single
  // pipeline so the checkbox / intents.visible / overrides stay untouched (#329).
  // One settled round, not a mid-sweep spray: every layer is diffed first,
  // then each moved layer announces once, in registry order. The open style
  // panel's row sync runs in the same coordinator — projection, basemap
  // hatch, then row chrome, then the notify — so a subscriber that reads the
  // row sees the settled face rather than the pre-zoom out-of-range state.
  ui.onZoomEnd = () => {
    const swept = applyProjectionAll(ui);
    ui.overlayPanel.styleZoomEndHandler?.();
    announceCommits(ui, swept);
  };
  ui.c.map.on("zoomend", ui.onZoomEnd);
  // Keyboard dispatch for the "more" button (Enter/Space/Escape) is handled
  // by InteractionManager via registerInteractions() in interaction.ts,
  // which routes to handleKeyDown() — that method detects when the
  // MORE_BTN is focused and opens/closes the menu accordingly. Do NOT
  // add a separate container keydown listener here.

  // The content funnel's terminal event is the single row-content entry: a
  // provider count change and a direct LayerApi.notifyDataChanged both reach it
  // through the one notifyDataChanged funnel, so there is no second subscription
  // and no origin split to keep in sync.
  const bus = ensureEvents(ui.c.map);
  const offContentRow = bus.on(
    EVENTS.LAYER_CONTENT_CHANGED,
    (payload: { id: string }) => onLayerContentChanged(ui, payload.id),
  );
  ui.unsubscribeContentChange = offContentRow;

  // Layer-signal events — the manager emits these instead of calling UI
  // methods directly, so the manager no longer holds a hard dependency on
  // the view layer. Each handler does what the corresponding ui method did
  // before; the id-only payload keeps the bus a signal channel, and the
  // registry lookup here is the single source of the row's current shape.
  const registry = ui.c.layerRegistry;
  // LayerControl owns these signals; its own handlers must run before any
  // external observer, regardless of who subscribed first (phase "internal").
  const subscribe = <E extends keyof EventPayloadMap>(
    event: E,
    handler: (payload: EventPayloadMap[E]) => void,
  ): ScopeSubscription => ({
    // The event, stripped of the bus prefix and punctuation, names the step
    // the teardown reports: "foliplus:layer:x" -> "layer-x", not index 7.
    name: teardownStepName(String(event)),
    off: bus.on(event, handler, "internal"),
  });
  // The one public view channel replaces the eight row/role/order/capability
  // signals. Version filters stale batches; hints only choose which existing
  // effect helpers to run — every value is read back from the registry or
  // LayerApi.view(), never from the payload.
  let appliedViewVersion = -1;
  const viewIdOf = (key: string): string => layerIdOf(key) ?? key;
  const applyRowEffects = (
    id: string,
    membershipHint: boolean,
    rowHint: boolean,
  ): void => {
    const layerInfo = registry.get(id);
    if (!layerInfo) {
      // A retired id: the label/canvas teardown already happened; only the
      // keyed caches and the classify-degradation dedup follow the view.
      invalidateFieldCache(ui, id);
      disposeStyleDimApplies(id, ui);
      forgetDegradedHint(ui.c.map, id);
      return;
    }
    let item = ui.uiContainer?.querySelector<HTMLElement>(
      `[${CONST.DATA.LAYER_ID}="${CSS.escape(id)}"]`,
    );
    const inserted = !item;
    if (!item) {
      insertLateRow(ui, layerInfo);
      item = ui.uiContainer?.querySelector<HTMLElement>(
        `[${CONST.DATA.LAYER_ID}="${CSS.escape(id)}"]`,
      );
    }
    // Membership and row hints share one content repaint: the keyed commit
    // narrows it to this row, so label, box, count and title move together and
    // the filter cache is invalidated once. A row that was just inserted is
    // already painted by insertLateRow.
    if ((membershipHint || rowHint) && item && !inserted) {
      repaintRowContent(ui, new Set([id]));
      if (membershipHint) invalidateFields(ui, id);
    }
  };
  const signalHandlers: ScopeSubscription[] = [];
  signalHandlers.push(
    subscribe(EVENTS.LAYER_VIEW_CHANGED, payload => {
      if (payload.version <= appliedViewVersion) return;
      appliedViewVersion = payload.version;
      const rowHints = new Map<string, { membership: boolean; row: boolean }>();
      let membership = false;
      let order = false;
      let aggregate = false;
      for (const hint of payload.changes) {
        if (
          hint.kind === VIEW_CHANGE_HINT_KIND.ROW ||
          hint.kind === VIEW_CHANGE_HINT_KIND.MEMBERSHIP
        ) {
          const id = viewIdOf(hint.key);
          const effects = rowHints.get(id) ?? { membership: false, row: false };
          if (hint.kind === VIEW_CHANGE_HINT_KIND.MEMBERSHIP) {
            effects.membership = true;
            membership = true;
          } else effects.row = true;
          rowHints.set(id, effects);
        } else if (hint.kind === VIEW_CHANGE_HINT_KIND.ORDER) {
          order = true;
        } else if (hint.kind === VIEW_CHANGE_HINT_KIND.AGGREGATE) {
          aggregate = true;
        } else if (
          hint.kind === VIEW_CHANGE_HINT_KIND.VIEW &&
          ui.overlayPanel.stylePanelLayerId === hint.key
        ) {
          // A recovered capability must reach an already-open style panel.
          openStylePanel(ui, hint.key);
        }
      }
      if (aggregate) {
        for (const layerInfo of registry.items) {
          applyRowEffects(layerInfo.id, true, true);
        }
        syncRowOrder(ui);
        syncNoBasemap(ui);
        return;
      }
      for (const [id, effects] of rowHints) {
        applyRowEffects(id, effects.membership, effects.row);
      }
      if (order) syncRowOrder(ui);
      if (membership) syncNoBasemap(ui);
    }),
    // A committed filter repaints the owner row: funnel + count in that
    // row's own unit. The owner publishes after its render settled, so this
    // repaint reads the final model (not the mid-drag one).
    subscribe(EVENTS.LAYER_FILTER_CHANGED, (payload: { id: string }) => {
      const layerInfo = registry.get(payload.id);
      if (!layerInfo || !ui.uiContainer) return;
      const item = ui.uiContainer.querySelector<HTMLElement>(
        `[${CONST.DATA.LAYER_ID}="${CSS.escape(payload.id)}"]`,
      );
      if (item) repaintRowContent(ui, new Set([payload.id]));
    }),
    // Overlay mutual exclusion — one surface can be open, so one call answers
    // the signal: the state machine dispatches to the open kind's closer (each
    // kind used to be its own CONTROL_OVERLAY_CLEAR subscriber here). closeOverlays
    // (teardown.ts) emits this; focus is still a separate map state, guarded by
    // isFocusing so the O(layers) applyProjectionAll sweep only runs when there
    // is actually a focus to tear down.
    subscribe(EVENTS.CONTROL_OVERLAY_CLEAR, () => closeSurface(ui)),
    subscribe(EVENTS.CONTROL_OVERLAY_CLEAR, () => {
      if (ui.isFocusing()) dismissFocus(ui);
    }),
  );
  ui.unsubscribeLayerSignals = signalHandlers;
};

/** Called once per content fact from the funnel's terminal
 *  LAYER_CONTENT_CHANGED: count, geometry type and the style faces may
 *  shift at runtime. Re-computes geometry type so a layer that mixes geometry
 *  through the createLayers API (Point + LineString, etc.) shows the correct
 *  icon, not the one cached at initial attach. */
const onLayerContentChanged = (ui: LayerUi, id: string): void => {
  if (!ui.uiContainer) return;
  const item = ui.uiContainer.querySelector(
    `[${CONST.DATA.LAYER_ID}="${CSS.escape(id)}"]`,
  ) as HTMLElement | null;
  if (!item) return;
  const layerInfo = ui.c.layerRegistry.get(id);
  if (!layerInfo || layerInfo.role === ROLE.BASE) return;
  // Cheap sync cache drop — the row rebuild below re-reads the field lists,
  // so they must not survive the content that just landed. The label rebuild
  // itself is the most expensive of the replays (full tree walk + canvas
  // repaint), so it is coalesced with the other faces further down.
  // Count half: drop feature-derived caches without moving the content
  // revision. filterHost.contentChanged owns that bump on the content path.
  invalidateFieldCache(ui, id, { bumpRevision: false });

  repaintRowContent(ui, new Set([id]));

  // Re-apply the layer's current opacity to the newly-finalized geometry.
  // The panes were painted at full opacity while the preview was live; the
  // content-change event fires at store.add, which is the moment the real
  // geometry lands — so this is when the opacity "snaps in". A canvas layer
  // may have been replaced since the previous projection wrote (its
  // `layerInfo.canvas` now points at a fresh element whose style does not
  // carry the value), so the executor's runtime `applied` row is invalidated for
  // this id before the re-projection: the diff sees the stored opacity as
  // new and re-applies it through the carrier dispatcher.
  let opacityCommit: VisibilityCommit | null = null;
  if (getIntent(ui, id, INTENT.OPACITY) !== undefined) {
    deleteApplied(ui, id);
    opacityCommit = applyProjection(ui, id);
  }

  // Opacity replays explicitly above: its return value IS the delta the
  // notify carries below, so it cannot ride the registry loop. Every other
  // dimension declares its `contentChange` policy on the descriptor — the
  // single place a dimension states what a content change owes it, and the
  // type makes the field mandatory, so a new dimension cannot silently skip
  // the decision. The hub owns the mechanics every policy shares: sync
  // policies run inline (inside the terminal event's error contract), frame
  // policies schedule through the coalescer with the sourcing event
  // attached, and the `when` gate answers before any box is allocated.
  // Registry order is module-import order, not a semantic order: the
  // replaying faces are independent (each schedules its own coalesced
  // walk), and a future ordering dependency must be sorted explicitly, not
  // inferred from the loop.
  //
  // Every replay is queued before the notify, not after: a projection
  // consumer can throw or unregister the layer, and the scheduled replay must
  // already exist for the teardown's membership view hint to drop it —
  // scheduling after a throw would skip the replay entirely, and scheduling
  // after a reentrant unregister would create a task for an id that is
  // already gone. The notify stays the last step of the operation.
  for (const dim of listDimensions()) {
    const policy = dim.contentChange;
    if (policy.kind === CONTENT_CHANGE_KIND.NONE) continue;
    if (policy.kind === CONTENT_CHANGE_KIND.SYNC) {
      policy.run(ui, id);
      continue;
    }
    if (policy.when?.(ui, id) === false) continue;
    scheduleStyleDimApply(policy.face, id, () => policy.run(ui, id), {
      source: EVENTS.LAYER_CONTENT_CHANGED,
      owner: ui,
    });
  }
  announceCommit(ui, opacityCommit);
};

/** The panel's teardown as one ordered, named step list.
 *
 *  Registration order IS execution order — the order test pins these names.
 *  Each subscription is its own step, so one unsubscriber that throws cannot
 *  strand the rest, and a missing `off` shows up as a gap in the list instead
 *  of a subscriber that silently outlives the panel.
 *
 *  The container-less branch is deliberate: a UI whose panel is already gone
 *  owns only what it scheduled — the drag session, the timers, the escape
 *  hook, the style-apply scheduler. It has no overlay to close, no listener to
 *  remove, no cursor to destroy and no persistence of its own to flush (that
 *  write belongs to the panel that went away), so it must NOT run the
 *  container half. */
const createTeardownScope = (ui: LayerUi): PanelScope => {
  const scope = createScope();
  // ── Owned outside the panel: always runs ──────────────────────────────
  scope.step("clear-drag-state", () => clearDragState(ui));
  // Timers this UI scheduled (the debounced opacity repaint) must not outlive
  // the panel, even when the container is already gone.
  // Every delayed effect the panel scheduled is dropped here — not run late
  // against a panel that is being taken apart. After this step a timer
  // scheduled by a later step is the step's own responsibility.
  scope.step("release-timers", () => ui.timers.dispose());
  scope.step("unsubscribe-escape", () => {
    ui.unsubscribeEscape?.();
    ui.unsubscribeEscape = null;
  });
  const container = ui.uiContainer;
  if (!container) {
    // No panel to close, but the UI still owns whatever it scheduled — a
    // detached UI must not leave a trailing frame (or its reporter) behind.
    scope.step("release-style-apply-owner", () => disposeStyleApplyOwner(ui));
    return scope;
  }

  // ── Open overlays ─────────────────────────────────────────────────────
  // Unmount must clean up unconditionally: a subscription may already have
  // been `off`'d by a third party, or is about to be. Emitting CONTROL_OVERLAY_CLEAR
  // here would only reach whatever subscribers are still listening, so the
  // close functions are called directly — CONTROL_OVERLAY_CLEAR stays reserved for the
  // user-driven "open A, close B" mutual exclusion.
  scope.step("close-more-menu", () => closeMoreMenu(ui, false));
  scope.step("close-style-panel", () => closeStylePanel(ui, false));
  scope.step("close-attrs-panel", () => closeAttrsPanel(ui, false));
  scope.step("close-filter-panel", () => closeFilterPanel(ui, false));
  scope.step("finish-rename", () => finishRename(ui, true));
  // Remove any focus animation still in flight (rect + row highlight).
  scope.step("dismiss-focus", () => dismissFocus(ui));
  // The focus subsystem binds its own map move/zoom listeners; this step is
  // their release in the teardown list, so a throwing dismiss-focus cannot
  // strand them. Normally dismiss-focus already cleared them (idempotent).
  scope.step("clear-focus-auto-cancel", () => ui.focusController.autoCancelCleanup?.());

  // ── Container listeners ───────────────────────────────────────────────
  // One step per listener instead of one block: a throwing removal (a handler
  // already detached elsewhere, a patched DOM) must not leave the rest bound.
  // The handlers take FocusEvent / DragEvent / MouseEvent, so the slot is
  // typed by the callable shape only: removeEventListener receives the same
  // reference the bind added, which is all the DOM matches on.
  const listenerStep = (
    name: string,
    type: string,
    handler: ((event: never) => void) | null,
  ): void => {
    scope.step(name, () => {
      if (handler) {
        container.removeEventListener(type, handler as EventListener);
      }
    });
  };
  listenerStep("off-change", "change", ui.onChange);
  listenerStep("off-click", "click", ui.onClick);
  listenerStep("off-focusin", "focusin", ui.onFocusIn);
  listenerStep("off-focusout", "focusout", ui.onFocusOut);
  listenerStep("off-dragstart", "dragstart", ui.onDragStart);
  listenerStep("off-dragover", "dragover", ui.onDragOver);
  listenerStep("off-dragleave", "dragleave", ui.onDragLeave);
  listenerStep("off-drop", "drop", ui.onDrop);
  listenerStep("off-dragend", "dragend", ui.onDragEnd);
  listenerStep("off-dblclick", "dblclick", ui.onDblClick);
  listenerStep("off-more-click", "click", ui.onMoreClick);

  // ── Map listeners ─────────────────────────────────────────────────────
  const onMoreMapClick = ui.onMoreMapClick;
  scope.step("off-more-map-click", () => {
    if (onMoreMapClick) ui.c.map.off("click", onMoreMapClick);
  });
  const onZoomEnd = ui.onZoomEnd;
  scope.step("off-zoomend", () => {
    if (onZoomEnd) ui.c.map.off("zoomend", onZoomEnd);
  });

  // ── Panel state ───────────────────────────────────────────────────────
  scope.step("clear-active-item", () => clearActiveItem(ui));
  scope.step("destroy-list-cursor", () => {
    ui.listPanel.listCursor?.destroy();
    ui.listPanel.listCursor = null;
  });
  scope.step("interaction-cleanup", () => ui.listPanel.interactionCleanup?.());
  scope.step("geometry-marquee-cleanup", () => {
    ui.geometryMarqueeCleanup?.();
    ui.geometryMarqueeCleanup = null;
  });
  // Flush the last pending write before the timer is cleared.
  scope.step("flush-persistence", () => flushLayerDoc(map));
  scope.step("reset-handlers", () => {
    ui.onChange = ui.onClick = null;
    ui.onFocusIn = ui.onFocusOut = null;
    ui.onDragStart = ui.onDragOver = ui.onDragLeave = null;
    ui.onDrop = ui.onDragEnd = null;
    ui.onMoreClick = null;
    ui.onMoreMapClick = null;
    ui.onZoomEnd = null;
  });

  // ── Bus subscriptions ─────────────────────────────────────────────────
  // `add` registers the unsubscribe as its own step and returns an idempotent
  // handle, so a dispose that runs first makes a later third-party `off` a
  // no-op instead of a double-detach.
  const unsubscribeContentChange = ui.unsubscribeContentChange;
  if (unsubscribeContentChange) {
    scope.add("unsubscribe-content-change", () => {
      unsubscribeContentChange();
      ui.unsubscribeContentChange = null;
    });
  }
  const unsubscribeControlAttached = ui.unsubscribeControlAttached;
  if (unsubscribeControlAttached) {
    scope.add("unsubscribe-control-attached", () => {
      unsubscribeControlAttached();
      ui.unsubscribeControlAttached = null;
    });
  }
  for (const subscription of ui.unsubscribeLayerSignals) {
    scope.add(`unsubscribe-${subscription.name}`, subscription.off);
  }
  // Clearing the list is a STEP, not part of building the scope: a builder
  // that mutates the owner would make the order test (and a second call) see
  // a different list depending on when it ran.
  scope.step("reset-signal-list", () => {
    ui.unsubscribeLayerSignals = [];
  });

  // Last: the close steps above flushed their trailing writes, so releasing
  // the scheduler here cancels only frames that no longer have a UI to land
  // on. Scoped to this UI — another map keeps its own boxes.
  scope.step("release-style-apply-owner", () => disposeStyleApplyOwner(ui));
  return scope;
};

/** Detach the panel: run the teardown scope, then re-raise its first failure.
 *  Every step runs before the raise, so a broken step cannot shorten the
 *  teardown — the caller still learns that something broke. */
const unbindEvents = (ui: LayerUi): void => {
  createTeardownScope(ui).dispose().throwIfFailed();
};
/** The panel-facing surface of the UI shell: the members the host drives. */
type PanelUi = LayerUi & {
  attachUi: (containerDiv: HTMLElement) => void;
  disposeStyleApplies: () => void;
  unbindEvents: () => void;
};

/** Ports the panel host reads from the controller. Every port is a lazy getter:
 *  the host holds no state, so a notify that re-enters or destroys the control
 *  mid-call observes the same values a direct field read would have. */
interface PanelHostDeps {
  mapOf: () => L.Map;
  uiOf: () => PanelUi | null;
  uiContainerOf: () => HTMLElement | null;
  clearUi: () => void;
  clearUiContainer: () => void;
  markDestroyed: () => void;
  isDestroyedOf: () => boolean;
  isEnforcingOf: () => boolean;
  debouncedEnforceOf: () => Debounced;
  leafClassCacheOf: () => {
    invalidate: () => void;
    delete: (layer: L.Layer) => void;
  };
  registryOf: () => LayerRegistry;
  panesOf: () => PaneManager;
  labelOf: () => LabelManager;
  filterFrameOf: () => FrameBatch<string, LayerFilter | undefined>;
  controlStateOf: () => ControlStatePersistence;
  persistenceOf: () => LayerPersistence;
  eventsOf: () => EventBus;
  logOf: () => Logger;
  layerApiOf: () => LayerApi;
  onIconReplayOf: () => (leaf: L.Layer) => void;
  markOwningSurfaceDirty: (layer: L.Layer, opts?: { includeSelf?: boolean }) => boolean;
  hasUnresolvedLayers: () => boolean;
  beginOperation: () => SettledOperation;
  emitLayerChange: (id: string, kind: LayerKind, operation: SettledOperation) => void;
  replayStoredState: (id: string) => void;
  installGetLayerPanes: () => void;
  reapplyCurrentDoc: () => void;
  applyCommand: (cmd: Command) => void;
  orderDocOf: () => OrderDoc;
  enforceOrder: () => { failed: readonly string[] };
  clearRegistry: () => void;
  resetPendingRegistrations: () => void;
  clearSurfaceIndex: () => void;
  clearCapabilitySnapshot: () => void;
}

/** The panel half of the LayerControl lifecycle: map-membership handlers, the
 *  mount tail, panel attach, and the ordered teardown transaction. Zero-state:
 *  every live value is read through a lazy port. */
const createPanelHost = (deps: PanelHostDeps) => {
  /** The EXPORT_STARTED unsubscribe bound by the mount tail. The listener is
   *  bound before the UI shell exists (the tail runs inside the controller
   *  constructor), so the handle lives in this closure and the dispose
   *  transaction releases it. */
  let offExportStarted: (() => void) | null = null;
  const onLayerAdd = (event: L.LeafletEvent): void => {
    // Only a container can change its descendant leaves' elements; a
    // single joining layer only replaces its own.
    if (isGroupLike(event.layer)) deps.leafClassCacheOf().invalidate();
    else deps.leafClassCacheOf().delete(event.layer);
    const map = deps.mapOf();
    if (
      deps.isDestroyedOf() ||
      event.layer === map ||
      event.layer instanceof L.Renderer
    ) {
      return;
    }

    // A layer's content can arrive at any time — a third party mutates a
    // registered group's tree, or folium's own script lands the leaves of a
    // registered container. Attribute the arrival to its owning surface when
    // an O(1) signal can answer; otherwise every live surface is marked dirty
    // (O(surfaces) marks) and the coalesced pass re-audits each tree once.
    // Scanning each registered tree for the owner here is what this replaced:
    // it paid O(total nodes) per event, and again on every re-add. The mark is
    // synchronous because the probe path calls `enforceOrder` directly, and a
    // debounce-only trigger would miss it.
    const claimed = deps.markOwningSurfaceDirty(event.layer);
    if ((claimed || deps.hasUnresolvedLayers()) && !deps.isEnforcingOf()) {
      deps.debouncedEnforceOf()();
    }
    // Late binding: folium emits a layer's JS global after this control's own
    // script, so the registry entry still reads `layer: null` when the real
    // object joins the map. That arrival is a map-membership change no
    // registry write emitted, so it gets its own LAYER_MEMBERSHIP_CHANGED here — without
    // it a consumer that only reads the bus (label repaints its labels)
    // would see a registered layer appear and never learn about it. Only
    // entries that had not resolved yet qualify, which also keeps a
    // registration-driven add to one emit: registerLayer's own `map.addLayer`
    // resolves through `opts.layer`, so its entry already carries the layer
    // by the time this handler runs.
    //
    // Emitting alone is not enough: the registry entry would keep reading
    // `layer: null` forever, and every downstream field derived from that
    // snapshot (`carrier.layer`, the pending `kind` for a tile basemap)
    // would stay stale — consumers that read the entry directly (the fill
    // swatch, maxZoom scanning) never see the resolved layer. Rebuild the
    // entry through the same edge as every other registration so `layer`,
    // `kind`, and `carrier` re-derive from the real object, and write it
    // back through `upsert` (in place: no reorder, no re-registration of
    // the caller's fields). `registeredAt` comes back through `existingLi`
    // so the first-registration timestamp is preserved.
    const stamp = L.stamp(event.layer);
    for (const layerInfo of deps.registryOf().layers) {
      if (layerInfo.layer) continue;
      const resolved = findLayer(map, layerInfo.id);
      if (resolved && L.stamp(resolved) === stamp) {
        const rebuilt = deps
          .registryOf()
          .createLayerInfo({ id: layerInfo.id, layer: resolved }, layerInfo);
        deps.registryOf().upsert(rebuilt);
        const operation = deps.beginOperation();
        deps.emitLayerChange(layerInfo.id, rebuilt.kind, operation);
        operation.throwIfFailed();
        break;
      }
    }
    // Replay the generic filter's hidden class onto a re-attached layer: a
    // re-add recreates the leaves' DOM elements, dropping the class a filter
    // wrote. No replay fast path: a filter is read from the store per
    // layeradd. A dedicated active-filter counter would have to stay in
    // sync with the store - exactly the mirror state this unification
    // removes. layeradd is not a hot path.
    for (const layerInfo of deps.registryOf().layers) {
      const resolved = findLayer(map, layerInfo.id);
      if (resolved && L.stamp(resolved) === stamp) {
        deps.replayStoredState(layerInfo.id);
        break;
      }
    }
  };

  const onLayerRemove = (event: L.LeafletEvent): void => {
    // A container removal can retire descendant elements; a single leaf
    // only needs its own cached element dropped.
    if (isGroupLike(event.layer)) deps.leafClassCacheOf().invalidate();
    else deps.leafClassCacheOf().delete(event.layer);
    const map = deps.mapOf();
    if (
      deps.isDestroyedOf() ||
      event.layer === map ||
      event.layer instanceof L.Renderer
    ) {
      return;
    }
    const claimed = deps.markOwningSurfaceDirty(event.layer, {
      includeSelf: false,
    });
    if (claimed && !deps.isEnforcingOf()) deps.debouncedEnforceOf()();
  };

  const bindMapEvents = (): void => {
    const map = deps.mapOf();
    map.on("layeradd", onLayerAdd);
    // Content removals are the counterpart that makes a capability degrade
    // recoverable: a foreign leaf leaving a registered tree must re-audit the
    // surface. `includeSelf: false` keeps a layer's own hide/show (map
    // membership) out of content attribution — its tree did not change.
    map.on("layerremove", onLayerRemove);
  };

  /** The mount tail: persisted order replay, role normalization, first
   *  enforce, the export listener, count subscription, and LayerApi mounting.
   *  Runs after the controller's assembly phase, so every port it reads is
   *  populated. */
  const runApplicationTail = (): void => {
    deps.installGetLayerPanes();
    deps.reapplyCurrentDoc();
    // The tree is the source: derive the layout mirror + the registry (z axis)
    // from it. `applyTree` preserves the existing normalizeGroups->enforceOrder
    // order, so the first z pass reads the tree-derived state, not the seed.
    deps.applyCommand({
      kind: COMMAND_TYPES.REAPPLY,
      doc: deps.orderDocOf(),
      options: { persistMode: false, force: true },
    });
    deps.enforceOrder();
    // Before any export, flush pending debounced enforceOrder so the exported
    // image matches the panel's layer order. A layer the pass could not price
    // means the capture may have an incomplete stack — warn, but let the
    // export continue.
    // Release a previous binding first (a repeated tail must not stack two
    // listeners on the same bus).
    offExportStarted?.();
    offExportStarted = deps.eventsOf().on(
      EVENTS.EXPORT_STARTED,
      () => {
        deps.filterFrameOf().flushNow();
        const { failed } = deps.enforceOrder();
        if (failed.length) {
          deps
            .logOf()
            .warn(
              `enforceOrder failed for ${failed.length} layer(s) before export: ${failed.join(", ")}`,
            );
        }
      },
      "internal",
    );
    // Ensure the lightweight LayerApi exists (consumers always have a valid
    // LayerApi even without LayerControl), then upgrade to the full version.
    // LayerController itself implements LayerApi, so it becomes the map's API.
    ensureLayerApi(deps.mapOf());
    const api = deps.layerApiOf();
    mountMapApi(deps.mapOf(), "layerApi", api);
    // The owner table is the one answer to "is a real LayerControl here"; the
    // mounted object's shape is never inspected. A refusal means another
    // control already owns this map's layer api: report it instead of leaving
    // a second owner silently attached.
    if (!registerLayerControl(deps.mapOf(), api)) {
      deps
        .logOf()
        .warn("LayerControl registration refused: another owner holds this map");
    }
  };

  const attach = (containerDiv: HTMLElement): void => {
    const ui = deps.uiOf();
    if (ui) ui.attachUi(containerDiv);
  };

  /** The ordered teardown transaction. Every step runs even if an earlier one
   *  throws; the failure only warns. */
  const dispose = (): void => {
    // First: map listeners, the debounce, counts and UI callbacks all
    // short-circuit on it; a re-entrant listener during teardown must see
    // "already destroyed".
    deps.markDestroyed();
    finalize(
      [
        // Drop every style-apply frame this UI owns before the pieces it might
        // touch go away: the UI's ownership scope dies here, so no trailing
        // frame can outlive the control and no failure can be reported for a
        // dead UI. Scoped to this UI — another map's pending writes stand.
        ["release-style-applies", () => deps.uiOf()?.disposeStyleApplies()],
        [
          "detach-layeradd",
          // No guards: the handler is bound unconditionally in init, and the
          // map is a constructor argument.
          () => deps.mapOf().off("layeradd", onLayerAdd),
        ],
        ["detach-layerremove", () => deps.mapOf().off("layerremove", onLayerRemove)],
        ["cancel-enforce", () => deps.debouncedEnforceOf()?.cancel()],
        // The export listener flushes the filter frame and re-enforces order;
        // release it before those resources are disposed, so a later export
        // never reaches a torn-down control.
        [
          "unsubscribe-export-started",
          () => {
            offExportStarted?.();
            offExportStarted = null;
          },
        ],
        // Flush before destroy: the writes are debounced at 100ms, wide enough
        // for the control to be removed before the timer fires. unbindEvents
        // also flushes, but it only runs when a panel is attached.
        ["flush-filter-frame", () => deps.filterFrameOf().flushNow()],
        ["dispose-filter-frame", () => deps.filterFrameOf().dispose()],
        ["flush-persistence", () => flushLayerDoc(map)],
        ["destroy-label", () => deps.labelOf().destroy()],
        ["unbind-ui", () => deps.uiOf()?.unbindEvents()],
        ["flush-persistence-final", () => flushLayerDoc(map)],
        ["dispose-control-state", () => deps.controlStateOf().dispose()],
        ["dispose-layer-persistence", () => deps.persistenceOf().dispose()],
        [
          "clear-container",
          () => {
            // Teardown clears the owned panel subtree.
            const container = deps.uiContainerOf();
            if (container) container.replaceChildren();
          },
        ],
        ["destroy-panes", () => deps.panesOf().destroy()],
        // Last: the map must end with a valid LayerApi even when every step
        // above failed, or consumers keep holding this destroyed manager.
        // `force` is required: without it the existing (destroyed) manager
        // would short-circuit the stub replacement and stay live on the map.
        [
          "install-stub-api",
          () => {
            // Only the current owner may clean the slot: a control that was
            // already replaced must not downgrade the live owner to the stub.
            const map = deps.mapOf();
            const api = deps.layerApiOf();
            if (layerControlOf(map) !== api) return;
            unregisterLayerControl(map, api);
            ensureLayerApi(map, true);
          },
        ],
      ],
      failure =>
        deps.logOf().warn(`destroy step "${failure.name}" threw`, failure.error),
    );
    unregisterIconReplay(deps.onIconReplayOf());
    // Plain field resets — they cannot throw, and deciding them by step success
    // would leave a destroyed manager holding a dead UI or a stale registry.
    // The DOM is left alone: LayerController.destroy() drops the registry
    // without removing the registered layers from the map, so they are still
    // live — deleting their panes would drop them off the map.
    deps.clearUi();
    deps.clearUiContainer();
    deps.clearRegistry();
    deps.resetPendingRegistrations();
    deps.clearSurfaceIndex();
    deps.clearCapabilitySnapshot();
  };

  return {
    bindMapEvents,
    runApplicationTail,
    attach,
    dispose,
    // Exposed for the controller's internal surface (tests and the declaration
    // read the same handlers the host binds and unbinds).
    onLayerAdd,
    onLayerRemove,
  };
};

export {
  attachUi,
  bindLayerEvents,
  createPanelHost,
  onLayerContentChanged,
  unbindEvents,
};
