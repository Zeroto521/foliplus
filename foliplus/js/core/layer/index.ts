// core — shared layer-management primitives (pure logic, no CONFIG/DOM).
// LayerControl composes these via LayerController; other controls consume the
// LayerApi facade (map.foliplus.layerApi) rather than importing core directly.
export {
  LABEL_PANE_PREFIX,
  CANVAS_PANE_PREFIX,
  CAP_TIER,
  CONTENT_KIND,
  COLOR_PANE_PREFIX,
  DIM,
  FALLBACK_PANE_PREFIX,
  GEOM_TYPE,
  HIDDEN,
  LAYER_KIND,
  PANE_OWNER,
  PANE_ROLE,
  PAINT_KIND,
  BORDER_WEIGHT,
  CACHE,
  RECURSION,
  ROLE,
  SIZE,
  STYLE_PROVENANCE,
  UI_INTENT,
  Z_INDEX,
} from "./const.js";
export type { PaintFace, PaintKind, PaneOwner } from "./const.js";
export { readFeatureFillColors } from "./paint/authorFill.js";
export {
  assertInsideOwnedPanes,
  carrierTargetOf,
  contentPanesOf,
  isMigratableLeaf,
  labelPaneNameOf,
  visibleDomOf,
} from "./runtime/carrier.js";
export { safeRead } from "./runtime/safeRead.js";
export {
  applyLeafClass,
  applyLeafClassDiff,
  createLeafElementCache,
  subjectLeaf,
} from "./runtime/leafClassDiff.js";

