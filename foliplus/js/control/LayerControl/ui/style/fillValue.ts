// control/LayerControl/ui/style/fillValue — value-based fill: bins, colors and classification
// Value-based fill rendering and its editable "Color by Value" UI — the
// FILL declaration and the value mode's presentation share this file. The paint
// engine (the shared by-value mode) lives in valuePaint.ts.
import { INTENT, getIntent } from "../intent.js";
import type { LayerUi } from "../surface.js";
import { resolveIntent } from "./dimensionRegistry.js";
import { authorFill, methodLabel } from "./fillAuthor.js";
import {
  VISIBLE_FILL_OPACITY,
  buildFillOpacityInput,
  commitFillOpacity,
} from "./fillOpacity.js";
import { layerFields } from "./label.js";
import { createPickerHolder } from "./pickerHolder.js";
import { FACE, walkFillLeaves } from "./styleBag.js";
import { writeDimension } from "./styleDimensionWriter.js";
import { type ValueFaceDecl, paintByValue } from "./valuePaint.js";
import {
  DIM,
  FILL_SCALE_KIND,
  STYLE_MODE,
  type StyleMode,
  type ValueConfig,
} from "#core/layer/index.js";
import {
  ESC_PRIORITY,
  OVERLAY_IDS,
  ensureOverlayRegistry,
} from "#core/overlay/index.js";
import {
  CATEGORY_SCHEMES,
  CLASS_COUNT,
  CLASS_COUNT_VALUES,
  DEFAULT_SCHEMES,
  type DefaultScheme,
  INFERRED_FIELD_KIND,
  METHOD_ORDER,
  VALUE_KIND,
  categoricalPropertiesKeys,
  getColorScale,
  inferFieldKind,
  invalidateInferredKind,
  isCategoryKind,
  numericPropertiesKeys,
  resolveField,
} from "#core/value/index.js";
import { dom } from "#platform/dom.js";
import { dropdownSurface } from "#platform/fullscreen.js";
import { createLogger } from "#platform/log.js";
import { clamp } from "#platform/math.js";
import { isObjectLike } from "#platform/object.js";
import {
  bindLiveNumber,
  buildClassesRow,
  buildFieldRow,
  buildSchemeRow,
  createSchemePicker,
  dropdownOf,
  dropdownOverlay,
  formRow,
  inlineControls,
  writeSelectValue,
} from "#ui/index.js";
import * as CONST from "#control/LayerControl/const.js";
import {
  DECLARED_KEY,
  forgetDeclaredKey,
  readDeclaredFill,
} from "#control/LayerControl/declared/index.js";

/** The one resolver the fill face and the stroke face share.
 *  An explicit mode wins; an absent mode defers to whether a value config
 *  exists — the pre-mode record shape, where a config alone meant "paint
 *  by value". `StyleMode` is the vocabulary for both faces.
 *  Exported so the stroke face (strokeValue.ts) imports it and the migration
 *  contract can drive it directly. */
const resolveModeByValue = (
  mode: StyleMode | undefined,
  value: ValueConfig | undefined,
): StyleMode => mode ?? (value !== undefined ? STYLE_MODE.VALUE : STYLE_MODE.SOLID);

const resolveFillMode = (
  ui: LayerUi,
  layerId: string,
  value: ValueConfig | undefined,
): StyleMode => resolveModeByValue(getIntent(ui, layerId, INTENT.FILL_MODE), value);

/** The fill face's declaration — the specific surface the shared mode
 *  consumes. Every value here is a fill fact; the mode body carries none. */
const FILL_FACE_DECL: ValueFaceDecl = {
  dim: DIM.FILL,
  face: FACE.FILL,
  colorKey: "fillColor",
  flatScalar: {
    key: "fillOpacity",
    read: (ui, layerId) => getIntent(ui, layerId, INTENT.FILL_OPACITY),
  },
  walkLeaves: walkFillLeaves,
  isValueActive: (ui, layerId, value) =>
    resolveFillMode(ui, layerId, value) === STYLE_MODE.VALUE,
  readValueConfig: (ui, layerId) => getIntent(ui, layerId, INTENT.FILL_VALUE),
  logLabel: "value-based fill:",
};

/** Apply a value-based fill to one layer. This is the fill face's call
 *  through the shared mode: the mode collects, builds, writes and pins; the
 *  declaration above tells it what the fill face is. The two optional
 *  readers are the fill face's own (they default to the declaration's). */
