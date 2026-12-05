// HeatmapControl type definitions — shared data shapes consumed by manager,
// data aggregation, canvas rendering, and persistence modules.
import type { ClassifyMethod } from "#core/value/index.js";
import type { NumberStyle } from "#foliplus/config-schema.js";

/** A point marker carrying an optional numeric value (foliplus data contract). */
type HeatmapPointMarker = (L.Marker | L.CircleMarker) & {
  value?: number;
  options?: { value?: number };
};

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
  valueToClassIdx: (val: number) => number;
  classColors: string[];
}

/** A selected point with its aggregated value. */
interface SelectedPoint {
  lat: number;
  lng: number;
  value: number;
  marker: L.Marker;
}

/** The Python CONFIG style defaults snapshotted at init, so Reset restores
 *  exactly what construction started from (never localStorage). */
interface StyleDefaults {
  labelShow: boolean;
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
  labelShow?: boolean;
  labelColor?: string;
  labelSize?: number;
  labelFormat?: NumberStyle;
  field?: string;
}

export type {
  AggregatedData,
  HexCell,
  HexFeature,
  HeatmapPointMarker,
  SavedConfig,
  SelectedPoint,
  StyleDefaults,
};
