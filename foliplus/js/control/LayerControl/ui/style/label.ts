// control/LayerControl/ui/style/label — label style controls in the style drawer
// Per-layer label controls — the ⚙︎ drawer's "Label" section.
// Moved verbatim from ui/style.ts. Owns the field cache,
// the toggle/select wiring through the panel label write, and the load-time
// applyStyleLabelState snapshot seed. Called back by the panel
// assembly in index.ts.
import { INTENT, getIntent } from "../intent.js";
import { saveState } from "../state.js";
import type { LayerUI } from "../surface.js";
import { type LabelField, isNumericField } from "#core/label/index.js";
import { invalidateFilterLeafSet } from "#core/layer/index.js";
import { isString } from "#core/value/index.js";
import { normalizeHexColor } from "#platform/color.js";
import { NUMBER_FORMAT } from "#platform/format.js";
import { isObjectLike } from "#platform/object.js";
import { PANEL_CLASS, clampLabelSize } from "#ui/index.js";
import * as CONST from "#control/LayerControl/const.js";
import type { LabelConfig } from "#control/LayerControl/type.js";

/** Per-UI label-field cache: layer id -> collected fields. collectFields walks
 *  every feature, so the answer is memoized per layer id;
 *  `invalidateFieldCache` drops a layer's entry whenever its features can
 *  change at runtime. Keyed by the UI instance (a WeakMap) so two controls on
 *  one page never share a field list, and a destroyed control leaves nothing
 *  behind. */
const fieldCache = new WeakMap<LayerUI, Map<string, LabelField[]>>();

const fieldsOf = (ui: LayerUI): Map<string, LabelField[]> => {
  let fields = fieldCache.get(ui);
  if (!fields) {
    fields = new Map();
    fieldCache.set(ui, fields);
  }
  return fields;
};

/** Field list for a layer (cached per UI). */
const layerFields = (ui: LayerUI, layerId: string): LabelField[] => {
  const cache = fieldsOf(ui);
  const cached = cache.get(layerId);
  if (cached) return cached;
  const fields = ui.c.label.collectFields(layerId);
  cache.set(layerId, fields);
  return fields;
};

/** Whether the layer has any labelable fields. False for base maps, the color
 *  basemap, and canvas layers (no feature.properties) — the ⋮ menu's Style
 *  item keys off this. */
const layerHasLabelFields = (ui: LayerUI, layerId: string): boolean =>
  layerFields(ui, layerId).length > 0;

/** Drop a layer's cached field lists — the UI field memo and the manager's
 *  resolved field. Cheap, synchronous, always safe: both are
 *  recomputed on the next read, so this is the right call for any path that
 *  merely *might* have changed the features (a layer being removed, a count
 *  change whose replay has not run yet). */
const invalidateFieldCache = (
  ui: LayerUI,
  layerId: string,
  { bumpRevision = true }: { bumpRevision?: boolean } = {},
): void => {
  fieldsOf(ui).delete(layerId);
  ui.c.label.invalidateResolvedField(layerId);
  // The generic filter field model is a cache over the same feature set:
  // drop the Tier2 filterFeatures row and, on a content path, bump the
  // dataRevision so the Tier1 presence probe knows its cached answer is stale
  // too. The two invalidations live here because this is the single confluence
  // point for membership/row view hints and LAYER_CONTENT_CHANGED.
  // A count-only path passes bumpRevision=false: the content funnel
  // (filterHost.contentChanged) owns that revision, and moving it out of the
  // count half is the G2 split's contract.
  if (bumpRevision) {
    invalidateFilterLeafSet(ui.c.filterCache.invalidate(layerId));
  }
  ui.c.filterCache.deleteFeatures(layerId);
};

/** Rebuild this layer's label text from the tree it has *now*. Expensive:
 *  walkLeaf over every feature, re-lay-out every label, repaint every label
 *  canvas — so streaming callers route it through the frame scheduler
 *  (`scheduleStyleDimApply(FACE.LABEL, …)`) instead of calling it per event.
 *  No-op when the layer's labels are off, so a layer the user never labeled
 *  is never written. */
const replayLabelState = (ui: LayerUI, layerId: string): void => {
  if (!ui.c.label.getConfig(layerId).isShown) return;
  ui.c.label.renderLabels(layerId);
};

/** Cache drop + label replay in one call — the composite the rare one-shot
 *  paths keep (row view hint: a re-registration changes the labelable
 *  field set AND the drawn text in the same step). The replay matters: the
 *  drawn labels carry text baked from the *old* fields, and the picker would
 *  resolve a different default field, so without it the map and the panel
 *  disagree until the user touches a control. Streamed content changes use
 *  the two halves separately — cheap sync drop early, coalesced replay late. */
const invalidateFields = (ui: LayerUI, layerId: string): void => {
  invalidateFieldCache(ui, layerId);
  replayLabelState(ui, layerId);
};

