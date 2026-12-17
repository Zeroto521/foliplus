// control/HeatmapControl/manager/host - the structural host the collaborator
// factories read instead of the whole manager.
//
// The manager's fields used to be declared on the class and reached as `m.x`
// from six mixin modules. They are being grouped by ownership so a collaborator
// takes only what it needs:
//
//   state      values at least two collaborators read or write
//   cache      memo hubs whose invalidation points cross scan/filter/render
//   bridge     long-lived handles owned elsewhere (ui, overlay, filter, persist)
//   listeners  teardown handles owned by the lifecycle collaborator
//
// The two holders landed so far (each field belongs to exactly one holder, so
// no collaborator keeps a private copy):
//
//   cache (8)   labelStyle, snapshot, snapshotLayerId, points, features, bins,
//               agg, effectiveField
//   state (7)   declaredFilter, declaredFilterInvalid, declaredLayer,
//               declaredField, declarationWarned, renderAll, hasScanned
//
// The bridge and listener groups are still `declare` fields on the class; each
// remaining group migrates one round at a time.
//
// The manager implements this structurally; factories import these types only,
// never the manager class, so there is no import cycle.
import { type AggregatedData, type HexFeature, type SelectedPoint } from "../type.js";
import { type LayerFilter, type snapshotFromPoints } from "#core/layer/index.js";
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
/** The snapshot owner's return shape: the internal type is not exported
 *  through the barrel, so the consumer derives it from the owner's factory. */
type LayerSnapshot = ReturnType<typeof snapshotFromPoints>;

interface HeatmapCache {
  labelStyle: CanvasLabelStyle | null;
  points: { key: string; pts: SelectedPoint[] } | null;
  features: HexFeature[] | null;
  bins: { key: string; bins: Map<string, number[]> } | null;
  agg: { key: string; data: AggregatedData } | null;
  effectiveField: string | null;
  snapshot: LayerSnapshot | null;
  snapshotLayerId: string | null;
}

export type { HeatmapCache, HeatmapSharedState };
