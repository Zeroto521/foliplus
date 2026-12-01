// SearchControl layer search — local index, ranking, public-contract writes.
//
// Only LayerAPI's documented read/write slots and the semantic event bus are
// used here. No panel DOM, no controller, no core/layer internals: the view is
// a read-only projection supplied by the controller and consumed as-is.
import { LAYER, SEARCH_MODE, SOURCE } from "../const.js";
import type { ResultItem } from "../type.js";
import { removePanel, renderResults } from "./search.js";
import { type SearchControlCtx } from "./util.js";
import { EVENTS, subscribe } from "#core/event/index.js";
import { isRealLayerControl } from "#core/layer/index.js";
import {
  type LayerMatch,
  buildLayerSearchIndex,
  layerVisibilityCommand,
  normalizeLayerQuery,
  rankLayerSearch,
} from "#core/layer/search.js";
import { HINT_DURATION } from "#core/overlay/index.js";
import { ICON_INFO } from "#platform/icon.js";

const buildLayerIndex = buildLayerSearchIndex;
const rankLayers = (
  index: Parameters<typeof rankLayerSearch>[0],
  raw: string,
  cap = LAYER.MAX_ITEMS,
) => rankLayerSearch(index, raw, cap);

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
  matches: readonly LayerMatch[],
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
      const ok = api.dispatch(
        layerVisibilityCommand(entry.id, api.intentVisible(entry.id)),
      );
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
    hintLayer(ctrl, ctrl.T("layer_need_control"));
    return false;
  }
  const visible = !api.intentVisible(id);
  const ok = api.dispatch(layerVisibilityCommand(id, visible));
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

/** What a LAYER rebuild should paint, decided from the public view alone. */
type LayerRebuildPlan =
  | { readonly kind: "stale" }
  | { readonly kind: "suspended" }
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
  // A dismissed panel is not a render target: a late view event or a pending
  // debounce must never resurrect a result list the user closed.
  if (ctrl.layerSuspended) return { kind: "suspended" };
  if (ctrl.mode !== SEARCH_MODE.LAYER || seq < ctrl.layerSeq) return { kind: "stale" };
  ctrl.layerSeq = seq;
  const api = map.foliplus?.LayerAPI;
  // Capability check, not the self-reported flag: the lightweight stub owns a
  // view too, but only the controller can answer a visibility command.
  if (
    !api ||
    !isRealLayerControl(api) ||
    !api.view ||
    !api.getLayer ||
    !api.dispatch ||
    !api.intentVisible
  ) {
    return { kind: "unavailable" };
  }
  const view = api.view();
  // The view projection is cached by version; filtering a keystroke must not
  // rebuild the index or re-walk the registry.
  if (ctrl.layerIndex === undefined || ctrl.layerIndexVersion !== view.version) {
    ctrl.layerIndex = buildLayerIndex(view);
    ctrl.layerIndexVersion = view.version;
  }
  const index = ctrl.layerIndex;
  const raw = ctrl.inp.value.trim();
  // Rank the whole match set before the display cap: the truncation notice
  // needs the count of matching layers BEFORE slicing. Dead ids are filtered
  // first so a removed layer cannot fake a "more layers" hint either.
  const liveMatches = rankLayers(index, raw, Number.POSITIVE_INFINITY).filter(match =>
    api.getLayer?.(match.entry.id),
  );
  const matches = liveMatches.slice(0, LAYER.MAX_ITEMS);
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
    truncated: liveMatches.length > LAYER.MAX_ITEMS,
  };
};

/** One plan, one hint at most: an empty/unavailable state never stacks two
 *  hints, and a healthy result list is only annotated when the cap bit. */
const applyLayerPlan = (ctrl: SearchControlCtx, plan: LayerRebuildPlan): void => {
  if (plan.kind === "stale" || plan.kind === "suspended") return;
  if (plan.kind === "unavailable") {
    hintLayer(ctrl, ctrl.T("layer_need_control"));
    removePanel(ctrl);
    return;
  }
  if (plan.kind === "empty") {
    hintLayer(ctrl, ctrl.T(plan.hintKey));
    announceLayer(ctrl, ctrl.T("layer_no_match"));
    removePanel(ctrl);
    return;
  }
  renderResults(ctrl, [...plan.items]);
  announceLayer(ctrl, plan.announcement);
  if (plan.truncated) hintLayer(ctrl, ctrl.T("layer_more"));
};

/** Hard boundary for a mode switch or destroy: no late debounce, no reveal
 *  highlight, no view subscription, and the build counter restarts at zero. */
/** Close is a render boundary: cancel the queued local search and refuse
 *  late view callbacks until an expand or fresh input re-arms the panel. */
const suspendLayerMode = (ctrl: SearchControlCtx): void => {
  ctrl.layerSuspended = true;
  ctrl.timers.clear("layer-search");
};

const resumeLayerMode = (ctrl: SearchControlCtx): void => {
  ctrl.layerSuspended = false;
};

const resetLayerMode = (ctrl: SearchControlCtx): void => {
  ctrl.timers.clear("layer-search");
  clearRevealHighlight(ctrl);
  ctrl.layerUnsubscribe?.();
  ctrl.layerUnsubscribe = null;
  ctrl.layerSeq = 0;
  ctrl.layerSuspended = false;
  ctrl.layerIndex = undefined;
  ctrl.layerIndexVersion = undefined;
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
  resumeLayerMode,
  subscribeLayerView,
  suspendLayerMode,
  toggleLayer,
};
