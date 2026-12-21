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
  | "forEachFeature"
  | "getFeatureCount"
  | "getLayerPanes"
  | "getStyle"
  | "getPaint"
  | "getFilterValue"
  | "getFilterSlot"
  | "getFilterModel"
>;

/** A caller may supply any subset of the read facade; one member list is the
 *  source, so a new read slot needs no second edit here. */
type LayerQuerySource = Partial<LayerQueryFacade>;

/** The same empty view the lightweight stub publishes — one shape, one source. */
const EMPTY_VIEW: LayerView = Object.freeze({
  rows: Object.freeze([]),
  version: 0,
});

/** Bind the read surface of either LayerAPI implementation. A source slot the
 *  caller does not supply keeps the lightweight stub's documented fallback, so
 *  a facade read never invents a verdict, a layer or a count. */
const layerQueryOf = (source: LayerQuerySource): Required<LayerQueryFacade> => ({
  view: () => source.view?.() ?? EMPTY_VIEW,
  getLayer: id => source.getLayer?.(id) ?? null,
  forEachFeature: (id, fn) => source.forEachFeature?.(id, fn),
  getFeatureCount: id => source.getFeatureCount?.(id) ?? null,
  getLayerPanes: id => source.getLayerPanes?.(id) ?? [],
  getStyle: id => source.getStyle?.(id) ?? null,
  getPaint: id => source.getPaint?.(id) ?? null,
  getFilterValue: (layerId, sourceName) => source.getFilterValue?.(layerId, sourceName),
  getFilterSlot: (layerId, sourceName) =>
    source.getFilterSlot?.(layerId, sourceName) ?? null,
  getFilterModel: (layerId, sourceName) =>
    source.getFilterModel?.(layerId, sourceName) ?? null,
});

/** The write-side bridge: a command is handed to the one controller funnel
 *  unchanged and its outcome is returned verbatim. No validation, no doc
 *  construction, no second apply path. */
type CommandFunnel = { applyCommand: (cmd: Command) => CommandOutcome };

const forwardDispatch = (cmd: Command, funnel: CommandFunnel): CommandOutcome =>
  funnel.applyCommand(cmd);

export { forwardDispatch, layerQueryOf };
