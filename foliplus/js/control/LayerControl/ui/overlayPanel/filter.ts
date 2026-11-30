// LayerControl UI — Layer filter panel.
//
// Opens from the ⋮ menu on a row that declares the filter capability
// (`filterProvider` + `filterSetter`). The panel owns the shell, the
// kept/total readout and the Clear footer; the condition itself is delegated
// to a body in `filterBody.js`, one body per dimension. The panel is a pure
// view over the owner's `LayerFilterModel` and writes through
// `filterSetter`. The owner (the component that owns the row's unit)
// validates, clamps, re-renders and publishes LAYER_FILTER_CHANGE — the
// panel holds no filter state of its own, so a close/reopen reads back
// exactly what is committed.
//
// "No filter" and "a range equal to the full extent" are the same state:
// the owner collapses a full-range atom to `undefined` (a full-range atom
// would still exclude points missing the field, which is not what dragging
// both thumbs back to the ends means). The Clear button does the same write
// explicitly. The enum body applies the same rule to an empty value set.
//
// The panel's identity is the registry entry it was opened against, never a
// captured capability function: a same-id re-registration swaps the entry
// (and both functions), so the panel re-resolves by id on every read/write
// and closes itself when the entry it shows is no longer current.
//
// Panel shell follows `attr.ts` verbatim: `createRowPanel` for the surface and
// a per-map overlay-registry entry for dismiss. The registry owns the single
// document capture-phase mousedown and Escape dispatchers (the control disables
// click propagation, so bubble-phase never reaches `document`), and the entry's
// live panels answer "is this press mine" — no per-panel outside handler and no
// panel-level keydown live here.
import { displayName } from "../listPanel/rowView.js";
import type { LayerUI } from "../surface.js";
import { closeOverlays, subscribeLayerTearDown } from "../teardown.js";
import { type FilterBody, dimensionShapeKey, renderBody } from "./filterBody.js";
import {
  conditionStructureKey,
  conditionsShapeKey,
  deriveConditions,
} from "./filterCondition.js";
import { clearSurface, openSurface, registerSurfaceCloser } from "./openSurface.js";
import { EVENTS } from "#core/event/index.js";
import {
  type FilterDimension,
  type LayerFilter,
  type LayerFilterModel,
  type LayerInfo,
  ORDER_KIND,
} from "#core/layer/index.js";
import {
  type Dismiss,
  type PanelController,
  attachPanel,
  bindPanelPress,
  createPanel,
  createRowPanel,
  pinRowPanel,
  unpinRowPanel,
} from "#core/leaflet/index.js";
import { ensureOverlayRegistry } from "#core/overlay/index.js";
import { dom } from "#platform/dom.js";
import { formatNumber } from "#platform/format.js";
import { dropdownSurface } from "#platform/fullscreen.js";
import {
  PANEL_CLASS,
  buttonRow,
  dropdownOverlay,
  finishPanelReset,
  finishSlidersIn,
  firstUsableControl,
  panelButton,
  sectionDivider,
  syncPanelAction,
} from "#ui/index.js";
import * as CONST from "#control/LayerControl/const.js";
import * as SVGs from "#control/LayerControl/icon.js";

/** Format a count for the result readout: exact, grouped whole numbers
 *  ("2,500"), never a compact abbreviation. The readout answers "how many of
 *  the total survived", so rounding 2,500 to "2.5K" would hide the very
 *  precision it exists to report. The row column keeps the compact rule. */
const fmtCount = (n: number): string => formatNumber(n, "comma", "en", 0);

/** Format a slider value: enough decimals for the data's own precision,
 *  with float noise (0.30000000000000004) trimmed. */
const fmtValue = (v: number): string => String(Number(v.toFixed(6)));

/** No-op for an opaque nested group row: no body, no listeners to release. */
const noop = (): void => undefined;

/** The row registry entry viewed as a filter-capable component. */
type FilterCapability = {
  filterProvider: () => LayerFilterModel | null;
  filterSetter: (filter: LayerFilter) => void;
};

type FilterCapableInfo = LayerInfo & FilterCapability;

/** The one capability gate: the ⋮ menu and the panel both ask this, so an
 *  entry that renders an enabled menu item can never open to an empty
 *  panel (and a non-function truthy value cannot pass either). */
