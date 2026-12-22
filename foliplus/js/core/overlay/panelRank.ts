// core/overlay/panelRank — the one ordered rank table for every floating
// surface. ESC_PRIORITY (overlay registry), PanelSpec.rank (row panels) and
// fold-panel pressPriority all derive from here, so the same concept has one
// ordered source rather than three hand-filled representations.
const PANEL_RANK = {
  EXPORT_CROP: 300,
  FOLD: 400,
  LAYER_STYLE: 500,
  LAYER_ATTRS: 600,
  LAYER_FILTER: 700,
  LAYER_MENU: 800,
  HEATMAP_PICKER: 840,
  BORDER_PICKER: 845,
  LAYER_PICKER: 850,
  LAYER_RENAME: 900,
} as const;

type PanelRankId = keyof typeof PANEL_RANK;

/** Stable overlay id → central rank key. The registry builds ESC_PRIORITY from
 *  this; a new fixed id must be added here or it silently sorts last. */
const RANK_KEY_OF_ID: Readonly<Record<string, PanelRankId>> = {
  // Fold panels of the three map controls all sit in the FOLD band.
  "search.panel": "FOLD",
  "measure.panel": "FOLD",
  "heatmap.panel": "FOLD",
  "export.crop": "EXPORT_CROP",
  "layer.focus": "FOLD",
  "layer.style": "LAYER_STYLE",
  "layer.attrs": "LAYER_ATTRS",
  "layer.filter": "LAYER_FILTER",
  "layer.menu": "LAYER_MENU",
  "heatmap.picker.dropdown": "HEATMAP_PICKER",
  "layer.style.border.picker.dropdown": "BORDER_PICKER",
  "layer.style.picker.dropdown": "LAYER_PICKER",
  "layer.rename": "LAYER_RENAME",
};

/** Rank of a stable overlay id, or -Infinity for a dynamic/unknown id.
 *  Own keys only: a plain object table inherits constructor/toString/__proto__,
 *  and those must read as unknown ids, not as ranks. */
const rankForId = (id: string): number => {
  if (!Object.hasOwn(RANK_KEY_OF_ID, id)) return Number.NEGATIVE_INFINITY;
  return PANEL_RANK[RANK_KEY_OF_ID[id]];
};

/** Rank of a row-panel spec (owner.localId), derived from the same table.
 *  Dynamic picker ids map to their picker rank; a fold panel maps to FOLD. */
const rankForPanel = (owner: string, localId: string): number =>
  rankForId(`${owner}.${localId}`);

export { rankForId, rankForPanel };
