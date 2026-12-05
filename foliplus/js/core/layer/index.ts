// core — shared layer-management primitives (pure logic, no CONFIG/DOM).
// LayerControl composes these via LayerController; other controls consume the
// LayerAPI facade (map.foliplus.LayerAPI) rather than importing core directly.
export {
  LABEL_PANE_PREFIX,
  CANVAS_PANE_PREFIX,
  CAP_TIER,
  LAYER_API_CAPABILITIES,
  COLOR_PANE_PREFIX,
  DIM,
  FALLBACK_PANE_PREFIX,
  GEOM_TYPE,
  HIDDEN,
  LAYER_KIND,
  NO_FEATURE_TREE_KINDS,
  PANE_OWNER,
  PANE_ROLE,
  BORDER_WEIGHT,
  CACHE,
  RECURSION,
  ROLE,
  SIZE,
  STYLE_PROVENANCE,
  UI_INTENT,
  Z_INDEX,
} from "./const.js";
export { readFeatureFillColors } from "./authorFill.js";
export type { JsonValue } from "./extension.js";
export {
  EXTENSION_MAX_BYTES,
  clearExtension,
  isExtensionId,
  isExtensionMap,
  normalizeExtensionValue,
  sanitizeExtensionMap,
  setExtension,
} from "./extension.js";
export {
  assertInsideOwnedPanes,
  carrierTargetOf,
  contentPanesOf,
  isMigratableLeaf,
  labelPaneNameOf,
  visibleDomOf,
} from "./runtime/carrier.js";
export type { CarrierDecl } from "./runtime/carrier.js";
export {
  applyLeafClass,
  applyLeafClassDiff,
  createLeafElementCache,
} from "./runtime/leafClassDiff.js";

