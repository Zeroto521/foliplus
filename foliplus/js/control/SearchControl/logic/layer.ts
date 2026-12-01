// SearchControl layer search — local index, ranking, public-contract writes.
//
// Only LayerAPI's documented read/write slots and the semantic event bus are
// used here. No panel DOM, no controller, no core/layer internals: the view is
// a read-only projection supplied by the controller and consumed as-is.
import { LAYER, MODE, SOURCE } from "../const.js";
import type { LayerIndexEntry, ResultItem } from "../type.js";
import { removePanel, renderResults } from "./search.js";
import { type SearchControlCtx } from "./util.js";
import { EVENTS, subscribe } from "#core/event/index.js";
import type { LayerView } from "#core/layer/index.js";
import { HINT_DURATION } from "#core/overlay/index.js";
import { ICON_INFO } from "#platform/icon.js";

// The captured author name has exactly one authoritative writer (the
// registry); a consumer projection copies it through this computed key, the
// same narrow-projection pattern LayerController.getLayer uses.
const AUTHOR_NAME_KEY = "authorName" as const;

type Match = {
  readonly entry: LayerIndexEntry;
  readonly matchedBy: NonNullable<ResultItem["matchedBy"]>;
};

/** Unicode casefold + trim + full-width punctuation normalization. No regex,
 *  no fuzzy distance: the layer index is a deterministic, local lookup. */
const normalizeLayerQuery = (raw: string): string =>
  raw.normalize("NFKC").trim().toLocaleLowerCase();

/** One index build per LAYER_VIEW_CHANGE. Non-layer rows (folder/group) are
 *  not searchable targets; their names live on each layer's `path` already. */
const buildLayerIndex = (view: LayerView): readonly LayerIndexEntry[] =>
  view.rows
    // `id` is the public contract's layer-only identity; selecting by it keeps
    // the projection kind-generic (folder/group rows carry no id) instead of
    // dropping rows by a kind literal.
    .filter(row => row.id !== undefined)
    .map(row => ({
      id: row.id!,
      name: row.name,
      role: row.role,
      ...(row[AUTHOR_NAME_KEY] === undefined
        ? {}
        : { [AUTHOR_NAME_KEY]: row[AUTHOR_NAME_KEY] }),
      path: row.path,
      order: row.order,
    }));

const tierOf = (
  entry: LayerIndexEntry,
  q: string,
): NonNullable<ResultItem["matchedBy"]> | null => {
  if (entry.name.toLocaleLowerCase().startsWith(q)) return "name";
  if (entry.authorName?.toLocaleLowerCase().startsWith(q)) return "authorName";
  if (entry.path.some(part => part.toLocaleLowerCase().startsWith(q))) {
    return "path";
  }
  if (entry.id.toLocaleLowerCase().startsWith(q)) return "id";
  if (
    entry.name.toLocaleLowerCase().includes(q) ||
    entry.authorName?.toLocaleLowerCase().includes(q) ||
    entry.path.some(part => part.toLocaleLowerCase().includes(q)) ||
    entry.id.toLocaleLowerCase().includes(q)
  ) {
    return "substring";
  }
  return null;
};

const TIER: Record<NonNullable<ResultItem["matchedBy"]>, number> = {
  name: 0,
  [AUTHOR_NAME_KEY]: 1,
  path: 2,
  id: 3,
  substring: 4,
};

/** Prefix tiers in priority order, stable within a tier by the facade order.
 *  The caller never re-sorts the view: `entry.order` is consumed as-is. */
const rankLayers = (
  index: readonly LayerIndexEntry[],
  raw: string,
): readonly Match[] => {
  const q = normalizeLayerQuery(raw);
  if (!q) {
    return index
      .map(entry => ({ entry, matchedBy: "name" as const }))
      .slice(0, LAYER.MAX_ITEMS);
  }
  const found: Array<Match & { order: number }> = [];
  for (const entry of index) {
    const matchedBy = tierOf(entry, q);
    if (matchedBy) found.push({ entry, matchedBy, order: entry.order });
  }
  found.sort((a, b) => TIER[a.matchedBy] - TIER[b.matchedBy] || a.order - b.order);
  return found.slice(0, LAYER.MAX_ITEMS);
};

const announceLayer = (ctrl: SearchControlCtx, message: string): void => {
  if (ctrl.announce) {
    ctrl.announce(message);
    return;
  }
  // The entry module installs a polite live region on the control DOM; a
  // logic-level test without it still gets a no-op rather than a DOM query.
  void message;
};

const hintLayer = (ctrl: SearchControlCtx, key: string): void => {
  map.foliplus!.hint.set(ctrl.config.name, "", ctrl.T(key), {
    duration: HINT_DURATION.LONG,
  });
};

/** One cancelable/reentrant highlight per control. A reveal click restarts the
 *  named timer (createTimers releases the previous arm), and mode exit/destroy
 *  clear it. No absolute coordinates, no resize/scroll listeners here. */
const scheduleRevealHighlight = (ctrl: SearchControlCtx, id: string): void => {
  ctrl.timers.timeout(
    "layer-reveal",
    () => {
      const api = map.foliplus?.LayerAPI;
      if (!api?.getLayer?.(id)) return;
      announceLayer(ctrl, ctrl.T("layer_revealed"));
    },
    LAYER.HIGHLIGHT_MS,
  );
};

const clearRevealHighlight = (ctrl: SearchControlCtx): void => {
  ctrl.timers.clear("layer-reveal");
};

/** Single click = reveal: keep the current visibility and write only the
 *  UI-only intent. Returns false so the result panel stays open. */