const applyValueFill = (
  ui: LayerUi,
  layerId: string,
  value: ValueConfig,
  /** Resolve a stored config's field against the layer's current fields. The
   *  caller resolves the config it paints with, so the mode's highlight pin
   *  must resolve the live record the same way before comparing. Identity by
   *  default — a caller with no field list has nothing to resolve. */
  resolveStored: (stored: ValueConfig) => ValueConfig = stored => stored,
  /** The config the highlight pin replays on mouseout: the live fillValue
   *  intent, or the author's declared value fill when the user has not
   *  chosen one. */
  liveValue: () => ValueConfig | undefined = () =>
    FILL_FACE_DECL.readValueConfig(ui, layerId),
): void => {
  paintByValue(ui, layerId, value, FILL_FACE_DECL, resolveStored, liveValue);
};

export {
  DECLARED_FILL,
  applyValueFill,
  resolveModeByValue,
  buildValueDetail,
  bindValueDetail,
  convergeClassesRow,
  disposeFillRow,
  declaredFill,
  declaredFillColor,
  declaredFillMode,
  declaredFillOpacity,
  declaredValue,
  revalidateDeclaredFill,
  effectiveFillValue,
  hasDeclaredFill,
  hasValueField,
  resolvedValue,
  valueFields,
  valueForUi,
  valueSchemeForUi,
  valueSchemes,
  writeFillMode,
};

const log = createLogger(() => CONFIG.name);

/** The record a user write may persist: the class count is clamped to the
 *  range the persistence validator accepts, so a declared or seeded config can
 *  never produce a record the next load rejects. */
const persistedValue = (value: ValueConfig): ValueConfig =>
  isCategoryKind(value.kind)
    ? {
        kind: VALUE_KIND.CATEGORY,
        field: value.field,
        // method/classes are type-required (the union stays assignable to
        // the numeric ValueConfig) but unused at runtime on a category.
        method: value.method,
        classes: value.classes,
        scheme: value.scheme,
      }
    : {
        kind: VALUE_KIND.NUMERIC,
        field: value.field,
        method: value.method,
        classes: clamp(value.classes, CLASS_COUNT.MIN, CLASS_COUNT.MAX),
        scheme: value.scheme,
      };

/** The fill channel's per-UI scheme-picker slot (one entry per map; see
 *  pickerHolder). */
const fillPickerHolder = createPickerHolder();

/** Destroy the panel's scheme picker, if any. Idempotent; also called when a
 *  mode switch rebuilds the value detail so a stale picker cannot answer the
 *  next click. */
const disposeFillRow = (ui: LayerUi): void => {
  fillPickerHolder.dispose(ui);
};

/** Numeric field names offered by the value field picker. The label
 *  panel's field cache is the primary source (it is already computed and
 *  invalidated with the layer's features); a tree walk is the fallback for a
 *  layer whose cache has not been populated yet. Order is first-seen, so the
 *  default option is stable across opens. */
const numericFields = (ui: LayerUi, layerId: string): string[] => {
  const cached = layerFields(ui, layerId)
    .filter(field => field.isNumeric)
    .map(field => field.name);
  if (cached.length > 0) return cached;
  // Snapshot-then-resolve, the same late-binding defense the fill applies
  // use: the registry's reference is stable once populated, and findLayer
  // re-resolves a folium layer whose registry reference is still null.
  const layerInfo = ui.c.layerRegistry.get(layerId);
  const layer = (layerInfo?.layer ?? ui.c.findLayer(layerId)) as L.Layer | null;
  return layer ? numericPropertiesKeys(layer) : [];
};

/** Categorical field names offered by the category fill mode. Same cache
 *  source as the numeric mode — the label panel field cache first, a
 *  tree walk as the fallback — so a layer whose cache has not been
 *  populated yet still sees its categorical columns. */
const categoryFields = (ui: LayerUi, layerId: string): string[] => {
  const cached = layerFields(ui, layerId)
    .filter(field => !field.isNumeric)
    .map(field => field.name);
  if (cached.length > 0) return cached;
  const layerInfo = ui.c.layerRegistry.get(layerId);
  const layer = (layerInfo?.layer ?? ui.c.findLayer(layerId)) as L.Layer | null;
  return layer ? categoricalPropertiesKeys(layer) : [];
};
/** Whether the layer offers any field a by-value fill can drive: a numeric
 *  field (range/classify) or a discrete string/boolean field (category). This
 *  is the single entry condition both the fill row and the border row use, so
 *  a string-only layer (GADM NAME_3, say) gains the by-value entry without
 *  either panel inventing a second field list. */