/** Persist the per-layer label config — it rides the record's `layers`
 *  section (`layers[id].label`), so the same writer that saves
 *  visibility / opacity / zoom range now saves it. The legacy top-level
 *  `annotations` segment no longer exists. */
const persistStyleLabel = (ui: LayerUI): void => {
  saveState(ui);
};

/** Reset one layer's label config by REMOVING the entry, not by writing the
 *  defaults back. `this.config` sits above the author's declaration in
 *  getConfig's merge, so a written default would shadow the author's `field` —
 *  and persisting that shadow would keep it across a reload, so one Reset
 *  would kill the declaration for good. Deleting restores "never configured
 *  by the user", where collide still comes from the page-level default.
 *  The same repaint and persist as a user write, minus the config write. */
const resetStyleLabel = (ui: LayerUI, layerId: string): void => {
  ui.c.label.deleteConfig(layerId);
  ui.c.label.renderLabels(layerId);
  persistStyleLabel(ui);
};

/** Coerce one stored label config into a complete {@link LabelConfig}.
 *
 *  The single home of the per-field rules: persistence's tolerant parse only
 *  checks the object shape (and normalizes color), so every coercion — and
 *  the default of every future field, e.g. `position` — belongs here. The
 *  renderer consumes the result; nothing in between re-derives defaults. */
const coerceLabelFields = (raw: unknown): LabelConfig => {
  // parseLabel rejects a non-object label before it ever enters the intent
  // store (asObject gate), and the falsy side is guarded above with an early
  // continue, so a truthy raw here is always a LabelConfig.
  // unreachable: the `{}` fallback below cannot fire.
  /* v8 ignore next */
  const config = (isObjectLike(raw) ? raw : {}) as Partial<LabelConfig>;
  return {
    isShown: !!config.isShown,
    field: isString(config.field) ? config.field : "",
    color: isString(config.color)
      ? normalizeHexColor(config.color)
      : CONST.DEFAULT_LABEL.color,
    size:
      typeof config.size === "number"
        ? clampLabelSize(config.size)
        : CONST.DEFAULT_LABEL.size,
    format: isString(config.format) ? config.format : NUMBER_FORMAT.AUTO,
    // Absent in configs stored before the switch existed: default to on.
    isCollisionAvoided: config.isCollisionAvoided !== false,
  };
};

/** Load persisted per-layer style (label) config and apply it.
 *
 *  `ui.intentStore` label is the *load-time snapshot*, so this is a seed, not a
 *  restore: a layer already carrying a config has the live one (the user may
 *  have switched it on since the page loaded), and re-applying the snapshot over
 *  it would silently revert that. Idempotent.
 *
 *  The trailing sweep is the declaration's load-time render: a declaration is the
 *  author's default, not user intent, so the seed loop never sees it, and
 *  getConfig's `isShown: true` alone draws nothing — the canvas is only built by
 *  renderLabels. Without it `field` would be visible in the panel but never on the
 *  map. */
const applyStyleLabelState = (ui: LayerUI): void => {
  const seedIds = ui.intentStore.ids();
  for (const id of seedIds) {
    const raw = getIntent(ui, id, INTENT.LABEL);
    if (!raw) continue;
    if (!layerHasLabelFields(ui, id)) continue; // stale / no fields
    if (ui.c.label.hasConfig(id)) continue; // live state wins
    const config = coerceLabelFields(raw);
    ui.c.label.setConfig(id, config);
    // A stored `isShown: false` still has to act: labels left over from an earlier
    // pass would otherwise stay on the map with the toggle reading off.
    if (config.isShown) ui.c.label.renderLabels(id);
    else ui.c.label.clearLabels(id);
  }
  for (const layerInfo of ui.c.layers) {
    const id = layerInfo.id;
    if (ui.c.label.hasConfig(id)) continue; // live state wins
    if (!ui.c.label.getConfig(id).isShown) continue;
    if (!layerHasLabelFields(ui, id)) continue;
    ui.c.label.renderLabels(id);
  }
};

/** Show / hide the number-format row for the field the select currently holds.
 *  Only numbers render differently under comma / percent / int, so every other
 *  field hides the row — the heatmap's "only show controls that change the
 *  picture" rule.
 *
 *  Takes the row itself rather than a container to search: the caller always
 *  holds the row, and searching a container for a descendant that IS the row
 *  silently matched nothing, which is how the row once shipped visible for
 *  string fields. */
const syncFormatRow = (fields: LabelField[], row: HTMLElement, field: string): void => {
  row.classList.toggle(PANEL_CLASS.HIDDEN, !isNumericField(fields, field));
};

export {
  applyStyleLabelState,
  invalidateFieldCache,
  invalidateFields,
  layerFields,
  replayLabelState,
  resetStyleLabel,
  syncFormatRow,
};
