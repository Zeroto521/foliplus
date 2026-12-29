// control/MeasureControl/manager/type — narrow structural view the filter/label/edit method tables receive.
// The tables take this host as their first argument instead of a bound `this`, so the manager
// can assemble them explicitly and no collaborator imports the manager class (no import cycle).
import type { MeasureMode } from "../mode/index.js";
import type { MeasureStore } from "../store.js";
import type { CollidableLabel } from "../type.js";
import type { EditHandle } from "./handleEdit.js";
import type { EventBus } from "#core/event/index.js";
import type { LayerApi, LayerFilter } from "#core/layer/index.js";
import type { ModeManager } from "#core/lifecycle/index.js";
import type { ConfigMeasure } from "#foliplus/config-schema.js";
import type { createFrameBatch } from "#platform/frameBatch.js";
import type { Logger } from "#platform/type.js";

/** Structural slice of MeasureManager shared by the three method tables. */
interface MeasureHost {
  map: L.Map;
  T: (key: string) => string;
  log: Logger;
  config: ConfigMeasure;
  layerId: string;
  store: MeasureStore;
  layerApi: LayerApi;
  measureFilter: LayerFilter | undefined;
  itemLeaves: Map<string, L.Layer[]>;
  itemVisible: Map<string, boolean>;
  collidableLabels: CollidableLabel[];
  coordReadoutEl: HTMLElement | null;
  coordReadoutEvents: [string, L.LeafletEventHandlerFn][];
  scheduleLabelPlan: () => void;
  onLabelMapMove: (() => void) | null;
  isLabelShown: boolean;
  isLabelCollisionAvoided: boolean;
  events: EventBus;
  editHandles: Map<string, EditHandle>;
  ctrl: HTMLElement | null;
  modeInstance: MeasureMode | null;
  isEditMode: boolean;
  toolBtns: HTMLElement[];
  modes: ModeManager;
  measureEscapeCleanup?: () => void;
  offLayerRetired: () => void;
  offLayerDeleted: () => void;
  currentMode: string | null;
  layers: LayersHandle;
  // cross-part methods — called through the host so prototype spies still intercept
  itemMatchesFilter(measurement: MeasureData): boolean;
  warnDeclaredFilter(reason: string): void;
  setItemVisible(id: string, visible: boolean): void;
  queueFilter(filter: LayerFilter | undefined): void;
  flushFilterFrame(): void;
  disposeFilterFrame(): void;
  requestLabelPlan(): void;
  filterFrame: ReturnType<typeof createFrameBatch<string, LayerFilter | undefined>>;
  refreshItemVisibility(id: string): void;
  pruneItemLeaves(): void;
  requestLabelPlan(): void;
  normalizeMeasureFilter(filter: LayerFilter | undefined): LayerFilter | undefined;
  bindLabelMapEvents(): void;
  unbindLabelMapEvents(): void;
  handleFor(id: string): EditHandle;
  showCoordReadout(): void;
  hideCoordReadout(): void;
  applyEditMode(on: boolean): void;
  clearActiveMode(): void;
  disposeAllHandles(): void;
  clearAll(): void;
  cleanMapEvents(): void;
}

export type { MeasureHost };