const hasValueField = (ui: LayerUi, layerId: string): boolean =>
  numericFields(ui, layerId).length > 0 || categoryFields(ui, layerId).length > 0;

/** The union field list the value mode offers: numeric fields first (the
 *  classify/range machine), then categorical fields (the category machine).
 *  Both kinds share one picker; the seeded config's kind decides which
 *  machine drives. */
const valueFields = (ui: LayerUi, layerId: string): string[] => [
  ...numericFields(ui, layerId),
  ...categoryFields(ui, layerId),
];

/** Resolve a stored value config's field against the fields the layer offers
 *  right now. Display (`valueForUi`), the dimension's value and the paint path
 *  all go through this, so a stale stored name cannot make the panel show one
 *  column while the map paints by the author's face. The stored record keeps
 *  its name until the next write — the column may come back. The candidate
 *  list follows the value kind: a category value fill resolves against the
 *  categorical columns, a numeric value fill against the numeric ones — the kind
 *  is part of the record, so a same-named column in the other set must not
 *  be re-pointed at. */
const resolvedValue = (
  ui: LayerUi,
  layerId: string,
  value: ValueConfig | undefined,
): ValueConfig | undefined =>
  value === undefined
    ? undefined
    : {
        ...value,
        field: resolveField(
          value.field,
          isCategoryKind(value.kind)
            ? categoryFields(ui, layerId)
            : numericFields(ui, layerId),
        ),
      };

/** One-time inference-drop warnings, keyed by the declaration record and field,
 *  so a declaration re-read (apply / panel / Reset) does not repeat the line and
 *  a retired layer takes its dedupe state with it. The declaration record is
 *  cached per layer object (a WeakMap in declared/key.ts), so its lifetime is
 *  the layer's: the same lifetime the inference cache in core/value/field.ts
 *  uses, and neither state can outlive the layer. */
const inferredKindWarned = new WeakMap<object, Set<string>>();

/** Warn once that a declaration was dropped because its field cannot drive a
 *  single fill kind — the values mix number and category kinds ("mixes"), or
 *  no usable value exists to infer the kind from (all null / no feature). */
const warnDeclaredFillInference = (
  declaration: object,
  layerId: string,
  field: string,
  inferred: (typeof INFERRED_FIELD_KIND)[keyof typeof INFERRED_FIELD_KIND],
): void => {
  let fields = inferredKindWarned.get(declaration);
  if (!fields) {
    fields = new Set();
    inferredKindWarned.set(declaration, fields);
  }
  if (fields.has(field)) return;
  fields.add(field);
  log.warn(
    inferred === INFERRED_FIELD_KIND.MIXED
      ? `declared fill: field "${field}" on layer "${layerId}" mixes number and category values; dropping the declaration`
      : `declared fill: no usable value to infer the fill kind from field "${field}" on layer "${layerId}"; dropping the declaration`,
  );
};

/** One layer's raw fill declaration record, or undefined.
 *
 *  The reader caches per layer object; this helper only resolves the carrier
 *  (the registry reference first, the controller's live lookup as the
 *  late-binding fallback). No intent gate lives here: each sub-dimension
 *  helper below applies its own, so a user who owns only the color still
 *  sees the declared mode. */
const declaredFillRecord = (ui: LayerUi, layerId: string) => {
  const layerInfo = ui.c.layerRegistry.get(layerId);
  return readDeclaredFill(layerInfo?.layer ?? ui.c.findLayer(layerId), layerId)
    .declared;
};

/** Content-change revalidation for a declared value fill: drop both caches
 *  that may have been poisoned by an empty inference before features arrived.
 *  A usable first inference stays declaration-lifetime, but the declared
 *  record is re-read once per content change so a late field can be typed. */
const revalidateDeclaredFill = (ui: LayerUi, layerId: string): void => {
  const layer = ui.c.layerRegistry.get(layerId)?.layer ?? ui.c.findLayer(layerId);
  if (!isObjectLike(layer)) return;
  invalidateInferredKind(layer);
  forgetDeclaredKey(layer, DECLARED_KEY.FILL);
};

/** The declaration in force on this layer (no intent gate).
 *
 *  Used by the attach replay / reset / content-change gates, which need "is
 *  there a declaration at all", not "which sub-dimension is still the
 *  author's". */
const declaredFill = (ui: LayerUi, layerId: string) => declaredFillRecord(ui, layerId);

