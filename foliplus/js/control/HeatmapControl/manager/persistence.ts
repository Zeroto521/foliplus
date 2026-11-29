// control/HeatmapControl/manager/persistence — loading, applying, and clearing saved heatmap
import * as CONST from "../const.js";
import { AGG } from "../const.js";
import { type SavedConfig } from "../type.js";
import { bareFieldName } from "#core/label/index.js";
import {
  METHOD as CLASSIFY_METHOD,
  CLASS_COUNT,
  type ClassifyMethod,
  isClassifyMethod,
} from "#core/value/index.js";
import { type NumberStyle } from "#foliplus/config-schema.js";
import * as Storage from "#platform/storage.js";
import { clampBorderWeight, clampLabelSize } from "#ui/index.js";

// configuration from localStorage. Pure functions over the manager's public
// state surface.

/** The closed aggregation vocabulary, read off AGG so a new aggregate
 *  cannot drift out of the parser. */
const AGGS: readonly string[] = Object.values(AGG).filter(
  (value): value is string => typeof value === "string",
);

/** Every NumberStyle value. Typed as a total Record so adding a member to
 *  the union fails typecheck here instead of silently being dropped on
 *  reload. */
const LABEL_FORMATS: Record<NumberStyle, true> = {
  auto: true,
  int: true,
  comma: true,
  percent: true,
};

/** Adopt a method name only when it is one of the four the classifier
 *  implements; anything else falls back to the documented default. The Python
 *  declaration is typed, so this only fires for a hand-edited config - and
 *  keeping it here makes the manager's `method` a closed value, which is what
 *  lets `computeBreaks` reject an unknown name instead of silently running
 *  the equal split. */
const resolveClassifyMethod = (value: unknown): ClassifyMethod =>
  isClassifyMethod(value) ? value : CLASSIFY_METHOD.JENKS;

/** Read one saved record through a runtime schema.
 *
 *  `Storage.loadRecord<SavedConfig>` is a static assertion, not a check: a
 *  record from an older build, a hand-edited one, or one written by a
 *  future version carries whatever it likes. Writing an unrecognised
 *  `method` into the manager used to reach the classifier (and be silently
 *  re-meant as equal), so each field is validated here and an invalid one
 *  keeps the in-memory default instead of polluting the manager.
 *
 *  `scheme` is only checked for shape. chroma supports any ColorBrewer name
 *  and the Python side accepts custom palettes, so the closed set is not
 *  ours to decide; `getColorScale` degrades an unparsable name to the
 *  fallback color, which is the one place that knowledge lives. */
const parseSavedConfig = (raw: unknown): SavedConfig | null => {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const data = raw as Record<string, unknown>;
  const out: SavedConfig = {};
  const str = (v: unknown): string | undefined =>
    typeof v === "string" && v.length > 0 ? v : undefined;
  const finite = (v: unknown): number | undefined =>
    typeof v === "number" && Number.isFinite(v) ? v : undefined;

  if (data.version !== undefined) {
    const version = finite(data.version);
    if (version !== undefined && Number.isInteger(version) && version > 0) {
      out.version = version;
    }
  }
  // `null` is a real value here - it means "the user cleared the
  // selection" - so it is preserved rather than treated as absent.
  if (data.layerId === null || typeof data.layerId === "string") {
    out.layerId = data.layerId;
  }
  const agg = str(data.agg);
  if (agg !== undefined && AGGS.includes(agg)) out.agg = agg;
  if (isClassifyMethod(data.method)) out.method = data.method;
  const scheme = str(data.scheme);
  if (scheme !== undefined) out.scheme = scheme;
  const numClasses = finite(data.numClasses);
  if (numClasses !== undefined && Number.isInteger(numClasses)) {
    out.numClasses = Math.min(CLASS_COUNT.MAX, Math.max(CLASS_COUNT.MIN, numClasses));
  }
  const borderWeight = finite(data.borderWeight);
  // The live setter clamps to BORDER_WEIGHT; a record must not enter the
  // manager through a wider gate than the panel itself offers.
  if (borderWeight !== undefined) {
    out.borderWeight = clampBorderWeight(borderWeight);
  }
  const borderColor = str(data.borderColor);
  if (borderColor !== undefined) out.borderColor = borderColor;
  if (typeof data.labelShow === "boolean") out.labelShow = data.labelShow;
  const labelColor = str(data.labelColor);
  if (labelColor !== undefined) out.labelColor = labelColor;
  const labelSize = finite(data.labelSize);
  if (labelSize !== undefined) out.labelSize = labelSize;
  const labelFormat = data.labelFormat;
  if (typeof labelFormat === "string" && Object.hasOwn(LABEL_FORMATS, labelFormat)) {
    out.labelFormat = labelFormat as NumberStyle;
  }
  const field = str(data.field);
  if (field !== undefined) out.field = field;
  return out;
};

/** The minimal manager state surface the persistence helpers write to. */
interface ManagerLike {
  selectedLayerId: string | null;
  agg: string;
  method: ClassifyMethod;
  scheme: string;
  numClasses: number;
  borderWeight: number;
  borderColor: string;
  labelShow: boolean;
  labelColor: string;
  labelSize: number;
  labelFormat: NumberStyle;
  field: string;
  /** Drop the memoised effective field; the loaded record just moved the
   *  user's pick under it. Optional so plain state objects stay valid. */
  invalidateEffectiveField?: () => void;
  hasScanned: boolean;
}

