// control/LayerControl/ui/listPanel/rowView — row projection from intent plus derived state to the row visual
// LayerControl UI — Row projection: intent + derived state → the row's visual.
//
// The layer row used to be both painter and reconciler. This file takes the
// painting half and makes it a projection, so `LayerUI` is left with painting
// only.
//
// Nothing here writes to the map, the registry, or the persisted record. The
// map writes stay in state.ts, and the row renders from whatever intent and
// derived state that pipeline has already established: rendering is a function
// of state, not a sweep that mutates the world.
//
// Two pieces:
//   inZoomRange / rowView — the projection (read-only + pure)
//   buildRowCell / applyRowView        — gather the cell, then paint the row
import { setLabelTitle } from "../context.js";
import { INTENT, getIntent } from "../intent.js";
import { inZoomRange, intentVisibleOf, projectLayer } from "../projection.js";
import { ROW_NOUN, withNoun } from "../rowNoun.js";
import type { LayerUI } from "../surface.js";
import {
  type LayerRecord,
  ROLE,
  countChildLayersOf,
  countVisibleChildLayers,
  isGroupRow,
} from "#core/layer/index.js";
import { NUMBER_FORMAT, formatNumber } from "#platform/format.js";
import * as Icons from "#platform/icon.js";
import { isString } from "#platform/string.js";
import * as CONST from "#control/LayerControl/const.js";
import * as SVGs from "#control/LayerControl/icon.js";
import * as Util from "#control/LayerControl/util.js";

/** Last markup written per node. innerHTML reads back a normalized string, so
 *  comparing it with the source would always differ and re-parse on every
 *  repaint; the cache is the write's own memory instead. */
const paintedMarkup = new WeakMap<HTMLElement, string>();

/** One layer's inputs to the row visual. Nothing here is written back. */
interface RowCell {
  id: string;
  /** Display name: rename → registry → locale fallback. */
  name: string;
  /** The checkbox state — intent, never the map membership. */
  isChecked: boolean;
  /**
   * Whether the policy has the layer painted right now (intent ∧ policy). The
   * map-membership fact, not the row's decoration — `list` reads it to decide
   * whether a base layer counts as visible for the color-basemap fallback.
   * Nothing paints it; see `rowView`.
   */
  isShown: boolean;
  /** Formatted feature count, or "" when the layer publishes none. */
  countText: string;
  /** The type icon's markup, or "" when nothing should be painted. */
  typeSvg: string;
  typeLabel: string;
  /** Short type word for the row tooltip only (点/Point), never the attrs
   *  panel's "点图层/Point Layer" wording. */
  titleTypeLabel?: string;
  /** True when the row's owner reports a committed filter (kept < total). */
  isFiltered?: boolean;
  /** Hover title used while filtered: kept / total filtered · type. */
  filterTitle?: string;
  /** Hover title for a group row: N visible / M sub-layers. */
  groupTooltip?: string;
  /** True when the row is a layer group shown as one row (drives the noun its
   *  sentences use and the grouping weight of its name). */
  isGroup?: boolean;
}

/** What one row element should look like. */
interface RowView {
  isChecked: boolean;
  isActive: boolean;
  checkboxTitle: string;
  countText: string;
  typeSvg: string;
  typeLabel: string;
  /** Whether the count is filter-narrowed (funnel + accent + exact count). */
  isFiltered: boolean;
  /** The funnel glyph prefixed to a filtered count, or "". */
  countIconSvg: string;
  /** The row's hover tooltip: "count  type" or the filtered sentence. */
  title: string;
}

/** The two localized checkbox tooltips the projection picks between. */
interface RowLabels {
  select: string;
  deselect: string;
}

/**
 * The row visual as a pure function of the cell.
 *
 *  No DOM, no registry, no map: the same cell always gives the same row. The
 *  two rules worth naming — `active = isChecked` and `title = "count  type"` —
 *  live here and nowhere else.
 *
 *  `active` is `isChecked` and nothing else. The highlight is the checkbox's own
 *  decoration, so a row the policy is hiding (outside its stored zoom range)
 *  still reads as checked. Gating it on `isShown` lost the highlight whenever the
 *  range excluded the current zoom, so a checked row looked unchecked — as if
 *  the user had hidden it, which the policy alone was doing. The range's own
 *  state is signalled in the style panel, not on the row; the policy fact still
 *  reaches the panel logic as `cell.isShown`.
 */