/** The declared mode in force, unless the user owns the mode intent.
 *
 *  A VALUE declaration only shows VALUE while the data still offers its
 *  column (declaredValue resolves and returns undefined otherwise) — the
 *  whole declaration then steps aside, so the panel falls back to the
 *  authored original instead of claiming a mode it cannot paint. A
 *  solid/original declaration has no such data dependency and surfaces as
 *  declared. */
const declaredFillMode = (ui: LayerUi, layerId: string): StyleMode | undefined => {
  if (getIntent(ui, layerId, INTENT.FILL_MODE) !== undefined) return undefined;
  const declared = declaredFillRecord(ui, layerId)?.mode;
  if (declared === undefined) return undefined;
  if (declared === STYLE_MODE.VALUE) {
    return declaredValue(ui, layerId) !== undefined ? declared : undefined;
  }
  return declared;
};

/** The declared solid color (a lowercased CSS hex), unless the user owns the
 *  color intent. A read-time default the solid row and the paint both read. */
const declaredFillColor = (ui: LayerUi, layerId: string): string | undefined =>
  getIntent(ui, layerId, INTENT.FILL_COLOR) !== undefined
    ? undefined
    : declaredFillRecord(ui, layerId)?.color;

/** The declared fill opacity (0-1), unless the user owns the opacity intent.
 *  It rides every mode, which is why it is read on its own axis. */
const declaredFillOpacity = (ui: LayerUi, layerId: string): number | undefined =>
  getIntent(ui, layerId, INTENT.FILL_OPACITY) !== undefined
    ? undefined
    : declaredFillRecord(ui, layerId)?.opacity;

/** Whether the layer declares any fill — the cheap form for gates that run
 *  before an apply allocates its scheduler box (no field resolution). */
const hasDeclaredFill = (ui: LayerUi, layerId: string): boolean =>
  declaredFillRecord(ui, layerId) !== undefined;

/** The author's declared value fill in force on this layer, or undefined.
 *
 *  A declaration is a read-time default, not user intent: any fill value or
 *  mode intent means the user owns the mode and the declaration steps aside
 *  (the same rule the detected per-feature state follows). A declared value
 *  fill is only in force while the data still offers its column — a
 *  declaration whose field vanished is not silently re-pointed at another
 *  column; the whole declaration falls back to the per-feature paint /
 *  built-in default instead.
 *
 *  The kind is resolved here (never in the parse layer): an explicit kind is
 *  the author's override and is never re-inferred; an absent kind is inferred
 *  from the layer's own values, because a declaration is a read-time default
 *  and the data is the truth about which mode the values can drive. */
const declaredValue = (ui: LayerUi, layerId: string): ValueConfig | undefined => {
  if (getIntent(ui, layerId, INTENT.FILL_VALUE) !== undefined) return undefined;
  if (getIntent(ui, layerId, INTENT.FILL_MODE) !== undefined) return undefined;
  const declared = declaredFillRecord(ui, layerId);
  if (declared?.mode !== STYLE_MODE.VALUE || declared.value === undefined) {
    return undefined;
  }
  const layer = (ui.c.layerRegistry.get(layerId)?.layer ??
    ui.c.findLayer(layerId)) as L.Layer | null;
  let config: ValueConfig = declared.value;
  if (config.kind === undefined) {
    const inferred = inferFieldKind(layer, config.field);
    if (
      inferred === INFERRED_FIELD_KIND.MIXED ||
      inferred === INFERRED_FIELD_KIND.EMPTY
    ) {
      warnDeclaredFillInference(declared, layerId, config.field, inferred);
      return undefined;
    }
    config =
      inferred === VALUE_KIND.CATEGORY
        ? {
            ...config,
            kind: VALUE_KIND.CATEGORY,
            // An inferred categorical column needs a qualitative palette. The
            // author who named none gets the category default; a named scheme
            // is the author's choice and is kept verbatim on either mode.
            scheme:
              config.scheme === CONST.FILL_VALUE.SCHEME_DEFAULT
                ? CONST.FILL_VALUE.CATEGORY_SCHEME_DEFAULT
                : config.scheme,
          }
        : { ...config, kind: VALUE_KIND.NUMERIC };
  }
  // The declaration kind selects the candidate set: a category value fill
  // needs its column among the categorical fields, a numeric value fill among
  // the numeric ones. A declaration whose field vanished from the matching
  // set is not re-pointed — the whole declaration steps aside, same as a
  // numeric declaration whose column is gone.
  const fields = isCategoryKind(config.kind)
    ? categoryFields(ui, layerId)
    : numericFields(ui, layerId);
  return fields.includes(config.field) ? config : undefined;
};