export { HIDDEN_BIT, createLeafHiddenIndex } from "./runtime/leafHiddenState.js";
export type { HiddenBit } from "./runtime/leafHiddenState.js";
export type { LayerRole } from "./role.js";
export {
  LABEL_Z_OFFSET,
  FOCUS_Z,
  focusLayerZ,
  NATIVE_PANE_Z_OFFSET,
  topSlotZ,
  zFor,
} from "./z.js";
export { LayerFactory } from "./runtime/layerFactory.js";
export { LayerInfoRegistry } from "./runtime/layerInfoRegistry.js";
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
  folderDisplayName,
  folderNameLength,
  folderNameTooLong,
} from "./model/folderName.js";
export type { FolderView } from "./resolve/folderView.js";
// The class, not `type.ts`'s interface of the same name: it is what the manager
// constructs, and its type already carries the surface contract (the interface
// is the `implements` target those members are checked against). Exporting both
// from this barrel would need one of them renamed for no gain.
export { LayerSurface } from "./runtime/layerSurface.js";
export { PaneLedger } from "./runtime/paneLedger.js";
export { PaneManager } from "./runtime/pane.js";
export { SurfaceIndex } from "./runtime/surfaceIndex.js";
export { findLayer, isLayerInPanes, paintsAtZoom } from "./runtime/capabilityQuery.js";
export { getGeometryType, countFeatureGeometry } from "./geometry.js";
export { setInteractive } from "./hitTarget.js";
export {
  isGroupLayer,
  isGroupRow,
  countChildLayersOf,
  countVisibleChildLayers,
} from "./traverse.js";
export {
  drawAlpha,
  getLayerAlpha,
  setLayerAlpha,
  withCanvasLayerAlpha,
  withLayerAlpha,
} from "./canvasAlpha.js";
export {
  isGroupNode,
  someLeaf,
  walkLeaf,
  walkTree,
  findLeaf,
  findNode,
  countChildLayers,
} from "./runtime/walkLeaf.js";
// The plain childrenOf name comes from the order resolve engine (re-exported
// below from ./resolve/tree.js). The leaf-tree variant is aliased so tests reach
// it through the barrel without shadowing the document query.
export { childrenOf as childrenOfTree } from "./runtime/walkLeaf.js";
export { labelProjection, paintProjection, resolveVisibility } from "./visibility.js";
export { revisionStore } from "./runtime/revisionStore.js";
export { buildRoleAggregates } from "./resolve/aggregate.js";
export type { RoleAggregates } from "./resolve/aggregate.js";
export { glyphColorOf } from "./resolve/dimension/icon.js";
export { opacityOf } from "./resolve/dimension/opacity.js";
export { visibilityOf } from "./resolve/dimension/visibility.js";
export {
  labelOf,
  labelFromProvider,
  labelPatch,
  labelPatchFromProvider,
} from "./resolve/dimension/label.js";
export { borderPatch, borderPatchFromProvider } from "./resolve/dimension/border.js";
export type { BorderPatch } from "./resolve/dimension/border.js";
export type { LabelResolution } from "./resolve/dimension/label.js";
// The build registry folds every #core/layer deep import into this barrel, so
// ROLE_ORDER must be published here even though view.ts defines it as source.
export { ROLE_ORDER } from "./resolve/view.js";
export type {
  VisibilityFactors,
  VisibilityQuery,
  VisibilityReason,
} from "./visibility.js";
// `isArealStyleLeaf` is the fill walker's leaf predicate. The build's registry
// scan folds any `#core/layer/<file>.js` import into this barrel, so a name
// the barrel does not re-export fails the build loudly rather than shimming to
// `undefined` on `window.foliplus.core.layer`. `FILL_OPT_IN` rides along as
// the public spelling of the cross-realm / third-party fill declaration.
export {
  FILL_OPT_IN,
  hasFillLeaf,
  hasRadiusLeaf,
  hasSetStyleLeaf,
  isArealStyleLeaf,
  isMarkerLeaf,
  isPathLeaf,
  probeLayerCarrier,
} from "./runtime/capabilityProbe.js";
export { readLayerPaint, readLeafPaints } from "./paint.js";
export { observePaint, resolvePaintOpacity } from "./paintObservation.js";
export type { PaintObservation } from "./paintObservation.js";
export { ensureLayerAPI, requireLayerAPI } from "./api.js";
export { forwardDispatch, layerQueryOf } from "./query/api.js";
export { CLUSTER_CAPABILITIES } from "./runtime/capabilityProbe.js";
export { deriveLayerKind } from "./runtime/capabilityQuery.js";
export { LayerRuntimeStore } from "./runtime/presence.js";
export { defaultDoc, folderKeyOf, layerKeyOf } from "./model/default.js";
export {
  declaredRoleOf,
  markIntentPlacement,
  presentDeclared,
  reconcileOf,
} from "./command/present.js";
export type { LayerDeclaration } from "./model/default.js";
export { assignmentOf, PLACEMENT_SOURCE } from "./model/doc.js";
export { mergeOrderDocs } from "./model/merge.js";
export { derivePresenceIndex, presentOf } from "./runtime/presence.js";
export {
  childrenOfView,
  projectBlocks,
  projectRows,
  projectFolderViewOf,
  projectView,
  projectZ,
  resolveOrderView,
} from "./resolve/view.js";
export type { OrderView, ProjectedEntry, RoleOf } from "./resolve/view.js";
export {
  clearOrderDoc,
  loadOrderDoc,
  orderKeyOf,
  saveOrderDoc,
} from "./model/persist.js";
// The order command library is published from its one implementation module:
// the old pure `order/` barrel was folded into this barrel. An explicit list,
// not `export *`, keeps the public surface exactly the 14 commands operation.ts
// declares (a future internal export there must not leak by accident).
export {
  createBranch,
  deleteEmptyBranch,
  deleteBranch,
  dropNode,
  moveBefore,
  moveBranch,
  moveInto,
  moveToIndex,
  pruneEmptyFolders,
  renameBranch,
  resetOrder,
  restore,
  stepNode,
  suppress,
} from "./command/operation.js";
export { childrenOf, leafKeysOf, resolveView, subtreeLeaves } from "./resolve/tree.js";
export type { Present } from "./resolve/tree.js";
// The public surface is preserved: model/ owns these implementations now.
export { ORDER_KIND, NODE_KEY_PREFIX, ORDER_KIND_DESCRIPTOR } from "./model/kind.js";
export { childLayerKey, parseChildLayerKey } from "./model/childKey.js";
export type { ChildLayerKey } from "./model/childKey.js";
export {
  ALPHABET,
  rankAfter,
  rankBetween,
  rankFirst,
  rankStart,
} from "./model/order.js";
export {
  emptyOrderDoc,
  isOrderDoc,
  orderDepth,
  sanitizeOrderDoc,
  ORDER_MAX_DEPTH,
  folderDocKey,
  folderBareOf,
} from "./model/doc.js";
export type { OrderDoc, OrderNode } from "./model/doc.js";
export {
  FILTER_SOURCE,
  HEATMAP_NAMESPACE_PREFIX,
  filterNamespaceOf,
  readFilterIntent,
  resetFilterIntent,
  resolveFilterIntent,
  sanitizeFilterRecord,
  setFilterIntent,
} from "./model/filterIntent.js";
export type {
  FilterIntent,
  FilterNamespace,
  FilterRecord,
  FilterValue,
} from "./model/filterIntent.js";
export {
  buildLayerSnapshot,
  extractMarkerFields,
  snapshotFromPoints,
} from "./snapshot.js";
export {
  FILTER_KIND,
  FILTER_OP,
  buildFilterModel,
  compiledMatches,
  dropFilterForField,
  dropStaleFilter,
  featuresToDimensions,
  filterKey,
  filterStep,
  filtersEqual,
  matchesValues,
  normalizeEnumValues,
  normalizeFilter,
  parsePersistedFilter,
  pickFilterField,
  revalidateStoredFilter,
  selectIndices,
} from "./filter.js";
export {
  STYLE_MODE,
  ICON_KIND,
  INTENT,
  isValueConfig,
  isIconIntent,
} from "./intent.js";
export { DIMENSION_REGISTRY } from "./command/dimensionRegistry.js";
export type { IntentSpec, LiveRule } from "./command/dimensionRegistry.js";
export type { IconKind } from "./intent.js";
// The store imports its model helpers through this barrel so their re-exports
// stay live; the backward edge is the deliberate live-root seam.
// eslint-disable-next-line import-x/no-cycle
export { createFilterStore, ensureFilterStore } from "./filterStore.js";
export type { FilterSourceHost, FilterStore } from "./filterStore.js";
export type { AppliedProjection } from "./runtime/presence.js";
export type {
  FilterDimension,
  FilterEnumDimension,
  FilterRangeDimension,
  LayerFilter,
  LayerFilterModel,
} from "./filter.js";
export {
  buildFilterFeatures,
  filterLeafSet,
  invalidateFilterLeafSet,
  isFilterableValue,
} from "./filterFeature.js";
export type { LayerFilterFeatures } from "./filterFeature.js";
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
export type {
  AuthorZoomRange,
  LabelAwareLayer,
  LayerDimKey,
  LayerInfo,
  LayerKind,
} from "./model/layer.js";
export type {
  CapTier,
  LayerCapabilities,
  LayerCarrier,
  LayerCarrierProbe,
  DelegatedStylePatch,
  RegisterLayerOpts,
  StyleApply,
} from "./runtime/type.js";
export type { LayerMutation } from "./runtime/presence.js";
export type {
  CreateCanvasAPI,
  CreateCanvasOpts,
  CreateColorAPI,
  CreateColorOpts,
  CreateLayersAPI,
  CreateLayersOpts,
  PaneSpec,
} from "./runtime/type.js";
export type {
  LayerAPI,
  LayerApiCapabilities,
  LayerView,
  LayerViewLayer,
  LayerViewRow,
  LayerVisibilityCommand,
  LayerSnapshot,
  LayerStyleSnapshot,
  SnapshotPoint,
  StyleProvenance,
  VisibilityVerdict,
} from "./query/type.js";
export { createHiddenFilterQuery } from "./query/hidden.js";

export { applyOrder } from "./command/apply.js";
export type { ApplyPorts } from "./command/apply.js";
export { COMMAND_TYPES, dispatchCommand } from "./command/dispatch.js";
export type { Command } from "./command/dispatch.js";
export { extensionRejectionOf } from "./command/extension.js";
export {
  clearLayerDocDomain,
  flushLayerDoc,
  layerDocKeyOf,
  queueLayerDoc,
  readLayerDoc,
  saveLayerDoc,
} from "./model/layerDoc.js";