const isFilterCapable = (
  info: LayerInfo | null | undefined,
): info is FilterCapableInfo =>
  !!info &&
  typeof info.filterProvider === "function" &&
  typeof info.filterSetter === "function";

const filterCapabilityOf = (ui: LayerUI, layerId: string): FilterCapableInfo | null => {
  const info = ui.c.layerRegistry.get(layerId);
  return isFilterCapable(info) ? info : null;
};

/** One rendered panel body. `empty` means the owner reported no filterable
 *  data (no source selected, or no dimension on the snapshot). */
type FilterRowsView = Extract<FilterView, { kind: "rows" }>;

/** The shared model plus the fields a rows view paints. */
type FilterView =
  | { kind: "empty"; root: HTMLElement }
  | {
      kind: "rows";
      root: HTMLElement;
      model: LayerFilterModel;
      /** The dimension the body renders (the owner's first dimension). */
      dim: FilterDimension;
      /** Signature of the dimension the body was mounted from. */
      shapeKey: string;
      body: FilterBody;
      /** Multi-condition rows (empty on the single-condition path). */
      bodies: FilterBody[];
      multi: boolean;
      conditionsKey: string;
      structureKey: string;
      shapeKeys: string[];
      add?: HTMLElement;
      focusPath?: readonly number[];
      result: HTMLElement;
      clear: HTMLButtonElement;
    };

/** Everything the panel needs to keep its view and its owner identity in
 *  sync while it is open. Exported for `OverlayPanel`'s state declaration. */
interface FilterPanelState {
  item: HTMLElement;
  panel: HTMLElement;
  layerId: string;
  /** The registry entry the panel was opened against. Re-registration under
   *  the same id replaces the entry object; every read/write compares this
   *  identity so the panel can never write a retired owner. */
  entry: LayerInfo;
  content: HTMLElement;
  view: FilterView;
  /** True while a panel-originated write is in flight — the owner publishes
   *  LAYER_FILTER_CHANGE synchronously from the setter, and that self-signal
   *  must not rebuild the view under the user's pointer. */
  writing: boolean;
  /** A synthetic owner may report several dimensions. The panel renders the
   *  first one; warn once per open panel instead of throwing. */
  /** The dimension the range body edits. Derived per D8: the committed
   *  atom's field, else the first dimension — never persisted. */
  activeField: string | null;
  multiDimWarned: boolean;
  /** Monotonic write token: the owner's synchronous self-signal is skipped. */
  writeCounter: number;
  lastWriteToken: number;
}

interface FilterViewHooks {
  write: (filter: LayerFilter | undefined) => void;
  /** Field-switch hook: re-select the dimension the range body edits. */
  selectField: (field: string) => void;
  onCombiner?: (kind: "and" | "or") => void;
  addCondition?: () => void;
  removeCondition?: (path: readonly number[]) => void;
  selectCondition?: (field: string, path: readonly number[]) => void;
}

/** The body deps: the panel's translator, its write bridge, its number
 *  formatters and the popup surface an open enum dropdown portals onto. The
 *  body never reads the registry itself. */
const bodyDeps = (
  ui: LayerUI,
  hooks: FilterViewHooks,
): Parameters<typeof renderBody>[2] => ({
  T: ui.T,
  write: hooks.write,
  selectField: hooks.selectField,
  formatCount: fmtCount,
  formatValue: fmtValue,
  // Same surface contract the style panel's dropdowns use: an open popup
  // mounts on the map container, so native/pseudo fullscreen keeps it
  // on-screen.
  surface: dropdownSurface(ui.c.map.getContainer()),
  overlay: dropdownOverlay(ensureOverlayRegistry(ui.c.map)),
});

/** Pull the shared readout to the owner's current model: live kept/total text
 *  and the Clear state. Called after every write and on every external
 *  LAYER_FILTER_CHANGE, so the live region never lags the map. */