/** The value config the fill paints and reports when the user has not chosen:
 *  the stored intent, else the author's declared value fill. */
const effectiveFillValue = (ui: LayerUi, layerId: string): ValueConfig | undefined =>
  resolveIntent(ui, layerId, INTENT.FILL_VALUE);

/** The value config a first switch to the by-value mode starts from. The field
 *  is the caller's seed field; method/classes/scheme come from the shared
 *  bounds, so the first render and the persistence validator agree on what a
 *  legal record looks like. */
const defaultValueConfig = (
  field: string,
  classes: number = CLASS_COUNT.DEFAULT,
): ValueConfig => ({
  kind: VALUE_KIND.NUMERIC,
  field,
  method: CONST.FILL_VALUE.METHOD_DEFAULT,
  classes,
  scheme: CONST.FILL_VALUE.SCHEME_DEFAULT,
});

/** The column the first user classification starts from: the author's scale
 *  column when it is a numeric field of this layer, else the first numeric
 *  field. The scale names the column the author actually drew, which is the
 *  one a user is most likely to keep classifying. */
const seedField = (ui: LayerUi, layerId: string, fields: readonly string[]): string => {
  const column = authorFill(ui, layerId)?.scale?.column;
  return column !== undefined && fields.includes(column) ? column : fields[0];
};

/** The class count the first user classification starts from: the author's own
 *  stepped class count when the panel's vocabulary can carry it (2..9), else
 *  the shared default. A continuous scale has no class count to honour, so it
 *  starts at the default six — never at the author's color count. */
const seedClasses = (ui: LayerUi, layerId: string): number => {
  const scale = authorFill(ui, layerId)?.scale;
  if (scale?.kind !== FILL_SCALE_KIND.STEPPED) return CLASS_COUNT.DEFAULT;
  const levels = scale.levels ?? 0;
  return levels >= CLASS_COUNT.MIN && levels <= CLASS_COUNT.MAX
    ? levels
    : CLASS_COUNT.DEFAULT;
};

/** The config the value detail displays and writes from — one chain:
 *  the user's intent, then a declared value fill (#789), then the seed. A stored
 *  field the current data no longer offers is resolved to the first offered
 *  field through the shared `resolveField` rule — the same rule the paint side
 *  uses, so the row and the map cannot disagree about which column is in use. */
const valueForUi = (
  ui: LayerUi,
  layerId: string,
  fields: readonly string[],
): ValueConfig => {
  const stored = resolvedValue(ui, layerId, getIntent(ui, layerId, INTENT.FILL_VALUE));
  if (stored) return stored;
  const declared = resolvedValue(ui, layerId, declaredValue(ui, layerId));
  if (declared) return declared;
  // Every caller reaches this line with a non-empty list: the detail only
  // renders the value mode when a value field exists, and the mode write
  // bails first when it does not. The seeded config's kind follows the
  // seeded field's actual kind — a string-only layer seeds CATEGORY, a
  // numeric layer seeds NUMERIC — so the row and the map agree on the
  // classification machine from the first open.
  const field = seedField(ui, layerId, fields);
  const layer = (ui.c.layerRegistry.get(layerId)?.layer ??
    ui.c.findLayer(layerId)) as L.Layer | null;
  const kind = layer ? inferFieldKind(layer, field) : "numeric";
  return kind === VALUE_KIND.CATEGORY
    ? {
        kind: VALUE_KIND.CATEGORY,
        field,
        method: CONST.FILL_VALUE.METHOD_DEFAULT,
        classes: CLASS_COUNT.DEFAULT,
        scheme: CONST.FILL_VALUE.CATEGORY_SCHEME_DEFAULT,
      }
    : defaultValueConfig(field, seedClasses(ui, layerId));
};

/** Write the mode intent, seeding the value config when the user switches to
 *  the by-value mode and none is stored yet. Solid and original keep whatever
 *  value config the other mode holds, and original owns no fill value at all —
 *  a mode alone — so a switch back to either mode restores its own state. */
const writeFillMode = (ui: LayerUi, layerId: string, mode: StyleMode): boolean => {
  if (mode !== STYLE_MODE.VALUE) {
    writeDimension(DIM.FILL, ui, layerId, { mode });
    return true;
  }
  if (!hasValueField(ui, layerId)) return false;
  const fields = valueFields(ui, layerId);
  writeDimension(DIM.FILL, ui, layerId, {
    mode,
    value: persistedValue(valueForUi(ui, layerId, fields)),
  });
  return true;
};

