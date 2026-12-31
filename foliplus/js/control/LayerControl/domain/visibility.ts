// control/LayerControl/domain/visibility — the visibility core: intent read, factor query and public verdict.
//
// Pure relocation of the controller's visibility block. The part owns no state: the panel, registry, map, resolved-layer walk, filter cache and public LayerApi are explicit dependencies, so the public LayerApi methods stay thin forwarders.
import { readDeclaredOpacity } from "../declared/index.js";
import type { LayerUI } from "../ui/index.js";
import { INTENT, getIntent } from "../ui/intent.js";
import {
  FILTER_SOURCE,
  HIDDEN,
  type LayerApi,
  type LayerDispatchResult,
  type LayerFilterFeatures,
  type LayerRecord,
  type LayerRegistry,
  type VisibilityQuery,
  type VisibilityVerdict,
  filterLeafSet,
  isPaintedAtZoom,
  resolvePaintOpacity,
  resolveVisibility,
} from "#core/layer/index.js";

/** One closed dispatch answer: the controller owns the branch, this owns the shape. */
const reject = (
  reason: Extract<LayerDispatchResult, { ok: false }>["reason"],
): LayerDispatchResult => ({ ok: false, reason });

/** Whether a layer is on the map and its paint face is not carrying the
 *  HIDDEN class. A layer's paint lands in its own container when it has one,
 *  else in the auto pane `leaflet-<id>`; the HIDDEN class on that face is what
 *  visibility toggles. The visibility query and the orchestration capability
 *  read must agree on the exact face and the judgement, so the read lives here
 *  once (a null/undefined layer or a stub map without `hasLayer` answers false
 *  — nothing paints). */
const containerFacePaints = (
  map: L.Map,
  id: string,
  layer: L.Layer | null | undefined,
): boolean => {
  if (!layer || typeof map.hasLayer !== "function") return false;
  if (!map.hasLayer(layer)) return false;
  const element =
    (layer as { getContainer?: () => HTMLElement | null }).getContainer?.() ?? null;
  const face = element ?? map.getPane(`leaflet-${id}`) ?? null;
  return !(face?.classList.contains(HIDDEN) ?? false);
};

interface VisibilityDeps {
  uiOf: () => LayerUI | null;
  registryOf: () => LayerRegistry;
  mapOf: () => L.Map;
  resolveLayer: (layerInfo: LayerRecord) => L.Layer | null;
  ensureFilterFeatures: (id: string) => LayerFilterFeatures | null;
  layerApiOf: () => LayerApi;
  warn: (message: string, ...args: unknown[]) => void;
}

/** Zero-state part: the controller's visibility methods over injected accessors. */
const createVisibilityPart = (deps: VisibilityDeps) => {
  const {
    uiOf,
    registryOf,
    mapOf,
    resolveLayer,
    ensureFilterFeatures,
    layerApiOf,
    warn,
  } = deps;

  const setVisibleCore = (id: string, isVisible: boolean): boolean => {
    // Resolve the id up front so an unknown layer is reported the same whether
    // or not a panel is attached — a caller must not be told a hide succeeded
    // for an id that never existed.
    if (!registryOf().has(id)) return false;
    const ui = uiOf();
    if (!ui) {
      // No panel means no row to sync and no hidden-set funnel to write. The
      // hidden set lives on LayerUI, so a success here would be a state change
      // the panel can never show — and `destroy()` clears the registry too, so
      // there is no later attach to replay it. Refuse instead of no-op-ing, or
      // the caller cannot tell a no-panel call from a real hide.
      warn("setVisible called before the panel is attached; no-op");
      return false;
    }
    return ui.applyVisibility(id, isVisible);
  };

  const intentVisible = (id: string): boolean => {
    if (!registryOf().has(id)) return true;
    const ui = uiOf();
    if (!ui) return true;
    return ui.intentVisible(id);
  };

  const visibilityQueryOf = (id: string): VisibilityQuery | null => {
    const registry = registryOf();
    if (!registry.has(id)) return null;
    const ui = uiOf();
    if (!ui) return null;
    const layerInfo = registry.get(id);
    if (!layerInfo) return null;
    const map = mapOf();
    const layer = resolveLayer(layerInfo);

    // declared: the effective declared default - the user's intent when one
    // exists, else the author's declaration.
    const isDeclared = intentVisible(id);

    // container: on the map AND not carrying the HIDDEN class. The face may be
    // the layer itself or (canvas-only) its auto pane; the shared read owns
    // the exact face and judgement (see containerFacePaints).
    const container = containerFacePaints(map, id, layer);

    // filter: "can any leaf show" - a layer with every leaf hidden by its
    // current filter is not visible. Reuses the shared cached features.
    let filterOk = true;
    const features = ensureFilterFeatures(id);
    if (features && features.features.length > 0) {
      const filter = layerApiOf().getFilterValue(id, FILTER_SOURCE.GENERIC);
      if (filter) {
        const hidden = filterLeafSet(features.features, filter, {
          revision: ui.c.filterCache.getRevision(id),
        });
        const anyVisible = features.features.some(f => !hidden.has(f.leaf));
        filterOk = anyVisible;
      }
    }

    // No ancestor factor: a folded ancestor hides its rows in the panel
    // projection (RowModel.isHiddenByAncestor), never on the map container,
    // so the map side cannot observe a fold (see core/layer/visibility.ts).

    // zoom: inside the layer's own minZoom/maxZoom (tile-layer gate; vector
    // layers pass by construction). Reuses the shared isPaintedAtZoom probe.
    const zoom = isPaintedAtZoom(map, layer ?? null);

    // opacity: the resolved opacity is > 0 (a fully transparent layer paints
    // nothing even though it is on the map). The precedence is the shared
    // resolvePaintOpacity rule the style projection and orchestration use:
    // focus, then the user's intent, then the author's foliplus declaration,
    // then the registry default. Skipping the declared hop here made this
    // factor disagree with getStyle() for a declared-but-unmirrored opacity.
    const opacity = resolvePaintOpacity({
      isFocused: ui.focusController.focusingLayerId === id,
      intent: getIntent(ui, id, INTENT.OPACITY),
      declared: () => readDeclaredOpacity(layer, id).declared,
      authorDefault: layerInfo.opacity,
    });
    const opacityOk = opacity > 0;

    return resolveVisibility({
      isDeclared,
      container,
      zoom,
      opacity: opacityOk,
      filter: filterOk,
    });
  };

  const visibilityOf = (id: string): VisibilityVerdict | null => {
    const query = visibilityQueryOf(id);
    return query ? { isVisible: query.isVisible, reason: query.reason } : null;
  };

  return { setVisibleCore, intentVisible, visibilityQueryOf, visibilityOf };
};

export { containerFacePaints, createVisibilityPart, reject };