const rowView = (cell: RowCell, labels: RowLabels): RowView => ({
  isChecked: cell.isChecked,
  isActive: cell.isChecked,
  checkboxTitle: cell.isChecked ? labels.deselect : labels.select,
  countText: cell.countText,
  typeSvg: cell.typeSvg,
  typeLabel: cell.typeLabel,
  isFiltered: Boolean(cell.isFiltered),
  countIconSvg: cell.isFiltered ? SVGs.ICON_FILTER : "",
  title: cell.groupTooltip
    ? cell.groupTooltip
    : cell.isFiltered
      ? (cell.filterTitle ?? cell.titleTypeLabel ?? cell.typeLabel)
      : countLabelTitle(cell.countText, cell.titleTypeLabel ?? cell.typeLabel),
});

/**
 * Effective panel display name for a layer: the user-assigned rename wins,
 * falling back to the registry name, then to the locale label for the
 * virtual color basemap — the only row with no registry entry.
 *
 *  Every render path resolves names through here so a registry mutation
 *  (re-registration, type refresh) can no longer resurrect the original
 *  third-party name over a rename.
 */
const displayName = (ui: LayerUI, id: string): string => {
  return (
    (getIntent(ui, id, INTENT.NAME) as string | undefined) ??
    ui.c.layerRegistry.get(id)?.name ??
    (id === CONST.SOLID_BASEMAP_ID ? ui.translate("color_map_label") : "")
  );
};

/**
 * The type icon and its label for one layer.
 *
 *  The icon is the single geometry family (point / line / polygon) or the
 *  unknown glyph for any mix or unclassifiable data; it never encodes the
 *  count or the consumable-feature contract. A pure point layer — even bare
 *  Markers/CircleMarkers with no `.feature` — therefore shows the point icon,
 *  while the count column independently shows the geometry census.
 *
 *  Render-only: the surface is the probe authority, and `layerInfo.type` is
 *  that result's snapshot with a single writer (`LayerController.getLayerType`).
 *  Reading the surface here is not a second probe, and painting must not
 *  stamp the snapshot — the row is a projection, not a writer.
 */
const rowType = (
  ui: LayerUI,
  layerInfo: LayerRecord,
  layer: L.Layer | null,
): { svg: string; key: string } => {
  if (layerInfo.role === ROLE.BASE) {
    // The color basemap uses its own swatch icon, not the globe.
    if (layerInfo.id === CONST.SOLID_BASEMAP_ID) {
      return { svg: SVGs.ICON_COLOR, key: "type_color_map" };
    }
    return { svg: Icons.ICON_GLOBE, key: "type_tile_map" };
  }
  if (layerInfo.iconSvg) {
    return { svg: layerInfo.iconSvg, key: "type_custom" };
  }
  // A group layer (folium FeatureGroup / LayerGroup) is its own row: it is
  // not a vector face, so its type icon is the group glyph and its type word
  // is the group label — never the geometry of its buried leaves.
  // A group row is a group of sub-layers shown as one row. A registered
  // logical layer can also be backed by a group (an L.layerGroup()) but expose
  // a featureCountProvider — that layer's count is provider-driven, so it is
  // not a sub-layer group.
  if (isGroupRow(layerInfo, layer)) {
    // Materialize the surface before the group answer: a group whose
    // leaves expose labelable properties still needs its label pane, and the
    // surface is what declares it (withLabelSpec runs inside surfaceFor).
    ui.c.surfaceFor(layerInfo);
    return { svg: SVGs.ICON_GROUP, key: "type_group" };
  }
  if (layer) {
    const gtype = ui.c.surfaceFor(layerInfo).geometryType();
    return { svg: Util.getTypeSVG(gtype), key: `type_${gtype}` };
  }
  return { svg: SVGs.ICON_UNKNOWN, key: "type_unknown" };
};