/** Merge one value-detail change into the stored config and schedule the
 *  per-leaf repaint through the dimension write. Returns the config that was
 *  written so the caller can keep the controls in sync. */
const writeFillValue = (
  ui: LayerUi,
  layerId: string,
  patch: Partial<ValueConfig>,
): ValueConfig => {
  const fields = valueFields(ui, layerId);
  const merged: ValueConfig = {
    ...valueForUi(ui, layerId, fields),
    ...patch,
  };
  // A field switch must re-infer the classification kind: the stored config
  // (or the seed) may be numeric, but the new field may be a category column
  // (or vice versa). The kind is derived, never hand-copied, so the row and
  // the paint machine stay on one vocabulary.
  if (patch.field !== undefined) {
    const layer = (ui.c.layerRegistry.get(layerId)?.layer ??
      ui.c.findLayer(layerId)) as L.Layer | null;
    const inferred = layer ? inferFieldKind(layer, patch.field) : "numeric";
    if (inferred === VALUE_KIND.CATEGORY) {
      merged.kind = VALUE_KIND.CATEGORY;
      // A scheme from the other vocabulary (a numeric palette name) cannot
      // drive a category ramp: fall back to the qualitative default rather
      // than offering the picker a value it does not list.
      if (!Object.hasOwn(CATEGORY_SCHEMES, merged.scheme)) {
        merged.scheme = CONST.FILL_VALUE.CATEGORY_SCHEME_DEFAULT;
      }
    } else {
      merged.kind = VALUE_KIND.NUMERIC;
      if (!(DEFAULT_SCHEMES as readonly string[]).includes(merged.scheme)) {
        merged.scheme = CONST.FILL_VALUE.SCHEME_DEFAULT;
      }
    }
  }
  const next: ValueConfig = persistedValue(merged);
  writeDimension(DIM.FILL, ui, layerId, { mode: STYLE_MODE.VALUE, value: next });
  return next;
};

/** The scheme vocabulary the value detail offers for one config: the
 *  sequential palettes for a numeric classification, the qualitative palettes
 *  for a category. One predicate, two vocabularies — the picker and the row
 *  builder cannot disagree about which list is live. */
const valueSchemes = (value: ValueConfig): readonly string[] =>
  isCategoryKind(value.kind)
    ? Object.keys(CATEGORY_SCHEMES)
    : (DEFAULT_SCHEMES satisfies readonly DefaultScheme[]);

/** The scheme the panel should display for a stored value. A record may keep
 *  an author palette from the other vocabulary (a sequential name on a
 *  category record, say); the picker can only draw what its own list offers,
 *  so the displayed value falls back to that kind's default while the stored
 *  record keeps its author value untouched. */
const valueSchemeForUi = (value: ValueConfig): string =>
  valueSchemes(value).includes(value.scheme)
    ? value.scheme
    : isCategoryKind(value.kind)
      ? CONST.FILL_VALUE.CATEGORY_SCHEME_DEFAULT
      : CONST.FILL_VALUE.SCHEME_DEFAULT;

/** The value mode's detail rows, built from the shared `ui/rampForm`
 *  primitives: the heatmap panel and this panel therefore share the row
 *  structure, the control types (native selects) and the option vocabularies
 *  (method order + 2..9 class counts passed from #core/value). The scheme
 *  trigger shows the color strip only, matching the heatmap trigger. */