const syncReadout = (
  ui: LayerUI,
  view: FilterRowsView,
  model: LayerFilterModel,
): void => {
  const pct = model.total > 0 ? Math.round((model.kept / model.total) * 100) : 0;
  // Result readout: percentage first, then the kept / total pair in the
  // owner's unit as exact grouped integers ("42% (2,500 of 6,000) kept") —
  // unlike the row column's compact form. One sentence carries the whole
  // fact — there is no second ratio track.
  view.result.textContent = ui
    .T("filter_result")
    .replace("{pct}", String(pct))
    .replace("{kept}", fmtCount(model.kept))
    .replace("{total}", fmtCount(model.total));
  // Clear is the only footer action and it is live: disabled exactly when
  // there is nothing to clear (the owner reports no committed filter).
  syncPanelAction(view.clear, {
    disabled: !model.filter,
    enabledTitle: ui.T("filter_clear_tooltip"),
    disabledTitle: ui.T("filter_clear_disabled"),
  });
};

/** Push the owner's current model into the open view: the condition control
 *  and the shared readout. */
const syncView = (ui: LayerUI, view: FilterRowsView, model: LayerFilterModel): void => {
  view.model = model;
  view.bodies.forEach(body => body.sync(model));
  syncReadout(ui, view, model);
};

/** Result row — announced via aria-live so a drag reads "kept N of M", not
 *  two bare numbers. The panel owns it, not the condition body: every
 *  dimension kind reports through the same readout. */
const buildResultRow = (ui: LayerUI): { row: HTMLElement; result: HTMLElement } => {
  const result = dom.el("span", {
    class: CONST.CLASSES.FILTER_RESULT,
    "aria-live": "polite",
  });
  const row = dom.el(
    "div",
    { class: PANEL_CLASS.FORM_ROW },
    dom.el("span", { class: PANEL_CLASS.FORM_LABEL }, ui.T("filter_result_label")),
    dom.el("div", { class: PANEL_CLASS.FORM_CONTROL }, result),
  );
  return { row, result };
};

/** Clear footer — the explicit reset. Same vocabulary as the style panel's
 *  Reset footer. It is the only footer action: the panel is live, so a Done
 *  button would only duplicate a close. */
const buildFooter = (
  ui: LayerUI,
  hooks: FilterViewHooks,
  close: () => void,
): { footer: HTMLElement; clear: HTMLButtonElement } => {
  const clear = panelButton({
    label: ui.T("filter_clear"),
    className: CONST.CLASSES.FILTER_CLEAR,
  });
  clear.addEventListener("click", () => {
    finishPanelReset({
      restore: () => hooks.write(undefined),
      // The owner write is the only step here; report it instead of letting a
      // throwing setter swallow the focus half of the reset outcome.
      onError: error => ui.log.warn("filter clear failed", error),
      close,
      // Clearing disables Clear itself; focus falls to the panel's first
      // usable control so keyboard users can keep going (the same resolver
      // the style panel's Reset uses).
      focus: () => {
        const panel = clear.closest<HTMLElement>(
          `.${CONST.CLASSES.FILTER_PANEL}`,
        ) as HTMLElement;
        return firstUsableControl(panel);
      },
    });
  });
  const footer = dom.el("div", {}, sectionDivider(), buttonRow(clear));
  return { footer, clear };
};

/** Empty state: the row declares no filterable data (no source selected,
 *  or no dimension on the snapshot). The message is the panel's body; the
 *  entry is never silently dead. */
