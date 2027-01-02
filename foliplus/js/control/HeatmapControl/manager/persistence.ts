// control/HeatmapControl/manager/persistence — the heatmap durable record (codec, handle) and its application to the manager
import * as CONST from "../const.js";
import { AGG } from "../const.js";
import type { SavedConfig } from "../type.js";
import {
  type DomainCodec,
  type DomainHandle,
  persistenceKernelOf,
} from "#core/persistence/index.js";
import {
  METHOD as CLASSIFY_METHOD,
  CLASS_COUNT,
  type ClassifyMethod,
  isClassifyMethod,
  isFiniteNumber,
} from "#core/value/index.js";
import type { NumberStyle } from "#foliplus/config-schema.js";
import { NUMBER_FORMAT } from "#platform/format.js";
import { clamp } from "#platform/math.js";
import { asObject } from "#platform/object.js";
import { isNonEmptyString, isString } from "#platform/string.js";
import type { MapLike } from "#platform/type.js";
import { clampBorderWeight, clampLabelSize } from "#ui/index.js";

// configuration from localStorage. Pure functions over the manager's public
// state surface.

/** The closed aggregation vocabulary, read off AGG so a new aggregate
 *  cannot drift out of the parser. */
const AGGS: readonly string[] = Object.values(AGG).filter((value): value is string =>
  isString(value),
);

/** Every NumberStyle value. Typed as a total Record so adding a member to
 *  the union fails typecheck here instead of silently being dropped on
 *  reload. */
const LABEL_FORMATS: Record<NumberStyle, true> = {
  [NUMBER_FORMAT.AUTO]: true,
  [NUMBER_FORMAT.INT]: true,
  [NUMBER_FORMAT.COMMA]: true,
  [NUMBER_FORMAT.PERCENT]: true,
};

/** Adopt a method name only when it is one of the four the classifier
 *  implements; anything else falls back to the documented default. The Python
 *  declaration is typed, so this only fires for a hand-edited config - and
 *  keeping it here makes the manager's `method` a closed value, which is what
 *  lets `computeBreaks` reject an unknown name instead of silently running
 *  the equal split. */
const resolveClassifyMethod = (value: unknown): ClassifyMethod =>
  isClassifyMethod(value) ? value : CLASSIFY_METHOD.JENKS;

/** Every key the persisted record carries. The runtime single source of the
 *  field list: `parseSavedConfig` uses it as the entry whitelist (a key it
 *  does not name never reaches the record), and `toSavedConfig` writes exactly
 *  these fields. A field added to one side and forgotten on the other is
 *  caught by the round-trip guard in `persistence.test.ts`, not by a silent
 *  drop on reload.
 *
 *  This is the *field list*, not the value rules - a rule that must survive
 *  is a parser rule below, which keeps its own per-field validation. */
const SAVED_FIELDS: readonly (keyof SavedConfig)[] = [
  "version",
  "layerId",
  "agg",
  "method",
  "scheme",
  "numClasses",
  "borderWeight",
  "borderColor",
  "isLabelShown",
  "labelColor",
  "labelSize",
  "labelFormat",
  "field",
] as const;

/** One persisted field name, read off the field list so a field the list does
 *  not carry cannot be typed as a saved field. */
type SavedField = (typeof SAVED_FIELDS)[number];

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
  const source = asObject(raw);
  if (source === null) return null;
  // The field list is the entry whitelist: a record from an older build, a
  // hand-edited one, or one written by a future version can carry keys this
  // build does not know, and none of them may reach the manager.
  const rawFields: Record<string, unknown> = {};
  for (const key of SAVED_FIELDS) {
    if (Object.hasOwn(source, key)) rawFields[key] = source[key];
  }
  const out: SavedConfig = {};
  const str = (v: unknown): string | undefined => (isNonEmptyString(v) ? v : undefined);
  const finite = (v: unknown): number | undefined =>
    isFiniteNumber(v) ? v : undefined;

  if (rawFields.version !== undefined) {
    const version = finite(rawFields.version);
    if (version !== undefined && Number.isInteger(version) && version > 0) {
      out.version = version;
    }
  }
  // `null` is a real value here - it means "the user cleared the
  // selection" - so it is preserved rather than treated as absent.
  if (rawFields.layerId === null || isString(rawFields.layerId)) {
    out.layerId = rawFields.layerId;
  }
  const agg = str(rawFields.agg);
  if (agg !== undefined && AGGS.includes(agg)) out.agg = agg;
  if (isClassifyMethod(rawFields.method)) out.method = rawFields.method;
  const scheme = str(rawFields.scheme);
  if (scheme !== undefined) out.scheme = scheme;
  const numClasses = finite(rawFields.numClasses);
  if (numClasses !== undefined && Number.isInteger(numClasses)) {
    out.numClasses = clamp(numClasses, CLASS_COUNT.MIN, CLASS_COUNT.MAX);
  }
  const borderWeight = finite(rawFields.borderWeight);
  // The live setter clamps to BORDER_WEIGHT; a record must not enter the
  // manager through a wider gate than the panel itself offers.
  if (borderWeight !== undefined) {
    out.borderWeight = clampBorderWeight(borderWeight);
  }
  const borderColor = str(rawFields.borderColor);
  if (borderColor !== undefined) out.borderColor = borderColor;
  if (typeof rawFields.isLabelShown === "boolean") {
    out.isLabelShown = rawFields.isLabelShown;
  }
  const labelColor = str(rawFields.labelColor);
  if (labelColor !== undefined) out.labelColor = labelColor;
  const labelSize = finite(rawFields.labelSize);
  if (labelSize !== undefined) out.labelSize = labelSize;
  const labelFormat = rawFields.labelFormat;
  if (isString(labelFormat) && Object.hasOwn(LABEL_FORMATS, labelFormat)) {
    out.labelFormat = labelFormat as NumberStyle;
  }
  const field = str(rawFields.field);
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
  isLabelShown: boolean;
  labelColor: string;
  labelSize: number;
  labelFormat: NumberStyle;
  field: string;
  /** Drop the memoised effective field; the loaded record just moved the
   *  user's pick under it. Optional so plain state objects stay valid. */
  invalidateEffectiveField?: () => void;
  state: { hasScanned: boolean };
}