const buildValueDetail = (
  ui: LayerUi,
  layerId: string,
  fields: readonly string[],
  value: ValueConfig,
): HTMLElement[] => {
  const field = buildFieldRow({
    label: ui.translate("style_fill_field"),
    ariaLabel: ui.translate("style_fill_field"),
    fields,
    value: resolveField(value.field, fields),
    rowClass: CONST.CLASSES.STYLE_FILL_ROW,
    selectClass: CONST.CLASSES.STYLE_FILL_FIELD_SELECT,
    surface: dropdownSurface(ui.c.map.getContainer()),
    overlay: dropdownOverlay(ensureOverlayRegistry(ui.c.map)),
  });

  const classes = buildClassesRow({
    // The row reads by its primary control: the classification method, the same
    // visible label the heatmap panel uses (classify_method). The class count
    // keeps its own accessible name (see classesAriaLabel below) so the two
    // selects stay distinguishable.
    label: ui._("foliplus.classification_method"),
    methodAriaLabel: ui._("foliplus.classification_method"),
    classesAriaLabel: ui.translate("style_fill_classes"),
    methodOrder: METHOD_ORDER,
    classCountValues: CLASS_COUNT_VALUES,
    methodValue: value.method,
    classesValue: value.classes,
    methodLabel: method => methodLabel(ui, method),
    rowClass: CONST.CLASSES.STYLE_FILL_ROW,
    methodClass: CONST.CLASSES.STYLE_FILL_METHOD_SELECT,
    classesClass: CONST.CLASSES.STYLE_FILL_CLASSES_SELECT,
    surface: dropdownSurface(ui.c.map.getContainer()),
    overlay: dropdownOverlay(ensureOverlayRegistry(ui.c.map)),
  });
  // The author palette may have more classes than the picker vocabulary
  // offers: show that count as its own option so the row states the class
  // count the author drew. The first user pick replaces it with a normal
  // 2..9 value.
  if (!CLASS_COUNT_VALUES.includes(value.classes)) {
    dom.el(
      "option",
      {
        value: String(value.classes),
        title: ui.translate("style_fill_classes_out_of_range"),
        parent: classes.classesSelect,
      },
      String(value.classes),
    );
    writeSelectValue(classes.classesSelect, String(value.classes));
    // #793: the bridged select is hidden and the trigger is the control the
    // user sees, so the explanation rides the dropdown's own hint channel;
    // the shared helper re-reads the option list just rewritten.
    classes.classesDropdown.setHint(ui.translate("style_fill_classes_out_of_range"));
  }

  const scheme = buildSchemeRow({
    label: ui.translate("style_fill_scheme"),
    triggerClass: CONST.CLASSES.STYLE_FILL_SCHEME_TRIGGER,
    barClass: CONST.CLASSES.STYLE_FILL_SCHEME_BAR,
    hiddenClass: CONST.CLASSES.STYLE_FILL_SCHEME_HIDDEN,
    rowClass: CONST.CLASSES.STYLE_FILL_ROW,
  });

  // The opacity row is the last row of every value detail (after the scheme,
  // before the border mode): the by-value mode keeps its own transparent
  // control, the same 0-100 input the solid row mounts, so a user can tune
  // how strongly the classified colors show without leaving the mode.
  const opacity = buildFillOpacityInput(ui, layerId);
  const opacityRow = formRow(
    ui.translate("style_fill_opacity"),
    inlineControls(opacity),
    `${CONST.CLASSES.STYLE_FILL_ROW} ${CONST.CLASSES.STYLE_SIZE_ROW}`,
  );

  return isCategoryKind(value.kind)
    ? [field.row, scheme.row, opacityRow]
    : [field.row, classes.row, scheme.row, opacityRow];
};

/** State the committed class count on the value row. Shared by the fill and
 *  border value rows — one convergence, so neither channel can drift from the
 *  other's out-of-range handling.
 *
 *  The write path clamps to the editable 2..9 vocabulary, so an author-declared
 *  count (12, say) stops describing the row the moment the user edits it.
 *  Rewriting the select alone would not be enough: the bridged dropdown cannot
 *  see a property write, and the retired option keeps its own explanation, so
 *  the trigger, its tooltip and the open list would disagree with the map until
 *  the panel was reopened. Retire the out-of-range option, state the committed
 *  count and re-read the trigger in place — re-rendering the detail instead
 *  would drop focus from the control the user is still holding (the #793 rule).
 *  A row that never showed an out-of-range count needs nothing: the select
 *  already states the count the user picked. */
const convergeClassesRow = (select: HTMLSelectElement, classes: number): void => {
  const extra = Array.from(select.options).find(
    option => !CLASS_COUNT_VALUES.includes(Number(option.value)),
  );
  if (!extra) return;
  extra.remove();
  writeSelectValue(select, String(classes));
  dropdownOf(select)?.setHint("");
};

/** Bind the value mode's three controls, including the shared scheme picker.
 *
 *  Every element is built by `buildValueDetail` immediately above, so the
 *  queries cast instead of re-testing for null: a guard here could never take
 *  its false mode (the markup is a private contract) and would just read as an
 *  uncovered branch. The picker is created first so the class-count commit can
 *  update it directly (its strip has one block per class). */