const buildEmptyState = (ui: LayerUI): FilterView => ({
  kind: "empty",
  root: dom.el("div", { class: CONST.CLASSES.FILTER_EMPTY }, ui.T("filter_empty")),
});
const mountView = (
  ui: LayerUI,
  state: FilterPanelState,
  hooks: FilterViewHooks,
  model: LayerFilterModel | null,
): void => {
  finishSlidersIn(state.content);
  if (state.view.kind === "rows") state.view.bodies.forEach(body => body.destroy());
  const dim =
    model?.dimensions.find(d => d.field === state.activeField) ??
    model?.dimensions[0] ??
    null;
  if (!model || !dim) {
    state.view = buildEmptyState(ui);
    state.content.replaceChildren(state.view.root);
    return;
  }
  const deps = bodyDeps(ui, hooks);
  const removeLabel = ui.T("remove_condition");
  ui.T("filter_condition");
  const { conditions, combiner } = deriveConditions(model);
  const multi = model.multiCondition === true;
  let bodies: FilterBody[];
  let conditionHost: HTMLElement;
  let add: HTMLElement | undefined;
  let combinerRow: HTMLElement | undefined;
  if (multi) {
    // Each condition is addressed by its AST path; bodies never look each
    // other up by field. Nested groups are opaque and get no mutable body.
    bodies = conditions.map(cond => {
      if (cond.opaque) {
        const root = dom.el(
          "div",
          { class: CONST.CLASSES.FILTER_EMPTY },
          ui.T("filter_condition_group_pending"),
        );
        root.dataset.filterPath = cond.path.join(".");
        return {
          root,
          dimension: dim,
          sync: noop,
          destroy: noop,
        } as FilterBody;
      }
      const condDim = model.dimensions.find(d => d.field === cond.field) ?? dim;
      const body = renderBody(condDim, model, deps);
      body.root.dataset.filterPath = cond.path.join(".") || "root";
      if (conditions.length > 1) {
        const remove = dom.el("button", { type: "button", title: removeLabel }, "×");
        // listener-exempt: panel-owned Remove button issues one owner write
        remove.onclick = () => hooks.removeCondition?.(cond.path);
        body.root.appendChild(remove);
      }
      return body;
    });
    conditionHost = dom.el("div", {}, ...bodies.map(b => b.root));
    const radiogroup = dom.el("div", { role: "radiogroup" });
    ui.T("filter_condition");
    for (const kind of ["and", "or"] as const) {
      const btn = dom.el("button", {
        type: "button",
        role: "radio",
        "aria-checked": String(combiner === kind),
        title: kind === "and" ? ui.T("combiner_and") : ui.T("combiner_or"),
      });
      // listener-exempt: panel-owned combiner button toggles only its own AST root
      btn.onclick = () => hooks.onCombiner?.(kind);
      radiogroup.appendChild(btn);
    }
    combinerRow = radiogroup;
    const addButton = dom.el("button", { type: "button" }, ui.T("add_condition"));
    // listener-exempt: panel-owned Add button issues a single owner write
    addButton.onclick = () => hooks.addCondition?.();
    add = addButton;
  } else {
    bodies = [renderBody(dim, model, deps)];
    conditionHost = bodies[0].root;
  }
  const resultRow = buildResultRow(ui);
  const footerParts: HTMLElement[] = [];
  if (combinerRow) footerParts.push(combinerRow);
  const { footer, clear } = buildFooter(ui, hooks, () => closeFilterPanel(ui, true));
  footerParts.push(footer);
  if (add) footerParts.push(add);
  const root = dom.el("div", {}, conditionHost, resultRow.row, ...footerParts);
  const view: FilterRowsView = {
    kind: "rows",
    root,
    model,
    dim,
    shapeKey: dimensionShapeKey(dim),
    body: bodies[0],
    bodies,
    multi,
    conditionsKey: conditionsShapeKey(conditions),
    structureKey: conditionStructureKey(model),
    shapeKeys: bodies.map((_, index) =>
      dimensionShapeKey(
        model.dimensions.find(d => d.field === conditions[index]?.field) ?? dim,
      ),
    ),
    add,
    result: resultRow.result,
    clear,
    focusPath: state.view.kind === "rows" ? state.view.focusPath : undefined,
  };
  state.view = view;
  state.content.replaceChildren(root);
  if (view.focusPath) {
    const marker = root.querySelector<HTMLElement>(
      `[data-path="${view.focusPath.join(".")}"]`,
    );
    const target =
      marker?.querySelector<HTMLElement>("select, button, input") ?? marker;
    target?.focus({ preventScroll: true });
    view.focusPath = undefined;
  }
  syncView(ui, view, model);
};

/** Re-read the panel's model from the owner and reconcile the view. The
 *  caller has already verified the registry entry identity. */