/** Every key the persisted record carries. The runtime single source of the
 *  field list: the round-trip guard iterates it, and a field added to (or
 *  dropped from) `toSavedConfig` without updating this list fails the
 *  counterexample guard instead of silently drifting.
 *
 *  This is the *field list*, not the value rules — a rule that must survive
 *  is a parser rule in `parseSavedConfig` (the read-side twin), which
 *  keeps its own per-field validation. */
const SAVED_FIELDS: readonly (keyof SavedConfig)[] = [
  "version",
  "layerId",
  "agg",
  "method",
  "scheme",
  "numClasses",
  "borderWeight",
  "borderColor",
  "labelShow",
  "labelColor",
  "labelSize",
  "labelFormat",
  "field",
] as const;

/** Build the persisted record from the live manager state. The single
 *  write-side home of the field list — `parseSavedConfig` is the read-side
 *  twin, and the round-trip guard pins the two together so a field added on
 *  one side and forgotten on the other is a test failure, not a silent drop.
 *
 *  `version` comes from the shape stamp (same value the inline write used);
 *  `field` is written bare — the manager holds the user's bare pick, and the
 *  reader re-namespaces it on apply via `bareFieldName`. */
const toSavedConfig = (mgr: ManagerLike): SavedConfig => ({
  version: CONST.RECORD_VERSION,
  layerId: mgr.selectedLayerId,
  agg: mgr.agg,
  method: mgr.method,
  scheme: mgr.scheme,
  numClasses: mgr.numClasses,
  borderWeight: mgr.borderWeight,
  borderColor: mgr.borderColor,
  labelShow: mgr.labelShow,
  labelColor: mgr.labelColor,
  labelSize: mgr.labelSize,
  labelFormat: mgr.labelFormat,
  field: mgr.field,
});

/** Load saved configuration from localStorage, through the runtime schema.
 *
 *  Records written before the versioned envelope were flat (`{version, ...}`,
 *  the version stamped on the payload itself); the migrator runs the same
 *  schema parse on that shape, so an older save still reads back. */
const loadSavedConfig = (): SavedConfig | null => {
  const loaded = Storage.loadVersionedObject<unknown>(CONST.STORAGE.KEY, {
    version: CONST.RECORD_VERSION,
    migrate: parseSavedConfig,
    name: CONFIG.name,
  });
  // The read schema is the authority for the envelope payload too: a record
  // can hold values a later write must not trust (an empty `field`, a
  // clamped-out number), and parsing here keeps the current and migrated
  // shapes on one read path.
  return loaded === null ? null : parseSavedConfig(loaded);
};

/** Remove persisted configuration from localStorage. */
/** Persist the current manager state behind the versioned envelope. */
const saveSavedConfig = (mgr: ManagerLike): boolean =>
  Storage.saveVersionedObject(CONST.STORAGE.KEY, {
    version: CONST.RECORD_VERSION,
    data: toSavedConfig(mgr),
    name: CONFIG.name,
  });

const clearSavedConfig = (): void => {
  Storage.removeRecord(CONST.STORAGE.KEY, CONFIG.name);
};

/** Apply a loaded config object to the manager's state.
 *
 *  The record is parsed here too, not only on load: this is public on the
 *  manager surface, so a caller can hand over whatever a record could hold.
 *  A non-object carries no user choice at all, so the one-shot guard stays
 *  untouched for it. */
const applySavedConfig = (mgr: ManagerLike, raw: SavedConfig): void => {
  const saved = parseSavedConfig(raw);
  if (saved === null) return;
  // A record existing at all means the user already spoke in a previous
  // session (picked a layer, or explicitly cleared the selection). Consume
  // the one-shot auto-select guard so reload does not undo that choice —
  // without this, hasScanned stays false and the single-layer auto-select
  // in buildLayerListItems re-fires after a manual clear survives reload.
  mgr.hasScanned = true;
  if (saved.agg) mgr.agg = saved.agg;
  if (saved.method) mgr.method = saved.method;
  if (saved.scheme) mgr.scheme = saved.scheme;
  // Already integer-checked and clamped by the parser.
  if (saved.numClasses !== undefined) mgr.numClasses = saved.numClasses;
  if (saved.borderWeight !== undefined) {
    mgr.borderWeight = saved.borderWeight;
  }
  if (saved.borderColor) mgr.borderColor = saved.borderColor;
  if (saved.labelShow !== undefined) mgr.labelShow = saved.labelShow;
  if (saved.labelColor) mgr.labelColor = saved.labelColor;
  if (saved.labelSize !== undefined) {
    mgr.labelSize = clampLabelSize(saved.labelSize);
  }
  if (saved.labelFormat) mgr.labelFormat = saved.labelFormat;
  if (saved.field) mgr.field = bareFieldName(saved.field);
  // The record just replaced the user's pick; the cached resolution predates
  // it and must not answer the first render.
  mgr.invalidateEffectiveField?.();
  mgr.selectedLayerId = saved.layerId ?? null;
};

export {
  applySavedConfig,
  clearSavedConfig,
  loadSavedConfig,
  parseSavedConfig,
  resolveClassifyMethod,
  SAVED_FIELDS,
  saveSavedConfig,
  toSavedConfig,
};