export { HIDDEN_BIT, createLeafHiddenIndex } from "./runtime/leafHiddenState.js";
export type { HiddenBit } from "./runtime/leafHiddenState.js";
export type { LayerRole } from "./role.js";
export {
  FOCUS_Z,
  focusLayerZ,
  NATIVE_PANE_Z_OFFSET,
  topSlotZ,
  zFor,
} from "./runtime/z.js";
export { LayerFactory } from "./runtime/layerFactory.js";
export { LayerRegistry } from "./runtime/layerRegistry.js";
export {
  folderEntries,
  folderKeysOfRole,
  folderOf,
  nextFolderDefaultName,
  rootLayerEntry,
} from "./resolve/folderView.js";
export {
  FOLDER_NAME_MAX,
  normalizeFolderName,
  folderNameLength,
  isFolderNameTooLong,
} from "./model/folderName.js";
export type { FolderView } from "./resolve/folderView.js";
// The class, not `type.ts`'s interface of the same name: it is what the manager
// constructs, and its type already carries the surface contract (the interface
// is the `implements` target those members are checked against). Exporting both
// from this barrel would need one of them renamed for no gain.
export { LayerSurface } from "./runtime/layerSurface.js";
export { PaneLedger } from "./runtime/paneLedger.js";
export { PaneManager, layerPaneNamesOf } from "./runtime/pane.js";
export { SurfaceIndex } from "./runtime/surfaceIndex.js";
export {
  findLayer,
  makeLayerInPanes,
  isPaintedAtZoom,
} from "./runtime/capabilityQuery.js";
export {
  countFeatureGeometry,
  getGeometryType,
  isLineGeometryLeaf,
  isPathGeometryLeaf,
  isPointFeatureLeaf,
  isPointGeometryLeaf,
  pointFeatureOf,
} from "./geometry.js";
export { setInteractive } from "./hitTarget.js";
export {
  isGroupLayer,
  isGroupRow,
  countChildLayersOf,
  countVisibleChildLayers,
} from "./runtime/traverse.js";
export {
  drawAlpha,
  getLayerAlpha,
  setLayerAlpha,
  withCanvasLayerAlpha,
} from "./paint/canvasAlpha.js";
export {
  isGroupNode,
  someLeaf,
  walkLeaf,
  walkTree,
  findLeaf,
  countChildLayers,
} from "./runtime/walkLeaf.js";
// The childrenOf name in the barrel is the order resolve engine (exported
// below from ./resolve/tree.js). The leaf-tree variant in runtime/walkLeaf.js is
// deliberately NOT re-exported: same-cluster consumers import it from the owner
// module directly, so the two childrenOf meanings never shadow each other.
export { labelProjection, paintProjection, resolveVisibility } from "./visibility.js";
export { revisionStore } from "./runtime/revisionStore.js";
export { contentChangeOf } from "./runtime/contentChange.js";
export { buildRoleAggregates, emptyAggregates } from "./resolve/aggregate.js";
export type { RoleAggregates } from "./resolve/aggregate.js";
export { glyphColorOf } from "./resolve/dimension/icon.js";
export { opacityOf } from "./resolve/dimension/opacity.js";
export { sizeOf } from "./resolve/dimension/size.js";
export { zoomRangeOf } from "./resolve/dimension/zoomRange.js";
export { iconColorOf } from "./resolve/dimension/iconColor.js";
export { markerColorOf } from "./resolve/dimension/markerColor.js";
export { fillOf } from "./resolve/dimension/fill.js";
export { commitStyle } from "./runtime/styleCommit.js";
export { visibilityOf } from "./resolve/dimension/visibility.js";
export {
  labelOf,
  labelPatch,
  labelPatchFromProvider,
} from "./resolve/dimension/label.js";
export {
  borderOf,
  borderPatch,
  borderPatchFromProvider,
} from "./resolve/dimension/border.js";
export type { BorderPatch } from "./resolve/dimension/border.js";
export type { LabelResolution } from "./resolve/dimension/label.js";
// The build registry folds every #core/layer deep import into this barrel, so
// ROLE_ORDER must be published here even though view.ts defines it as source.
export { ROLE_ORDER } from "./resolve/view.js";
export type { VisibilityFactors, VisibilityQuery } from "./visibility.js";
// `isArealStyleLeaf` is the fill walker's leaf predicate. The build's registry
// scan folds any `#core/layer/<file>.js` import into this barrel, so a name
// the barrel does not re-export fails the build loudly rather than shimming to
// `undefined` on `window.foliplus.core.layer`.
export {
  isArealStyleLeaf,
  isLineStyleLeaf,
  isMarkerLeaf,
  probeLayerCarrier,
} from "./runtime/capabilityProbe.js";
export { resolvePaintOpacity } from "./paint/observation.js";
export { readLayerPaint } from "./paint/read.js";
export {
  ensureLayerApi,
  hasLayerControl,
  layerControlOf,
  layerFilterFaceOf,
  registerLayerControl,
  requireLayerApi,
  unregisterLayerControl,
} from "./api.js";
export { forwardDispatch, layerQueryOf } from "./query/api.js";
export { CLUSTER_CAPABILITIES } from "./runtime/capabilityProbe.js";
export { deriveLayerKind } from "./runtime/capabilityQuery.js";
export { defaultDoc, folderKeyOf, layerKeyOf } from "./model/default.js";
export {
  PRESENT_BASE,
  markIntentPlacement,
  presentDeclared,
} from "./command/present.js";
export type { LayerDeclaration } from "./model/type.js";
export { assignmentOf, PLACEMENT_SOURCE } from "./model/doc.js";
export { mergeOrderDocs } from "./model/merge.js";
export { derivePresenceIndex } from "./runtime/presence.js";
export { resolveOrderView, refreshAggregates } from "./resolve/view.js";
export { loadOrderDoc, saveOrderDoc } from "./model/layerDoc/index.js";
// The order command library is published from its one implementation module:
// the old pure `order/` barrel was folded into this barrel. An explicit list,
// not `export *`, keeps the public surface exactly the 14 commands operation.ts
// declares (a future internal export there must not leak by accident).
export {
  createBranch,
  deleteBranch,
  deleteNode,
  moveBranch,
  moveInto,
  moveToIndex,
  pruneEmptyFolders,
  renameBranch,
  restore,
  stepNode,
  suppress,
} from "./command/operation.js";
export { childrenOf, resolveView } from "./resolve/tree.js";
export type { Present } from "./resolve/tree.js";
// The public surface is preserved: model/ owns these implementations now.
export {
  ORDER_KIND,
  NODE_KEY_PREFIX,
  ORDER_KIND_DESCRIPTOR,
  layerIdOf,
  parseGroupKey,
  isBranchKind,
  isLeafKind,
  isLeafNode,
  isFolderKind,
  branchDocKeyOf,
} from "./model/kind.js";
export { rankAfter, rankBetween, rankFirst, rankStart } from "./model/order.js";
export {
  isOrderDoc,
  orderDepth,
  sanitizeOrderDoc,
  ORDER_MAX_DEPTH,
  folderDocKey,
  folderBareOf,
  folderKeyByName,
  folderKeyOfRef,
  freeFolderDocKey,
} from "./model/doc.js";
export type { OrderDoc, OrderNode } from "./model/type.js";
export {
  clearFilterCondition,
  clearFilterConditions,
  isFilterConditionOwned,
  writeFilterCondition,
} from "./command/filter.js";
export {
  BUILTIN_FILTER_HOST,
  FILTER_SOURCE,
  builtinFilterHostRegistration,
  filterNamespaceOf,
  projectFilterSlots,
  toFilterRecord,
  isBuiltinFilterSource,
  parseFilterState,
  readFilterIntent,
  resetFilterIntent,
  resolveFilterIntent,
  setFilterIntent,
} from "./model/filterIntent.js";
export type {
  FilterNamespace,
  FilterRecord,
  FilterValue,
  LayerFilterState,
  ResolvedFilterIntent,
} from "./model/type.js";
export { snapshotFromFeatures } from "./snapshot.js";
export { FILTER_GROUP, FILTER_KIND, FILTER_OP } from "./model/filterAst.js";
export {
  booleanEnumLabel,
  compiledMatches,
  deleteStaleFilter,
  filterKey,
  filterStep,
  filtersEqual,
  matchesValues,
  normalizeFilter,
  pickFilterField,
  selectIndices,
} from "./resolve/filterEval.js";
export { parsePersistedFilter } from "./model/filterParse.js";
export {
  commitFilterFrame,
  disposeFilterFrame,
  flushFilterFrame,
  queueFilterFrame,
} from "./runtime/filterFrame.js";
export {
  STYLE_MODE,
  ICON_KIND,
  INTENT,
  isValueConfig,
  isIconIntent,
} from "./intent.js";
export {
  DIMENSION_REGISTRY,
  PUBLIC_STYLE_PATCH,
  dimensionOfIntentKey,
} from "./command/dimensionRegistry.js";
export type { IntentSpec, LiveRule } from "./command/dimensionRegistry.js";
export type { IconKind } from "./intent.js";
// The filter store is internal implementation (runtime/filterRuntime.ts):
// neither FilterStore nor ensureFilterStore is exported from this public
// barrel. Plugins reach filters only through the LayerApi filter slot below.
export type { FilterSourceHost } from "./model/type.js";
export type {
  FilterDimension,
  FilterEnumDimension,
  FilterRangeDimension,
  LayerFilter,
  LayerFilterModel,
} from "./model/type.js";
export {
  buildFilterFeatures,
  featuresToDimensions,
  filterLeafSet,
  invalidateFilterLeafSet,
  isFilterableValue,
} from "./resolve/filterFeature.js";
export type { LayerFilterFeatures } from "./resolve/filterFeature.js";
export type { Projection } from "./runtime/type.js";
export type {
  StyleMode,
  LabelConfig,
  ValueConfig,
  IconIntent,
  IntentKey,
  IntentRow,
  LayerIntent,
  LayerOverride,
  LoadSource,
  PersistedLayerState,
} from "./intent.js";
export { LAYER_KIND_DESCRIPTOR, NO_FEATURE_TREE_KINDS } from "./model/layerKind.js";
export type {
  AuthorZoomRange,
  LayerDimKey,
  LayerRecord,
  LayerKind,
  LabelAwareLayer,
  PaneRole,
  DelegatedStylePatch,
  StyleApply,
  PaneSpec,
} from "./model/type.js";
export type {
  CapTier,
  LayerCapabilities,
  LayerCarrierProbe,
  RegisterLayerOptions,
} from "./runtime/type.js";
export { LAYER_MUTATION_KIND } from "./runtime/type.js";
export { FILL_SCALE_KIND } from "./model/type.js";
export type { LayerMutation } from "./runtime/type.js";
export type {
  CanvasHandle,
  CreateCanvasOptions,
  ColorHandle,
  CreateColorOptions,
  LayersHandle,
  CreateLayersOptions,
  SurfaceHandle,
} from "./runtime/type.js";
export type {
  LayerApi,
  LayerApiCapabilities,
  LayerCommand,
  LayerDispatchResult,
  LayerExportFacts,
  LayerFeatureData,
  LayerReason,
  LayerView,
  LayerDetail,
  LayerViewRow,
  LayerVisibilityCommand,
  FilterHostRegistration,
  LayerFilterCommandUnion,
  LayerFilterSlot,
  OrderView,
  ProjectedEntry,
  LayerStyleSnapshot,
  LayerStylePatch,
  LayerPaint,
  StylePatchDomain,
  StyleProvenance,
  VisibilityVerdict,
} from "./query/type.js";
export { createHiddenFilterQuery } from "./query/hidden.js";