const reconcile = (
  ui: LayerUI,
  state: FilterPanelState,
  hooks: FilterViewHooks,
  cap: FilterCapability,
): void => {
  const model = cap.filterProvider();
  // D8: the active field is the committed atom's or enum's field, else the first dimension.
  const committedField =
    model?.filter?.kind === "atom" || model?.filter?.kind === "enum"
      ? model.filter.field
      : null;
  if (committedField) state.activeField = committedField;
  else if (
    !state.activeField ||
    !model?.dimensions.some(d => d.field === state.activeField)
  ) {
    state.activeField = model?.dimensions[0]?.field ?? null;
  }
  const dim =
    model?.dimensions.find(d => d.field === state.activeField) ??
    model?.dimensions[0] ??
    null;
  if (!model || !dim) {
    // Nothing filterable: keep an already-mounted empty body instead of
    // rebuilding it on every owner signal.
    if (state.view.kind !== "empty") mountView(ui, state, hooks, null);
    return;
  }
  if (model.dimensions.length > 1 && !state.multiDimWarned) {
    state.multiDimWarned = true;
    ui.log.warn(
      `filter owner "${state.layerId}" reports ${model.dimensions.length} dimensions; rendering only the first`,
    );
  }
  if (
    state.view.kind === "rows" &&
    state.view.shapeKey === dimensionShapeKey(dim) &&
    state.view.structureKey === conditionStructureKey(model) &&
    state.view.multi === Boolean(model.multiCondition)
  ) {
    syncView(ui, state.view, model);
    return;
  }
  mountView(ui, state, hooks, model);
};

/** Resolve the capability for a live read/write — by id, against the entry
 *  the panel was opened for. Null means the row was re-registered or lost the
 *  capability while the panel was open; the caller closes the surface. */
const resolveCapability = (
  ui: LayerUI,
  state: FilterPanelState,
): FilterCapableInfo | null => {
  const info = ui.c.layerRegistry.get(state.layerId);
  if (!info || info !== state.entry) return null;
  return isFilterCapable(info) ? info : null;
};

/** Subscribe the open panel to owner changes:
 *  - LAYER_FILTER_CHANGE → re-read the model (external clear, revalidation on
 *    content change, another capability caller);
 *  - LAYER_ITEM_UPDATED / REFRESHED → close when the same id now resolves to
 *    a different registry entry, so a stale panel cannot keep showing (or
 *    writing) the retired owner.
 *  Returns the combined unsubscribe, stored on `OverlayPanel`. */
const subscribeFilterSignals = (
  ui: LayerUI,
  state: FilterPanelState,
  hooks: FilterViewHooks,
): (() => void) => {
  const refresh = (payload?: { writeToken?: number }): void => {
    // A self-signal carries the token minted by our own hook; rebuilding
    // here would drop the slider session mid-drag.
    if (payload?.writeToken === state.lastWriteToken) return;
    if (state.writing) return;
    const cap = resolveCapability(ui, state);
    if (!cap) {
      closeFilterPanel(ui, false);
      return;
    }
    reconcile(ui, state, hooks, cap);
  };
  const onEntrySignal = ({ id }: { id: string }): void => {
    if (id !== state.layerId) return;
    const current = ui.c.layerRegistry.get(id);
    if (current !== state.entry) closeFilterPanel(ui, false);
  };
  // Anchor-teardown contract (cross-panel): LAYER_DELETED (component clear)
  // and LAYER_REMOVED (unregister) both close the panel — the shared helper
  // owns the decision, see subscribeLayerTearDown in teardown.ts.
  const unsubs = [
    ui.events.on(EVENTS.LAYER_FILTER_CHANGE, ({ id }) => {
      if (id === state.layerId) refresh();
    }),
    // The option set of an enum dimension can follow the row's item count
    // (only the measurement types that exist are offered), so an item count
    // change re-reads the owner model and rebuilds the body when the options
    // changed.
    ui.events.on(EVENTS.LAYER_ITEM_COUNT_CHANGE, ({ id }) => {
      if (id === state.layerId) refresh();
    }),
    ui.events.on(EVENTS.LAYER_ITEM_UPDATED, onEntrySignal),
    ui.events.on(EVENTS.LAYER_ITEM_REFRESHED, onEntrySignal),
    ui.events.on(EVENTS.LAYER_ITEM_REMOVED, onEntrySignal),
    subscribeLayerTearDown(ui, state.layerId, () => {
      closeFilterPanel(ui, false);
    }),
  ];
  return () => unsubs.forEach(off => off());
};

