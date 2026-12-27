// core/layer/runtime/filterFrame — the shared filter-frame host protocol.
//
// A filter-capable control coalesces panel writes into one frame, then commits
// each source through the LayerApi write funnel. HeatmapControl and
// MeasureControl each carried their own copy of that protocol bound to their
// own manager type; the protocol is the same, only the host differs. This
// module owns it once: queue, flush, dispose and the committed dispatch. The
// post-commit tail stays with each owner (Measure re-plans labels; Heatmap
// renders from the store's apply tail), because that tail is domain behavior,
// not frame plumbing.
import type { LayerFilter } from "../model/filterAst.js";
import { LAYER_COMMAND } from "../query/public.js";
import type { LayerApi, LayerDispatchResult } from "../query/type.js";
import type { FrameBatch } from "#platform/frameBatch.js";

/** The variant bits a control supplies: its coalescing frame, the write funnel
 *  and the layer its sources belong to. Structural, so a manager is a host
 *  without a wrapper object. */
interface FilterFrameHost {
  readonly filterFrame: Pick<
    FrameBatch<string, LayerFilter | undefined>,
    "add" | "flushNow" | "dispose"
  >;
  readonly layerApi: Pick<LayerApi, "dispatch">;
  readonly layerId: string;
}

/** Queue one panel-originated write; the frame keeps the last value per source. */
const queueFilterFrame = (
  host: FilterFrameHost,
  source: string,
  filter: LayerFilter | undefined,
): void => {
  host.filterFrame.add(source, filter);
};

/** Apply every pending source now, one store write each. */
const flushFilterFrame = (host: FilterFrameHost): void => {
  host.filterFrame.flushNow();
};

/** Drop pending writes when the control is going away. */
const disposeFilterFrame = (host: FilterFrameHost): void => {
  host.filterFrame.dispose();
};

/** The committed half of a panel write: one dispatch through the LayerApi
 *  funnel. `undefined` is the explicit reset, not a skipped write. The answer
 *  is returned unchanged so each owner keeps its own post-commit tail. */
const commitFilterFrame = (
  host: FilterFrameHost,
  sourceId: string,
  filter: LayerFilter | undefined,
): LayerDispatchResult =>
  filter === undefined
    ? host.layerApi.dispatch({
        kind: LAYER_COMMAND.FILTER_RESET,
        id: host.layerId,
        source: sourceId,
      })
    : host.layerApi.dispatch({
        kind: LAYER_COMMAND.FILTER,
        id: host.layerId,
        source: sourceId,
        value: filter,
      });

export { commitFilterFrame, disposeFilterFrame, flushFilterFrame, queueFilterFrame };