export { PERSIST_MODE, applyOrder } from "./command/apply.js";
export type { ApplyPorts, PersistMode } from "./command/apply.js";
export { COMMAND_TYPES, dispatchCommand } from "./command/dispatch.js";
export type { Command, CommandOutcome } from "./command/dispatch.js";
export { ViewChangeChannel } from "./runtime/viewChange.js";
export { changeChannelOf } from "./runtime/change.js";
export {
  commitVisibility,
  resolveShown,
  writeVisibilityIntent,
} from "./command/visibility.js";
export type {
  VisibilityCarrier,
  VisibilityCommit,
  VisibilityIntentFact,
} from "./command/visibility.js";
export { composeVisibilityPolicy, inZoomRange } from "./command/visibilityPolicy.js";
export { announceLayerDeleted, announceLayerRetired } from "./runtime/presenceEvent.js";
export {
  FILTER_HOST_CONTRACT_VERSION,
  LAYER_API_CAPABILITIES,
  LAYER_COMMAND,
  LAYER_MOVE,
  LAYER_REASON,
} from "./query/public.js";
export type { LayerMove } from "./query/public.js";
export {
  LAYER_DOC_DOMAIN,
  SAVE_DEBOUNCE_MS,
  flushLayerDoc,
  layerDocDomainOf,
  layerDocDomainDispose,
  layerDocKeyOf,
} from "./model/layerDoc/index.js";
export {
  INTENT_FIELD,
  layerIntentDomainDispose,
  layerIntentDomainOf,
} from "./model/layerDoc/index.js";
export type {
  LayerIntentDoc,
  LayerIntentEntry,
  IntentField,
} from "./model/layerDoc/index.js";
export { createLayerDocFilterAdapter } from "./runtime/filterPersistence.js";