/** Open the filter panel for a given layer row. */
const openFilterPanel = (ui: LayerUI, item: HTMLElement): void => {
  closeOverlays(ui);

  const layerId = item.getAttribute(CONST.DATA.LAYER_ID) ?? "";
  const layerInfo = ui.c.layerRegistry.get(layerId);
  if (!layerInfo) return;
  const cap = filterCapabilityOf(ui, layerId);

  // The row's title names the layer; the dialog itself is named by what
  // the surface is, so a screen reader announces the panel, not the layer
  // twice — same convention `attr.ts` follows.
  const { panel, header, content } = createRowPanel({
    cssClass: CONST.CLASSES.FILTER_PANEL,
    title: displayName(ui, layerId) || layerId,
    ariaLabel: ui.T("filter_layer"),
    iconSvg: SVGs.ICON_FILTER,
    closeTitle: ui.T("close_title"),
    iconClass: `${CONST.CLASSES.FILTER_ICON} ${PANEL_CLASS.ICON}`,
  });

  const state: FilterPanelState = {
    item,
    panel,
    layerId,
    entry: layerInfo,
    content,
    view: buildEmptyState(ui),
    activeField: null,
    writing: false,
    multiDimWarned: false,
    writeCounter: 0,
    lastWriteToken: 0,
  };
  content.appendChild(state.view.root);

  const hooks: FilterViewHooks = {
    write: filter => {
      state.lastWriteToken = ++state.writeCounter;
      const live = resolveCapability(ui, state);
      if (!live) {
        closeFilterPanel(ui, false);
        return;
      }
      state.writing = true;
      try {
        live.filterSetter(filter);
      } finally {
        state.writing = false;
      }
      // The owner may have retired itself synchronously (a reset inside the
      // setter closes this panel through LAYER_FILTER_CHANGE → no, the
      // signal is suppressed while writing, so re-check here).
      if (ui.overlayPanel.activeFilterPanel !== state) return;
      const after = resolveCapability(ui, state);
      if (!after) {
        closeFilterPanel(ui, false);
        return;
      }
      reconcile(ui, state, hooks, after);
    },
    selectField: field => {
      state.lastWriteToken = ++state.writeCounter;
      const live = resolveCapability(ui, state);
      if (!live) {
        closeFilterPanel(ui, false);
        return;
      }

      state.activeField = field;
      state.writing = true;
      try {
        live.filterProvider()?.onField?.(field);
      } finally {
        state.writing = false;
      }
      // The owner publishes LAYER_FILTER_CHANGE after clearing, but it is
      // suppressed while writing; reconcile here to rebuild for the new field.
      if (ui.overlayPanel.activeFilterPanel !== state) return;
      const freshCap = resolveCapability(ui, state);
      if (freshCap) reconcile(ui, state, hooks, freshCap);
    },
  };
  const mutate = (action: () => void, focusPath?: readonly number[]): void => {
    state.lastWriteToken = ++state.writeCounter;
    const live = resolveCapability(ui, state);
    if (!live) {
      closeFilterPanel(ui, false);
      return;
    }
    const model = live.filterProvider();
    if (!model?.multiCondition) return;
    if (state.view.kind === "rows") state.view.focusPath = focusPath;
    action();
    if (ui.overlayPanel.activeFilterPanel !== state) return;
    const fresh = resolveCapability(ui, state);
    if (fresh) reconcile(ui, state, hooks, fresh);
  };
  hooks.onCombiner = kind =>
    mutate(() => {
      const model = resolveCapability(ui, state)?.filterProvider();
      model?.onCombiner?.(kind);
    });
  hooks.addCondition = () => {
    const model = resolveCapability(ui, state)?.filterProvider();
    const count = deriveConditions(model ?? { dimensions: [], filter: undefined })
      .conditions.length;
    mutate(() => model?.onAddCondition?.(), [count]);
  };
  hooks.removeCondition = path =>
    mutate(() => {
      const model = resolveCapability(ui, state)?.filterProvider();
      model?.onRemoveCondition?.(path);
    });
  hooks.selectCondition = (field, path) =>
    mutate(() => {
      const model = resolveCapability(ui, state)?.filterProvider();
      model?.onSelectCondition?.(field, path);
    });

  // Render the owner's current model (empty state when the owner reports no
  // filterable data — a stale row that still reached the panel).
  if (cap) reconcile(ui, state, hooks, cap);

  // Division of labour (single authority, no overlap): the PanelController
  // owns the dismissal contract (outside press, Escape, closeFromClick,
  // swallowPress, rank, exclusiveGroup, clearsCursorOnClose). "What is open"
  // lives in the one state machine (overlayPanel/openSurface.ts); the record
  // there carries the display handles (item / panel / layerId), and the detach
  // pipe is the *OverlayUnregister resource below (each close detaches exactly
  // once so the next open can re-attach). A controller is rebuilt per open, so
  // it is not a persistent handle.
  // The PanelController owns the dismissal contract: closeFromClick swallows
  // the close-button press and closes with focus restore, swallowPress keeps
  // a mousedown off the row's drag handler. The registry entry is generated
  // by attachPanel below.
  const controller: PanelController = createPanel({
    owner: ORDER_KIND.LAYER,
    localId: "filter",
    rank: 700,
    exclusiveGroup: "map:panel",
    clearsCursorOnClose: true,
    dismiss: { outsidePress: "mousedown" } satisfies Partial<Dismiss>,
    root: () => ui.overlayPanel.activeFilterPanel?.panel ?? null,
    open: () => {
      item.style.position = "relative";
      item.appendChild(panel);
      // The layer list is a scrolling box with overflow hidden; pin to viewport.
      pinRowPanel(panel, item);
    },
    close: ({ restoreFocus }) => {
      closeFilterPanel(ui, restoreFocus);
      return true;
    },
  });

  // Header click dismisses, matching `attr.ts` — the × sits inside the
  // header, so one listener covers both. The press is stopped here (the same
  // guarantee as the ⋮ menu): closing the panel removes it mid-dispatch, so
  // the click would otherwise keep walking its original path with no live
  // control ancestor and land on the map.
  header.addEventListener("click", e => controller.closeFromClick(e));

  // The panel sits inside a draggable layer row: a press on the panel
  // must neither start a row drag nor inherit `user-select: none`. The
  // mousedown is stopped here (the row's own handlers live on the
  // container); the registry entry below classifies the press as inside or
  // outside this surface — `dragstart` is dispatched on the draggable row, so
  // it cannot answer that.
  bindPanelPress(panel, controller);

  // Register the open surface with the per-map overlay registry: it owns the
  // one document capture-phase mousedown dispatcher and the one Escape
  // dispatcher, so this panel adds neither. A press outside the entry's live
  // panels dismisses it; Escape closes it by ESC_PRIORITY rank. There is
  // deliberately no panel-level keydown — an open enum popup is the shared
  // dropdown's own window-capture claim, which runs before the registry and
  // stops the event, so one Escape closes the popup and the next one reaches
  // this layer.
  openSurface(ui, { kind: "filter", state });
  // Same controller wiring as attr.ts: the dismissal contract and registry
  // identity live on the PanelController; attachPanel generates the entry
  // (id "layer.filter") and returns the detach the close path uses.
  ui.overlayPanel.filterOverlayUnregister = attachPanel(ui.c.map, controller);
  controller.open();
  ui.overlayPanel.filterUnsubscribe = subscribeFilterSignals(ui, state, hooks);
};