/** The count · label sentence every row's type cell and row title uses: the
 *  count first, then the word for what the row is. A row with no count shows
 *  the word alone. One builder, so the four call sites cannot drift into
 *  "3 · 文件夹" on one row and "文件夹 · 3" on the next.
 *
 *  @param {string} countText - The row's count, or "" when it publishes none.
 *  @param {string} label - The word for what the row is.
 *  @returns {string} The hover sentence. */
const countLabelTitle = (countText: string, label: string): string =>
  countText ? `${countText} · ${label}` : label;

/** The count column's text rule: one number when the whole group agrees, a
 *  kept-of-total pair otherwise. Shared by role rows, folder rows and
 *  group rows so the three can never drift — the count column's fixed
 *  track was sized against this one shape. */
const roleCountText = (total: number, on: number): string =>
  on === total ? String(total) : on === 0 ? `0/${total}` : `${on}/${total}`;

/** The count column's tooltip rule: one sentence, one placeholder vocabulary.
 *
 *  Every group row that shows a visible-of-total count spells it out through
 *  this builder, so the role header, a folder header and a group row can
 *  never drift into two formats or two names for the same number. Only the
 *  unit noun differs, and it is the caller's key: a folder counts registered
 *  layers, a group counts its unregistered Leaflet sub-layers.
 *
 *  @param {LayerUI} ui - Layer UI (owns the translator).
 *  @param {string} key - Locale key carrying the sentence.
 *  @param {number} on - Visible count.
 *  @param {number} total - Total count.
 *  @returns {string} The resolved tooltip. */
const countTooltip = (ui: LayerUI, key: string, on: number, total: number): string =>
  ui.translate(key).replace("{on}", String(on)).replace("{total}", String(total));

/**
 * One layer's inputs to the row visual: the projection input builder.
 *
 *  Everything the row shows is read here and nothing is written, so the row
 *  cannot read a stale decoration and looking at a layer cannot move the map.
 */
const buildRowCell = (ui: LayerUI, layerInfo: LayerRecord): RowCell => {
  const layer = ui.c.findLayer(layerInfo);
  const isChecked = intentVisibleOf(ui, layerInfo.id);
  const type = rowType(ui, layerInfo, layer);
  const typeLabel = ui.translate(type.key);
  // Row tooltips say 点/Point and 地图/Map for a base row; the attrs panel
  // keeps the long 点图层/Point Layer and 瓦片底图/Tile Map labels. The base
  // row's pair is type_tile_map + type_tile_map_short so both words name the
  // row itself without borrowing the color row's vocabulary. `type.key` is
  // dynamic, so the short keys are listed in the locale guard's supplement.
  const titleTypeLabel = ui.translate(`${type.key}_short`);
  // The filter belongs to the row whose capability declares it: the funnel
  // and count report that owner's own unit (Heatmap = hex cells, a point
  // layer = features). The column stays compact ("2.5K"); the hover title is
  // the full report ("2,500 / 6,000 filtered · 点"), never the layer name.
  const filterModel =
    typeof layerInfo.filterProvider === "function" ? layerInfo.filterProvider() : null;
  const isFiltered = Boolean(filterModel?.filter);
  // A group's count column is its DIRECT child count (sub-layers), not a
  // deep feature census — the row says "3 layers", not "12 features". A logical
  // layer backed by a group with a featureCountProvider keeps the provider
  // count (the group is its representation, not a folder of sub-layers).
  const isGroup = isGroupRow(layerInfo, layer);
  const totalChildren = isGroup ? countChildLayersOf(layer!) : null;
  const visibleChildren =
    isGroup && layer ? countVisibleChildLayers(layer, ui.c.map) : null;
  // 三态 count for a group row: all children visible → the bare total
  // ("3"), some → "visible/total" ("2/3"), none → "0/3". The tooltip spells
  // it out with the same pair. A group's count is a display string, NOT a
  // number through formatNumber.
  const groupCount =
    totalChildren != null && visibleChildren != null
      ? roleCountText(totalChildren, visibleChildren)
      : null;
  const groupTooltip =
    isGroup && totalChildren != null && visibleChildren != null
      ? countTooltip(ui, "sub_layers_count_tooltip", visibleChildren, totalChildren)
      : "";
  const rawCount = isFiltered
    ? filterModel!.kept
    : groupCount != null
      ? groupCount
      : ui.c.getFeatureCount(layerInfo.id);
  const countText =
    // A group's count is already the display string ("2/3"); pass it
    // through verbatim. Numeric counts keep the auto format.
    isString(groupCount)
      ? groupCount
      : rawCount != null
        ? formatNumber(rawCount as number, NUMBER_FORMAT.AUTO, ui.config.localeCode)
        : "";
  const filterTitle = isFiltered
    ? ui
        .translate("filter_row_title")
        .replace(
          "{kept}",
          formatNumber(filterModel!.kept, NUMBER_FORMAT.COMMA, ui.config.localeCode, 0),
        )
        .replace(
          "{total}",
          formatNumber(
            filterModel!.total,
            NUMBER_FORMAT.COMMA,
            ui.config.localeCode,
            0,
          ),
        )
        .replace("{type}", titleTypeLabel)
    : "";
  return {
    id: layerInfo.id,
    name: displayName(ui, layerInfo.id),
    isChecked,
    isFiltered,
    filterTitle,
    groupTooltip,
    // Read the projection: focus overrides the range, the range never
    // overrides the intent. Focus dims the other rows visually without
    // removing them from the map, so while it holds every checked layer is
    // on screen regardless of its range. The policy write side reads the
    // same projection, so the formula has one home.
    isShown: projectLayer(ui, layerInfo).effectiveShown,
    countText,
    typeSvg: type.svg,
    typeLabel,
    titleTypeLabel,
    isGroup,
  };
};