/** Build the persisted record from the live manager state. The single
 *  write-side home of the field list — `parseSavedConfig` is the read-side
 *  twin, and the round-trip guard pins the two together so a field added on
 *  one side and forgotten on the other is a test failure, not a silent drop.
 *
 *  `version` comes from the shape stamp (same value the inline write used);
 *  `field` is written bare — the manager holds the user's bare pick, and the
 *  reader applies it verbatim (no legacy `properties.` re-namespacing). */
const toSavedConfig = (mgr: ManagerLike): SavedConfig =>
  ({
    version: CONST.RECORD_VERSION,
    layerId: mgr.selectedLayerId,
    agg: mgr.agg,
    method: mgr.method,
    scheme: mgr.scheme,
    numClasses: mgr.numClasses,
    borderWeight: mgr.borderWeight,
    borderColor: mgr.borderColor,
    isLabelShown: mgr.isLabelShown,
    labelColor: mgr.labelColor,
    labelSize: mgr.labelSize,
    labelFormat: mgr.labelFormat,
    field: mgr.field,
  }) satisfies Record<SavedField, unknown>;

/** The record's one payload codec. A slice that is not an object carries no
 *  user choice at all: it parses to `undefined`, the kernel treats the domain
 *  as missing and drops it from the next envelope write (no migration, no
 *  dual read). A present object always parses to a record: an invalid field
 *  reads as "no opinion" and is discarded on the next write. */
const HEATMAP_CODEC: DomainCodec<SavedConfig> = {
  parse: raw => parseSavedConfig(raw) ?? undefined,
  serialize: value => value,
};

/** One logical writer for the map-scoped record: the mounted HeatmapControl
 *  manager joins this kernel owner (one control per map is the supported
 *  policy), so a whole-domain write stays legal and the last handle release
 *  unloads the codec. */
const HEATMAP_CONFIG_WRITER: object = {};

/** The one owner capability on the heatmap record. The component owns the
 *  codec and the key; the generic kernel owns the in-memory authority, the
 *  ordered queue and the single storage write. */
interface SavedConfigRecord {
  load(): SavedConfig | null;
  save(mgr: ManagerLike): boolean;
  clear(): void;
  flush(): void;
  dispose(): void;
}

/** The record's one domain name: the stored envelope field, so the physical
 *  shape is unchanged. */
const HEATMAP_DOMAIN = "data" as const;

/** The record's typed domain map: one slice. */
type HeatmapDomains = Record<typeof HEATMAP_DOMAIN, SavedConfig>;

/** Open (or join) the per-map heatmap record. The mounted manager owns the
 *  kernel record (one HeatmapControl per map is the supported policy); the
 *  kernel refcount releases it when the last handle disposes. Multi-map pages
 *  stay isolated through the scoped key. */
const openSavedConfigRecord = (owner: MapLike): SavedConfigRecord => {
  const record = persistenceKernelOf(owner).registerRecord<HeatmapDomains>({
    key: CONST.STORAGE.KEY,
    version: CONST.RECORD_VERSION,
    name: CONFIG.name,
  });
  const domain: DomainHandle<SavedConfig> = record.domain(
    HEATMAP_DOMAIN,
    HEATMAP_CODEC,
    HEATMAP_CONFIG_WRITER,
  );
  return {
    load: () => domain.read() ?? null,
    // Write-through, as before: the absolute projection supersedes every
    // still-pending update of this owner and writes immediately. The
    // projection is canonicalised through the read schema, so the authority
    // never holds a value a reload would reject (an empty field, a
    // clamped-out number).
    save: mgr => domain.submitSync(() => parseSavedConfig(toSavedConfig(mgr)) ?? {}),
    clear: () => {
      record.delete();
    },
    flush: () => {
      record.flush();
    },
    dispose: () => {
      domain.dispose();
      record.dispose();
    },
  };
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
  // without this, state.hasScanned stays false and the single-layer auto-select
  // in buildLayerListItems re-fires after a manual clear survives reload.
  mgr.state.hasScanned = true;
  if (saved.agg) mgr.agg = saved.agg;
  if (saved.method) mgr.method = saved.method;
  if (saved.scheme) mgr.scheme = saved.scheme;
  // Already integer-checked and clamped by the parser.
  if (saved.numClasses !== undefined) mgr.numClasses = saved.numClasses;
  if (saved.borderWeight !== undefined) {
    mgr.borderWeight = saved.borderWeight;
  }
  if (saved.borderColor) mgr.borderColor = saved.borderColor;
  if (saved.isLabelShown !== undefined) mgr.isLabelShown = saved.isLabelShown;
  if (saved.labelColor) mgr.labelColor = saved.labelColor;
  if (saved.labelSize !== undefined) {
    mgr.labelSize = clampLabelSize(saved.labelSize);
  }
  if (saved.labelFormat) mgr.labelFormat = saved.labelFormat;
  if (saved.field) mgr.field = saved.field;
  // The record just replaced the user's pick; the cached resolution predates
  // it and must not answer the first render.
  mgr.invalidateEffectiveField?.();
  mgr.selectedLayerId = saved.layerId ?? null;
};

export { applySavedConfig, openSavedConfigRecord, resolveClassifyMethod };
export type { SavedConfigRecord };