/** Close the filter panel. `setFocus = true` returns focus to the row. */
const closeFilterPanel = (ui: LayerUI, setFocus: boolean): void => {
  const state = ui.overlayPanel.activeFilterPanel;
  ui.overlayPanel.filterOverlayUnregister?.();
  ui.overlayPanel.filterOverlayUnregister = null;
  if (ui.overlayPanel.filterUnsubscribe) {
    ui.overlayPanel.filterUnsubscribe();
    ui.overlayPanel.filterUnsubscribe = null;
  }
  if (!state) return;
  const { item, panel } = state;
  // Clear the state before the DOM goes: a slider's finish below can publish,
  // and a subscriber that re-enters this close must see no surface.
  clearSurface(ui, "filter");
  // A live drag has already produced a value; finish it before the DOM
  // goes, or its change event is lost with the node (style-panel recipe).
  finishSlidersIn(panel);
  if (state.view.kind === "rows") state.view.bodies.forEach(body => body.destroy());
  unpinRowPanel(item);
  panel.remove();
  if (setFocus) item.focus();
};

// The state machine's close dispatch for this kind. setFocus stays false:
// being replaced by another surface is not a user dismissal.
registerSurfaceCloser("filter", ui => closeFilterPanel(ui, false));

export { closeFilterPanel, filterCapabilityOf, isFilterCapable, openFilterPanel };
export type { FilterPanelState };