/**
 * The single DOM write point for a layer row: every site that paints a row's
 * checkbox, highlight, count, type icon, or tooltip goes through here instead
 * of writing fields by hand.
 *
 *  Each field is guarded independently, so a row missing one decoration
 *  updates the rest rather than being skipped. An empty `typeSvg` leaves the
 *  icon column as it is — nothing to paint is not the same as a blank.
 */
const applyRowView = (ui: LayerUI, item: HTMLElement, cell: RowCell): void => {
  const view = rowView(cell, {
    select: ui.translate("select_tooltip"),
    deselect: ui.translate("deselect_tooltip"),
  });

  const input = item.querySelector<HTMLInputElement>('input[type="checkbox"]');
  if (input) {
    input.checked = view.isChecked;
    input.title = view.checkboxTitle;
  }
  // The name reaches assistive tech via aria-label on whichever toggle the row
  // owns (a data row's checkbox, the color basemap row's color input).
  // `title` stays the Select/Deselect slot, so the two do not compete.
  const toggle = item.querySelector<HTMLInputElement>(
    'input[type="checkbox"], input[type="color"]',
  );
  if (toggle && toggle.getAttribute("aria-label") !== cell.name) {
    toggle.setAttribute("aria-label", cell.name);
  }
  item.classList.toggle(CONST.CLASSES.ACTIVE, view.isActive);
  // A group row is a grouping, not an item: its name reads one weight
  // heavier than a leaf's, and its sentences call it a layer group.
  item.classList.toggle(CONST.CLASSES.GROUP_ROW, Boolean(cell.isGroup));
  const moreBtn = item.querySelector<HTMLElement>(`.${CONST.CLASSES.MORE_BTN}`);
  if (moreBtn && cell.isGroup) {
    const label = withNoun(ui, "more_tooltip", ROW_NOUN.GROUP);
    moreBtn.title = label;
    moreBtn.setAttribute("aria-label", label);
  }

  const countCol = item.querySelector<HTMLElement>(CONST.SEL.COUNT_COL);
  if (countCol) {
    countCol.classList.toggle(CONST.CLASSES.COUNT_FILTERED, view.isFiltered);
    if (view.isFiltered) {
      // Funnel first, then the compact kept count. innerHTML is the funnel's
      // own module SVG (never a caller string), same as the type column.
      // dom-exempt: module-owned count SVG plus text, no assembled attributes
      const html = `<span class="${CONST.CLASSES.COUNT_FUNNEL}" aria-hidden="true">${view.countIconSvg}</span><span class="${CONST.CLASSES.COUNT_VALUE}">${view.countText}</span>`;
      // A repaint of an unchanged row must not re-parse the markup: every
      // innerHTML write is a structural write in the panel cost baseline.
      if (paintedMarkup.get(countCol) !== html) {
        // dom-exempt: module-owned count SVG plus text, no assembled attributes
        countCol.innerHTML = html;
        paintedMarkup.set(countCol, html);
      }
    } else if (countCol.textContent !== view.countText) {
      countCol.textContent = view.countText;
      // The plain-text write invalidates the markup cache: a later filtered
      // paint with the same html as an older one must still re-render.
      paintedMarkup.delete(countCol);
    }
    // The count cell is label, but its sentence is the filtered fact:
    // mirror the row title so hover/AT read the same numbers. Set the
    // attribute only when it carries text: an empty title attribute would
    // swallow the row title on hover instead of letting it bubble.
    if (view.isFiltered) countCol.title = view.title;
    else countCol.removeAttribute("title");
    countCol.setAttribute("aria-label", view.title);
  }
  if (view.typeSvg) {
    const typeCol = item.querySelector<HTMLElement>(`.${CONST.CLASSES.TYPE_ICON_COL}`);
    if (typeCol) {
      if (paintedMarkup.get(typeCol) !== view.typeSvg) {
        // dom-exempt: static module-owned icon SVG
        typeCol.innerHTML = view.typeSvg;
        paintedMarkup.set(typeCol, view.typeSvg);
      }
      // A group row's icon names the row the way a folder's and a role's
      // do (count · what it is). A leaf row needs no icon title: its row title
      // already carries the same sentence and bubbles to the icon.
      if (cell.isGroup) {
        typeCol.title = countLabelTitle(cell.countText, ui.translate("noun_group"));
      }
    }
  }
  // The label always carries the full layer name: long names are clipped
  // visually and styles can shorten the text, so the title is the one place
  // the whole name is available — no measurement, no lazy hover state. The
  // write/remove rule is shared with updateItemLabel (a rename's write point).
  // The label cell owns both halves of the name: the text the user reads and
  // the resident tooltip that survives clipping. This is the one write point
  // now that the incremental label updater is gone.
  const label = item.querySelector<HTMLElement>(`.${CONST.CLASSES.LAYER_LABEL}`);
  if (label && label.textContent !== cell.name) label.textContent = cell.name;
  setLabelTitle(label, cell.name);
  // Persist the type label so a count-only refresh can rebuild the tooltip
  // without re-running type detection.
  item.setAttribute(CONST.DATA.TITLE, view.typeLabel);
  item.title = view.title;
};