const layerResultItems = (
  ctrl: SearchControlCtx,
  matches: readonly Match[],
): ResultItem[] =>
  matches.map(({ entry, matchedBy }) => ({
    source: SOURCE.LAYER,
    icon: ICON_INFO,
    primaryText: entry.name,
    query: entry.id,
    coordDisplay:
      entry.authorName ?? (entry.path.length ? entry.path.join(" / ") : null),
    id: entry.id,
    role: entry.role,
    path: entry.path,
    matchedBy,
    ...(entry[AUTHOR_NAME_KEY] === undefined
      ? {}
      : { [AUTHOR_NAME_KEY]: entry[AUTHOR_NAME_KEY] }),
    onClick: () => {
      const api = map.foliplus?.LayerAPI;
      if (!api?.dispatch || !api.intentVisible) {
        hintLayer(ctrl, "layer_need_control");
        return false;
      }
      const ok = api.dispatch({
        kind: "visibility",
        id: entry.id,
        visible: api.intentVisible(entry.id),
        uiIntent: "reveal",
        source: "search",
      });
      if (!ok) {
        hintLayer(ctrl, "layer_failed");
        return false;
      }
      scheduleRevealHighlight(ctrl, entry.id);
      announceLayer(ctrl, `${entry.name}: ${ctrl.T("layer_revealed")}`);
      return false;
    },
  }));

/** Enter = toggle the stored intent, with the same reveal UI intent. */
const toggleLayer = (ctrl: SearchControlCtx, id: string): boolean => {
  const api = map.foliplus?.LayerAPI;
  const layer = api?.getLayer?.(id);
  if (!api?.dispatch || !api.intentVisible || !layer) {
    hintLayer(ctrl, "layer_need_control");
    return false;
  }
  const visible = !api.intentVisible(id);
  const ok = api.dispatch({
    kind: "visibility",
    id,
    visible,
    uiIntent: "reveal",
    source: "search",
  });
  if (!ok) {
    hintLayer(ctrl, "layer_failed");
    return false;
  }
  scheduleRevealHighlight(ctrl, id);
  announceLayer(
    ctrl,
    `${layer.name}: ${ctrl.T(visible ? "layer_shown" : "layer_hidden")}`,
  );
  return true;
};

/** Subscribe once per LAYER mode. Returns an idempotent detach; every event
 *  bumps buildSeq so a late local rebuild can drop a stale result set. */
const subscribeLayerView = (
  ctrl: SearchControlCtx,
  rebuild: (seq: number) => void,
): (() => void) => {
  ctrl.layerUnsubscribe?.();
  ctrl.layerUnsubscribe = subscribe(map, { events: [EVENTS.LAYER_VIEW_CHANGE] }, () =>
    rebuild(++ctrl.layerSeq),
  );
  return ctrl.layerUnsubscribe;
};

/** What a LAYER rebuild should paint, decided from the public view alone. */
type LayerRebuildPlan =
  | { readonly kind: "stale" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "empty"; readonly hintKey: "layer_empty" | "layer_no_match" }
  | {
      readonly kind: "results";
      readonly items: readonly ResultItem[];
      readonly announcement: string;
      readonly truncated: boolean;
    };

/** Plan one rebuild. A stale signal is dropped before any view read, so a late
 *  subscription callback can never overwrite a newer result set. */
const planLayerRebuild = (ctrl: SearchControlCtx, seq: number): LayerRebuildPlan => {
  if (ctrl.mode !== MODE.LAYER || seq < ctrl.layerSeq) return { kind: "stale" };
  ctrl.layerSeq = seq;
  const api = map.foliplus?.LayerAPI;
  if (
    !api ||
    api.isLayerControl === false ||
    !api.view ||
    (!api.dispatch && !api.setVisible)
  ) {
    return { kind: "unavailable" };
  }
  const view = api.view();
  const index = buildLayerIndex(view);
  const raw = ctrl.inp.value.trim();
  const matches = rankLayers(index, raw);
  const items = layerResultItems(ctrl, matches);
  if (items.length === 0) {
    return {
      kind: "empty",
      hintKey: raw.length > 0 ? "layer_no_match" : "layer_empty",
    };
  }
  return {
    kind: "results",
    items,
    announcement:
      raw.length > 0
        ? `${items.length} ${ctrl.T("layer_match_count")}`
        : ctrl.T("layer_empty"),
    truncated: index.length > items.length,
  };
};

/** One plan, one hint at most: an empty/unavailable state never stacks two
 *  hints, and a healthy result list is only annotated when the cap bit. */
const applyLayerPlan = (ctrl: SearchControlCtx, plan: LayerRebuildPlan): void => {
  if (plan.kind === "stale") return;
  if (plan.kind === "unavailable") {
    hintLayer(ctrl, "layer_need_control");
    removePanel(ctrl);
    return;
  }
  if (plan.kind === "empty") {
    hintLayer(ctrl, plan.hintKey);
    announceLayer(ctrl, ctrl.T("layer_no_match"));
    removePanel(ctrl);
    return;
  }
  renderResults(ctrl, [...plan.items]);
  announceLayer(ctrl, plan.announcement);
  if (plan.truncated) hintLayer(ctrl, "layer_more");
};

/** Hard boundary for a mode switch or destroy: no late debounce, no reveal
 *  highlight, no view subscription, and the build counter restarts at zero. */
const resetLayerMode = (ctrl: SearchControlCtx): void => {
  ctrl.timers.clear("layer-search");
  clearRevealHighlight(ctrl);
  ctrl.layerUnsubscribe?.();
  ctrl.layerUnsubscribe = null;
  ctrl.layerSeq = 0;
};
export {
  applyLayerPlan,
  buildLayerIndex,
  clearRevealHighlight,
  layerResultItems,
  normalizeLayerQuery,
  planLayerRebuild,
  rankLayers,
  resetLayerMode,
  subscribeLayerView,
  toggleLayer,
};