const bindValueDetail = (ui: LayerUi, layerId: string, detail: HTMLElement): void => {
  const trigger = detail.querySelector(
    `.${CONST.CLASSES.STYLE_FILL_SCHEME_TRIGGER}`,
  ) as HTMLElement;
  const hidden = detail.querySelector(
    `.${CONST.CLASSES.STYLE_FILL_SCHEME_HIDDEN}`,
  ) as HTMLSelectElement;
  const fields = valueFields(ui, layerId);
  const value = valueForUi(ui, layerId, fields);
  const picker = createSchemePicker({
    trigger,
    hiddenSelect: hidden,
    schemes: valueSchemes(value),
    value: valueSchemeForUi(value),
    // Every scheme this panel offers is a registered chroma scale; the author
    // scale is no longer one of them, so the picker needs no consumer hook.
    colorScale: getColorScale,
    numClasses: value.classes,
    portal: true,
    // The list mounts into the surface that actually covers the trigger:
    // native fullscreen, or this control's pseudo-fullscreen fallback (which
    // the native API never reports and which emits no fullscreenchange).
    ...dropdownSurface(ui.c.map.getContainer()),
    label: ui.translate("style_fill_scheme"),
    onChange: name => writeFillValue(ui, layerId, { scheme: name }),
    // The picker's open list registers itself with the per-map overlay registry
    // (one Escape closes the picker, never the host style panel).
    overlay: {
      register: entry => ensureOverlayRegistry(ui.c.map).register(entry),
      id: OVERLAY_IDS.LAYER_PICKER_DROPDOWN,
      rank: ESC_PRIORITY[OVERLAY_IDS.LAYER_PICKER_DROPDOWN],
    },
  });
  fillPickerHolder.set(ui, picker);

  const fieldSelect = detail.querySelector(
    `.${CONST.CLASSES.STYLE_FILL_FIELD_SELECT}`,
  ) as HTMLSelectElement;
  // listener-exempt: style-panel field select handler on a panel-owned element
  fieldSelect.onchange = () =>
    writeFillValue(ui, layerId, { field: fieldSelect.value });

  const methodSelect = detail.querySelector(
    `.${CONST.CLASSES.STYLE_FILL_METHOD_SELECT}`,
  ) as HTMLSelectElement | null;
  if (methodSelect !== null) {
    // listener-exempt: style-panel method select handler on a panel-owned element
    methodSelect.onchange = () =>
      writeFillValue(ui, layerId, {
        method: methodSelect.value as ValueConfig["method"],
      });
  }

  const classesSelect = detail.querySelector(
    `.${CONST.CLASSES.STYLE_FILL_CLASSES_SELECT}`,
  ) as HTMLSelectElement | null;
  if (classesSelect !== null) {
    // listener-exempt: style-panel classes select handler on a panel-owned element
    classesSelect.onchange = () => {
      const next = writeFillValue(ui, layerId, {
        classes: parseInt(classesSelect.value, 10),
      });
      // The strip has one block per class: keep the picker's preview in step
      // with the count the map is now using.
      picker.setNumClasses(next.classes);
      // The row states what the map now paints — trigger label, tooltip and open
      // list together — instead of leaving the declared count's presentation
      // behind on a control the user has already overridden.
      convergeClassesRow(classesSelect, next.classes);
    };
  }
  // The opacity input is built unconditionally by `buildValueDetail` above,
  // so the query casts instead of re-testing for null (the same convention the
  // file's header comment states: a guard here could never take its false mode
  // and would just read as an uncovered branch).
  const opacityEl = detail.querySelector(
    `.${CONST.CLASSES.STYLE_FILL_OPACITY_NUMBER}`,
  ) as HTMLInputElement;
  bindLiveNumber(opacityEl, {
    min: 0,
    max: 100,
    fallback: VISIBLE_FILL_OPACITY * 100,
    // One decimal place in percent space: 0.555 reads and writes 55.5,
    // never 55.49999... — display and commit agree through the same step.
    normalize: pct => Math.round(pct * 10) / 10,
    onCommit: pct => commitFillOpacity(ui, layerId, pct),
  });
};

/** The author-side default per fill intent key: the one table the FILL
 *  descriptor's fallback slot reads. A key without a row has no declaration. */
const DECLARED_FILL: Partial<
  Record<string, (ui: LayerUi, layerId: string) => unknown>
> = {
  [INTENT.FILL_COLOR]: declaredFillColor,
  [INTENT.FILL_OPACITY]: declaredFillOpacity,
  [INTENT.FILL_VALUE]: declaredValue,
};
