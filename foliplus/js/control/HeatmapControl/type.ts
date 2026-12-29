// control/HeatmapControl/type — shared HeatmapControl data shapes consumed by manager and render
// HeatmapControl type definitions — shared data shapes consumed by manager,
// data aggregation, canvas rendering, and persistence modules.
import type { LayerFeatureData } from "#core/layer/index.js";
import type { ClassifyMethod } from "#core/value/index.js";
import type { NumberStyle } from "#foliplus/config-schema.js";

/** One source point as plain data (the core feature walk's shape). */
type HeatmapPoint = LayerFeatureData;

/** A hexagon feature drawn on the heatmap canvas. */
interface HexFeature {
  type?: string;
  geometry: { type: string; coordinates: number[][][] };
  properties: {
    centroid: [number, number] | null;
    fillColor?: string;
    value?: number;
    classIdx?: number;
    [key: string]: unknown;
  };
}

/** Aggregated hex cell. */
interface HexCell {
  sum: number;
  count: number;
  min: number;
  max: number;
}

/** Aggregated data returned by aggregateData. */
interface AggregatedData {
  hexCells: Record<string, HexCell>;
  getAggValue: (cell: HexCell) => number;
  valueToClassIdx: (value: number) => number;
  classColors: string[];
}

/** A selected point with its aggregated value. */
interface SelectedPoint {
  lat: number;
  lng: number;
  value: number;
}

/** The Python CONFIG style defaults snapshotted at init, so Reset restores
 *  exactly what construction started from (never localStorage). */
interface StyleDefaults {
  isLabelShown: boolean;
  labelColor: string;
  labelSize: number;
  labelFormat: NumberStyle;
  borderWeight: number;
  borderColor: string;
}

/** Persisted heatmap configuration (survives page reload). */
interface SavedConfig {
  /** Shape version stamp (positive integer). Only the current envelope
   * version is read; a pre-envelope or older/unknown-version record is
   * discarded, so the fields below never carry upgraded old data. */
  version?: number;
  layerId?: string | null;
  agg?: string;
  method?: ClassifyMethod;
  scheme?: string;
  numClasses?: number;
  borderWeight?: number;
  borderColor?: string;
  isLabelShown?: boolean;
  labelColor?: string;
  labelSize?: number;
  labelFormat?: NumberStyle;
  field?: string;
}

export type {
  AggregatedData,
  HexCell,
  HexFeature,
  HeatmapPoint,
  SavedConfig,
  SelectedPoint,
  StyleDefaults,
};
