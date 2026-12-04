// Per-layer label label controls — the ⚙︎ drawer's "Label" section.
// Moved verbatim from ui/style.ts. Owns the field cache,
// the toggle/select wiring through applyPatch, and the load-time
// applyStyleLabelState snapshot seed. Called back by the panel
// assembly in index.ts.
import { INTENT, getIntent } from "../intent.js";
import { saveState } from "../state.js";
import type { LayerUI } from "../surface.js";
import { type LabelField, isNumericField } from "#core/label/index.js";
import { invalidateFilterLeafSet } from "#core/layer/index.js";
import { normalizeHexColor } from "#platform/color.js";
import { NUMBER_FORMAT } from "#platform/format.js";
import { PANEL_CLASS, clampLabelSize } from "#ui/index.js";
import * as CONST from "#control/LayerControl/const.js";
import type { LabelConfig } from "#control/LayerControl/type.js";

/** Field list for a layer (cached on the runtime store). collectFields walks
 *  every feature, so the answer is cached per layer id; invalidateFields drops
 *  a layer's entry whenever its features can change at runtime. */
const layerFields = (ui: LayerUI, layerId: string): LabelField[] => {
  const cached = ui.runtimeStore.getFields(layerId);
  if (cached) return cached;
  const fields = ui.c.label.collectFields(layerId);
  ui.runtimeStore.setFields(layerId, fields);
  return fields;
};

/** Whether the layer has any labelable fields. False for base maps, the color
 *  basemap, and canvas layers (no feature.properties) — the ⋮ menu's Style
 *  item keys off this. */
const layerHasLabelFields = (ui: LayerUI, layerId: string): boolean =>
  layerFields(ui, layerId).length > 0;

/** Drop a layer's cached field lists — the runtime store's field cache and
 *  the manager's resolved field. Cheap, synchronous, always safe: both are
 *  recomputed on the next read, so this is the right call for any path that
 *  merely *might* have changed the features (a layer being removed, a count
 *  change whose replay has not run yet). */
const invalidateFieldCache = (ui: LayerUI, layerId: string): void => {
  ui.runtimeStore.deleteFields(layerId);
  // The point snapshot invalidates at the same points as `fields`: both are
  // caches over the layer's feature set. A layer whose
  // features can change (runtime createLayers) or whose row was just
  // dropped must lose both caches in one move.
  ui.runtimeStore.deleteSnapshot(layerId);
  ui.c.label.invalidateResolvedField(layerId);
  // The generic filter field model is a cache over the same feature set:
  // drop the Tier2 filterFeatures row and bump the dataRevision so the
  // Tier1 presence probe knows its cached answer is stale too. The two
  // invalidations live here because this is the single confluence point
  // for LAYER_ITEM_REMOVED / LAYER_ITEM_COUNT_CHANGE / LAYER_ITEM_UPDATED.
  const cachedFeatures = ui.runtimeStore?.getFilterFeatures?.(layerId);
  if (cachedFeatures) invalidateFilterLeafSet(cachedFeatures.features);
  ui.runtimeStore.deleteFilterFeatures(layerId);
  ui.runtimeStore.bumpDataRevision(layerId);
};

/** Rebuild this layer's label text from the tree it has *now*. Expensive:
 *  walkLeaf over every feature, re-lay-out every label, repaint every label
 *  canvas — so streaming callers route it through the frame scheduler
 *  (`scheduleStyleDimApply(FACE.LABEL, …)`) instead of calling it per event.
 *  No-op when the layer's labels are off, so a layer the user never labeled
 *  is never written. */
const replayLabelState = (ui: LayerUI, layerId: string): void => {
  if (!ui.c.label.getConfig(layerId).show) return;
  ui.c.label.renderLabels(layerId);
};

/** Cache drop + label replay in one call — the composite the rare one-shot
 *  paths keep (LAYER_ITEM_UPDATED: a re-registration changes the labelable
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

/** Apply one control change to the layer's config, re-render its labels and
 *  persist. Shared by the toggle and both selects so the update order
 *  (config → labels → storage) lives in exactly one place. */
const applyPatch = (
  ui: LayerUI,
  layerId: string,
  patch: Partial<LabelConfig>,
): void => {
  const cfg = ui.c.label.getConfig(layerId);
  Object.assign(cfg, patch);
  ui.c.label.setConfig(layerId, cfg);
  ui.c.label.renderLabels(layerId);
  persistStyleLabel(ui);
};

/** Reset one layer's label config by REMOVING the entry, not by writing the
 *  defaults back. `this.config` sits above the author's declaration in
 *  getConfig's merge, so a written default would shadow the author's `field` —
 *  and persisting that shadow would keep it across a reload, so one Reset
 *  would kill the declaration for good. Deleting restores "never configured
 *  by the user", where collide still comes from the page-level default.
 *  Same update order as applyPatch, minus the write. */
const resetStyleLabel = (ui: LayerUI, layerId: string): void => {
  ui.c.label.clearConfig(layerId);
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
  const cfg = (raw && typeof raw === "object" ? raw : {}) as Partial<LabelConfig>;
  return {
    show: !!cfg.show,
    field: typeof cfg.field === "string" ? cfg.field : "",
    color:
      typeof cfg.color === "string"
        ? normalizeHexColor(cfg.color)
        : CONST.DEFAULT_LABEL.color,
    size:
      typeof cfg.size === "number"
        ? clampLabelSize(cfg.size)
        : CONST.DEFAULT_LABEL.size,
    format: typeof cfg.format === "string" ? cfg.format : NUMBER_FORMAT.AUTO,
    // Absent in configs stored before the switch existed: default to on.
    collide: cfg.collide !== false,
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
 *  getConfig's `show: true` alone draws nothing — the canvas is only built by
 *  renderLabels. Without it `field` would be visible in the panel but never on the
 *  map. */
const applyStyleLabelState = (ui: LayerUI): void => {
  const seedIds = ui.intentStore.ids();
  for (const id of seedIds) {
    const raw = getIntent(ui, id, INTENT.LABEL);
    if (!raw) continue;
    if (!layerHasLabelFields(ui, id)) continue; // stale / no fields
    if (ui.c.label.hasConfig(id)) continue; // live state wins
    const cfg = coerceLabelFields(raw);
    ui.c.label.setConfig(id, cfg);
    // A stored `show: false` still has to act: labels left over from an earlier
    // pass would otherwise stay on the map with the toggle reading off.
    if (cfg.show) ui.c.label.renderLabels(id);
    else ui.c.label.clearLabels(id);
  }
  for (const layerInfo of ui.c.layers) {
    const id = layerInfo.id;
    if (ui.c.label.hasConfig(id)) continue; // live state wins
    if (!ui.c.label.getConfig(id).show) continue;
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
  applyPatch,
  applyStyleLabelState,
  coerceLabelFields,
  invalidateFieldCache,
  invalidateFields,
  layerFields,
  layerHasLabelFields,
  replayLabelState,
  resetStyleLabel,
  syncFormatRow,
};