// The tri-state checkbox paint moved to the shared ui/checkbox primitive
// (createCheckbox / setCheckboxState / triStateOf) so a checkbox created by
// LayerControl and one created by any other consumer paint the identical
// checked / indeterminate / aria-checked contract. rowView no longer owns a
// second copy of the rule.

/** Write the role row's count cell — text and tooltip — from the same
 *  `{ total, on }` aggregate the tri-state checkbox paints. A row visual
 *  write, so it lives in the single row-view writer. */
const writeRoleCount = (
  row: Element,
  total: number,
  on: number,
  tooltip?: string,
): void => {
  const countEl = row.querySelector<HTMLElement>(CONST.SEL.COUNT_COL);
  if (!countEl) return;
  const countText = roleCountText(total, on);
  countEl.textContent = countText;
  // A group row that carries no tooltip keeps none: writing an empty title
  // would suppress the row's own tooltip bubbling.
  if (tooltip !== undefined) countEl.setAttribute("title", tooltip);
  // The type cell repeats the count in its sentence ("count · what it is").
  // Refresh only the count half: the label belongs to the render path, so it is
  // read back from the sentence countLabelTitle built instead of restated here.
  const typeEl = row.querySelector<HTMLElement>(`.${CONST.CLASSES.TYPE_ICON_COL}`);
  const sep = typeEl ? typeEl.title.indexOf(" · ") : -1;
  if (typeEl && sep >= 0) typeEl.title = countText + typeEl.title.slice(sep);
};

export {
  applyRowView,
  buildRowCell,
  countLabelTitle,
  countTooltip,
  displayName,
  inZoomRange,
  roleCountText,
  rowView,
  writeRoleCount,
};
export type { RowCell, RowLabels, RowView };
