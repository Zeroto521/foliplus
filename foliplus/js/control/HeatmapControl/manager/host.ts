// control/HeatmapControl/manager/host - the structural host the collaborator
// factories read instead of the whole manager.
//
// The manager's fields used to be declared on the class and reached as `m.x`
// from six mixin modules. B0 groups them by ownership so a collaborator takes
// only what it needs:
//
//   state      values at least two collaborators read or write
//   cache      memo hubs whose invalidation points cross scan/filter/render
//   bridge     long-lived handles owned elsewhere (ui, overlay, filter, persist)
//   listeners  teardown handles owned by the lifecycle collaborator
//
// Ownership of the 34 former `declare` fields (each field belongs to exactly
// one holder, so no collaborator keeps a private copy):
//
//   bridge (9)     ui, overlay, styleProvider, styleApply, filterStore,
//                  filterHostApi, filterHostDisposers, filterHost, persist
//   cache (7+1)    cachedPoints, cachedFeatures, cachedBins, cachedAgg,
//                  cachedLabelStyle, cachedSnapshot, cachedSnapshotLayerId,
//                  plus the existing effectiveFieldCache field
//   listeners (10) mapCleanup, onZoomEnd, onLayerChange, onSourceContentChange,
//                  removeLayerChangeListener, removeViewChangeListener,
//                  removeLayerDeletedListener, removeContentChangeListener,
//                  removeExportListener, viewVersion
//   state (7)      declaredLayer, declaredField, declarationWarned,
//                  declaredFilter, declaredFilterInvalid, renderAll, hasScanned
//   manager (1)    events stays on the class: bound once in the constructor
//
// The manager implements this structurally; factories import these types only,
// never the manager class, so there is no import cycle.
import { type AggregatedData, type HexFeature, type SelectedPoint } from "../type.js";
import { type LayerFilter, type LayerSnapshot } from "#core/layer/index.js";
import { type CanvasLabelStyle } from "#ui/index.js";

/** Values at least two collaborators read or write. The holder widens as each
 *  group migrates; this round owns the declared filter pair, the declared
 *  starting layer and field, the warned-name set, the export un-clip flag and the one-shot auto-select guard. */
interface HeatmapSharedState {
  declaredFilter: LayerFilter;
  declaredFilterInvalid: boolean;
  declaredLayer: string | null;
  declaredField: string | null;
  declarationWarned: Set<string>;
  renderAll: boolean;

  hasScanned: boolean;
}

/** Memo hubs whose invalidation points cross scan/filter/render. Every field is
 *  nullable and starts null; a collaborator takes only what it needs. */
interface HeatmapCache {
  cachedLabelStyle: CanvasLabelStyle | null;
  cachedPoints: { key: string; pts: SelectedPoint[] } | null;
  cachedFeatures: HexFeature[] | null;
  cachedBins: { key: string; bins: Map<string, number[]> } | null;
  cachedAgg: { key: string; data: AggregatedData } | null;
  effectiveFieldCache: string | null;
  cachedSnapshot: LayerSnapshot | null;
  cachedSnapshotLayerId: string | null;
}

export type { HeatmapCache, HeatmapSharedState };
