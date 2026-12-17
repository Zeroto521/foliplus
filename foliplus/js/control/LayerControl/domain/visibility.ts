// control/LayerControl/domain/visibility — the visibility core: intent read, six-factor query and public verdict.
//
// Pure relocation of the controller's visibility block. The part owns no state: the panel, registry, map, resolved-layer walk, filter cache and store are explicit dependencies, so the public LayerAPI methods stay thin forwarders.
import { readDeclaredOpacity } from "../declared/index.js";
import type { LayerUI } from "../ui/index.js";
import { INTENT, getIntent } from "../ui/intent.js";
import {
  FILTER_SOURCE,
  type FilterStore,
  HIDDEN,
  type LayerDispatchResult,
  type LayerFilterFeatures,
  type LayerInfoRegistry,
  type VisibilityQuery,
  type VisibilityVerdict,
  filterLeafSet,
  paintsAtZoom,
  resolvePaintOpacity,
  resolveVisibility,
} from "#core/layer/index.js";
import type { LayerInfo } from "#core/layer/model/layer.js";

/** One closed dispatch answer: the controller owns the branch, this owns the shape. */
const reject = (
  reason: Extract<LayerDispatchResult, { ok: false }>["reason"],
): LayerDispatchResult => ({ ok: false, reason });

interface VisibilityDeps {
  uiOf: () => LayerUI | null;
  registryOf: () => LayerInfoRegistry;
  mapOf: () => L.Map;
  resolveLayer: (info: LayerInfo) => L.Layer | null;
  ensureFilterFeatures: (id: string) => LayerFilterFeatures | null;
  filterStoreOf: () => FilterStore;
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
    filterStoreOf,
    warn,
  } = deps;

  const setVisibleCore = (id: string, visible: boolean): boolean => {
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
    return ui.applyVisibility(id, visible);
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
    const declared = intentVisible(id);

    // container: on the map AND not carrying the HIDDEN class. The face may be
    // the layer itself or (canvas-only) its auto pane; read both.
    let container = false;
    if (layer && typeof map.hasLayer === "function") {
      const onMap = map.hasLayer(layer);
      let face: HTMLElement | null = null;
      const el =
        (layer as { getContainer?: () => HTMLElement | null }).getContainer?.() ?? null;
      if (el) {
        face = el;
      } else {
        const pane = map.getPane(`leaflet-${id}`);
        face = pane ?? null;
      }
      const hidden = face ? face.classList.contains(HIDDEN) : false;
      container = onMap && !hidden;
    }

    // filter: "can any leaf show" - a layer with every leaf hidden by its
    // current filter is not visible. Reuses the shared cached features.
    let filterOk = true;
    const features = ensureFilterFeatures(id);
    if (features && features.features.length > 0) {
      const filter = filterStoreOf().getFilter(id, FILTER_SOURCE.GENERIC);
      if (filter) {
        const hidden = filterLeafSet(features.features, filter, {
          revision: ui.c.filterCache.getRevision(id),
        });
        const anyVisible = features.features.some(f => !hidden.has(f.leaf));
        filterOk = anyVisible;
      }
    }

    // ancestor: every ancestor group expanded. Always true: the old readback
    // walked the Leaflet container chain for FOLDED, but FOLDED is painted only
    // on panel row elements (ui/listPanel/list.ts, ui/listPanel/rowFrame.ts
    // paintRow) and nothing writes it to a layer container -- this walk was the
    // only __parent reader in the tree, so it could never observe a fold. A
    // folded parent hides its rows in the panel projection
    // (RowModel.hiddenByAncestor), not on the map container. The factor stays
    // in the verdict vocabulary for the resolve contract but contributes
    // nothing.
    const ancestor = true;

    // zoom: inside the layer's own minZoom/maxZoom (tile-layer gate; vector
    // layers pass by construction). Reuses the shared paintsAtZoom probe.
    const zoom = paintsAtZoom(map, layer ?? null);

    // opacity: the resolved opacity is > 0 (a fully transparent layer paints
    // nothing even though it is on the map). The precedence is the shared
    // resolvePaintOpacity rule the style projection and orchestration use:
    // focus, then the user's intent, then the author's foliplus declaration,
    // then the registry default. Skipping the declared hop here made this
    // factor disagree with getStyle() for a declared-but-unmirrored opacity.
    const opacity = resolvePaintOpacity({
      focused: ui.focusController.focusingLayerId === id,
      intent: getIntent(ui, id, INTENT.OPACITY),
      declared: () => readDeclaredOpacity(layer, id).declared,
      authorDefault: layerInfo.opacity,
    });
    const opacityOk = opacity > 0;

    return resolveVisibility({
      declared,
      container,
      zoom,
      opacity: opacityOk,
      filter: filterOk,
      ancestor,
    });
  };

  const visibilityOf = (id: string): VisibilityVerdict | null => {
    const query = visibilityQueryOf(id);
    return query ? { visible: query.visible, reason: query.reason } : null;
  };

  return { setVisibleCore, intentVisible, visibilityQueryOf, visibilityOf };
};

export { createVisibilityPart, reject };
