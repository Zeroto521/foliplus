// control/LayerControl/domain/count — the one geometry-type and feature-count cache writer.
//
// Pure relocation from controller.ts (G6). The cache is instance-owned and all
// controller access is injected; dataChanged is the one count-content funnel
// (it publishes the terminal event), while invalidateType is a cache reset that
// only drops the cached count and the surface probe. The derived-state barrier
// (invalidateDerived) stays in the orchestrator, so the barrier guard keeps
// exactly one owning file (U2).
//
// Two separate facts share this cache: the count is the geometry census of
// every recognised non-label geometry-family leaf (countFeatureGeometry),
// while the type icon is the single geometry family only when every non-label
// leaf belongs to it — any mix or unrecognised leaf is unknown
// (getGeometryType: point / line / polygon / empty / unknown, no mixed value).
// Both read core/layer/geometry.
import { EVENTS, type EventBus, ORIGIN_KIND, publish } from "#core/event/index.js";
import {
  GEOM_TYPE,
  type LayerInfo,
  type LayerInfoRegistry,
  type LayerSurface,
  ROLE,
  countFeatureGeometry,
  layerKeyOf,
  revisionStore,
} from "#core/layer/index.js";
import { isGroupLike } from "#core/leafletAdapter.js";

interface CountsDeps {
  eventsOf: () => EventBus;
  registryOf: () => LayerInfoRegistry;
  surfaceOf: (id: string) => LayerSurface | undefined;
  layerOf: (info: LayerInfo) => L.Layer | null;
  error: (message: string, ...args: unknown[]) => void;
  isDestroyedOf: () => boolean;
  scheduleEnforce: () => void;
}

/** Instance-owned count cache plus the two mirror funnels of G6. Named object
 *  methods keep the derived-write guard's funnel attribution intact. */
const createCounts = (deps: CountsDeps) => {
  const {
    eventsOf,
    registryOf,
    surfaceOf,
    layerOf,
    error,
    isDestroyedOf,
    scheduleEnforce,
  } = deps;
  const countCache = new Map<
    string,
    { count: number | null | undefined; dataVersion: number }
  >();
  let changeOff: (() => void) | null = null;

  return {
    /** Diagnostic view of the instance-owned cache; no second writer. */
    countCache,

    /** Single source of count invalidation: content changes bump the layer's
     *  content version; style changes never do. The terminal event is consumed
     *  by the one narrow row repaint in ui/lifecycle.ts, which reads the View and
     *  writes no state. count is DERIVED from content: this handler must never
     *  call back into the content funnel (guarded by content-change-subscription). */
    dataChanged(id: string): void {
      publish(
        eventsOf(),
        EVENTS.LAYER_ITEM_CONTENT_CHANGE,
        { id },
        { kind: ORIGIN_KIND.PROGRAMMATIC },
      );
    },

    /** Geometry type is a snapshot of the surface probe (the geometry-family
     *  icon rule, never the count); this is its single writer. */
    getLayerType(id: string): string | null {
      const layerInfo = registryOf().get(id);
      if (!layerInfo) return null;
      if (layerInfo.role === ROLE.BASE) {
        layerInfo.type = ROLE.BASE;
        return ROLE.BASE;
      }
      if (layerInfo.iconSvg) {
        layerInfo.type = GEOM_TYPE.CUSTOM;
        return GEOM_TYPE.CUSTOM;
      }
      const surface = surfaceOf(id);
      if (!surface) return layerInfo.type;
      const gtype = surface.geometryType();
      layerInfo.type = gtype;
      return gtype;
    },

    /** Drop the surface's cached geometry type, the registry snapshot and the
     *  cached count. This is a cache reset, not a content fact: the caller's
     *  content funnel (`refreshCount`/`dataChanged`) owns the one terminal
     *  event and the one revision bump, so a factory invalidate + notify pair
     *  bumps once instead of twice. */
    invalidateType(id: string): void {
      const surface = surfaceOf(id);
      const layerInfo = registryOf().get(id);
      countCache.delete(id);
      surface?.invalidate();
      if (layerInfo) layerInfo.type = null;
      if (isDestroyedOf()) return;
      if (!surface && !layerInfo) return;
      scheduleEnforce();
    },

    getLayersByType(
      type: string,
    ): Array<{ id: string; name: string; layer: L.Layer | null }> {
      return registryOf()
        .layers.filter(l => this.getLayerType(l.id) === type)
        .map(l => ({ id: l.id, name: l.name, layer: layerOf(l) }));
    },

    /** One walk per (layer, content version). A real number is cached; a missing
     *  count is deliberately uncached so a premature read cannot become sticky. */
    getFeatureCount(id: string): number | null | undefined {
      const layerInfo = registryOf().get(id);
      if (!layerInfo) return null;
      if (layerInfo.role === ROLE.BASE) return undefined;
      const dataVersion = revisionStore.get(layerKeyOf(id), registryOf());
      const cached = countCache.get(id);
      if (cached?.dataVersion === dataVersion) return cached.count;
      const count = this.computeFeatureCount(id, layerInfo);
      if (typeof count === "number") countCache.set(id, { count, dataVersion });
      return count;
    },

    computeFeatureCount(id: string, layerInfo: LayerInfo): number | null | undefined {
      const provider = layerInfo.featureCountProvider;
      if (typeof provider === "function") {
        try {
          const v = provider();
          if (typeof v === "number") return v;
        } catch (err) {
          error(`featureCountProvider threw for "${id}":`, err);
        }
      }
      const layer = layerOf(layerInfo);
      if (!layer) return undefined;
      // The geometry census, independent of the type icon: every recognised
      // non-label geometry-family leaf counts, including point leaves without
      // `.feature`. Unrecognised/opaque leaves are not counted, but they still
      // make getGeometryType return UNKNOWN.
      if (isGroupLike(layer)) return countFeatureGeometry(layer);
      return undefined;
    },

    /** Remove one layer's count-cache state on unregister. */
    forgetCount(id: string): void {
      countCache.delete(id);
      revisionStore.delete(layerKeyOf(id), registryOf());
    },

    /** Emit-only provider notification; the one subscriber enters dataChanged. */
    refreshCount(id: string): void {
      if (registryOf().get(id)?.role === ROLE.BASE) return;
      this.dataChanged(id);
    },

    /** Wire the legacy count event into the single content funnel, at the same
     *  init point the controller used before the relocation. */
    listen(): void {
      if (changeOff) return;
      changeOff = eventsOf().on(
        EVENTS.LAYER_ITEM_CONTENT_CHANGE,
        ({ id }: { id: string }) => {
          // The terminal content event is the single revision write point: the
          // registry is the per-map identity, so a layer id shared by two maps
          // keeps one revision row per map, and both this control's facts and
          // another control's flow through here.
          revisionStore.bump(layerKeyOf(id), registryOf());
        },
        "internal",
      );
    },

    dispose(): void {
      changeOff?.();
      changeOff = null;
    },
  };
};

export { createCounts };
