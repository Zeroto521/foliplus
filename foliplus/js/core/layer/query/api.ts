// core/layer/query/api — the single read facade over LayerAPI's pure read slots.
//
// A host or a sibling control reads a layer through this facade, never through
// a second registry/DOM entry. The facade only delegates: it does not resolve a
// view, derive a doc, write a filter or dispatch a command. `forwardDispatch`
// is the one write-side bridge and forwards verbatim to the controller's
// existing applyCommand funnel.
import type { Command, CommandOutcome } from "../command/dispatch.js";
import type { LayerAPI, LayerView } from "./type.js";

type LayerQueryFacade = Pick<
  LayerAPI,
  | "view"
  | "getLayer"
  | "intentVisible"
  | "extractPoints"
  | "forEachPoint"
  | "getLayersByType"
  | "getFeatureCount"
  | "getStyle"
  | "getLayerPanes"
>;

type LayerQuerySource = Partial<
  Pick<
    LayerAPI,
    | "view"
    | "getLayer"
    | "intentVisible"
    | "extractPoints"
    | "forEachPoint"
    | "getLayersByType"
    | "getFeatureCount"
    | "getStyle"
    | "getLayerPanes"
  >
>;

/** The same empty view the lightweight stub publishes — one shape, one source. */
const EMPTY_VIEW: LayerView = Object.freeze({
  rows: Object.freeze([]),
  version: 0,
});

/** Bind the read surface of either LayerAPI implementation. Absent slots keep
 *  the lightweight stub's documented fallbacks, so a facade read never invents
 *  a verdict, a layer or a count. */
const layerQueryOf = (source: LayerQuerySource): Required<LayerQueryFacade> => ({
  view: () => source.view?.() ?? EMPTY_VIEW,
  getLayer: id => source.getLayer?.(id) ?? null,
  intentVisible: id => source.intentVisible?.(id) ?? true,
  extractPoints: id => source.extractPoints?.(id) ?? [],
  forEachPoint: (id, fn) => source.forEachPoint?.(id, fn),
  getLayerPanes: layer => source.getLayerPanes?.(layer) ?? [],
  getLayersByType: type => source.getLayersByType?.(type) ?? [],
  getFeatureCount: id => source.getFeatureCount?.(id),
  getStyle: id => source.getStyle?.(id) ?? null,
});

/** The write-side bridge: a command is handed to the one controller funnel
 *  unchanged and its outcome is returned verbatim. No validation, no doc
 *  construction, no second apply path. */
type CommandFunnel = { applyCommand: (cmd: Command) => CommandOutcome };

const forwardDispatch = (cmd: Command, funnel: CommandFunnel): CommandOutcome =>
  funnel.applyCommand(cmd);

export { forwardDispatch, layerQueryOf };
