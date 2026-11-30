// SearchControl layer search — local index, ranking, public-contract writes.
//
// Only LayerAPI's documented read/write slots and the semantic event bus are
// used here. No panel DOM, no controller, no core/layer internals: the view is
// a read-only projection supplied by the controller and consumed as-is.
import { LAYER, SOURCE } from "../const.js";
import type { LayerIndexEntry, ResultItem } from "../type.js";
import { type SearchControlCtx } from "./util.js";
import { EVENTS, subscribe } from "#core/event/index.js";
import type { LayerView } from "#core/layer/index.js";
import { HINT_DURATION } from "#core/overlay/index.js";
import { ICON_INFO } from "#platform/icon.js";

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
    .filter(row => row.kind === "layer" && row.id !== undefined)
    .map(row => ({
      id: row.id!,
      name: row.name,
      role: row.role,
      ...(row.authorName === undefined ? {} : { authorName: row.authorName }),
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
  authorName: 1,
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

const hintLayer = (ctrl: SearchControlCtx, message: string): void => {
  map.foliplus!.hint.set(ctrl.config.name, "", message, {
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
    ...(entry.authorName === undefined ? {} : { authorName: entry.authorName }),
    onClick: () => {
      const api = map.foliplus?.LayerAPI;
      if (!api?.dispatch || !api.intentVisible) {
        hintLayer(ctrl, ctrl.T("layer_need_control"));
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
        hintLayer(ctrl, ctrl.T("layer_failed"));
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
    hintLayer(ctrl, ctrl.T("layer_failed"));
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

export {
  buildLayerIndex,
  clearRevealHighlight,
  layerResultItems,
  normalizeLayerQuery,
  rankLayers,
  subscribeLayerView,
  toggleLayer,
};
