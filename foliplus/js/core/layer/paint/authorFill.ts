// core/layer/paint/authorFill — read the fill an author's source declared, per leaf.
//
// The panel's `fillAuthor` state comes from CONF: Python computes it once at
// render time from the GeoJson features' `__folium_color` property (geopandas
// explore output). This module is the one lazy read left — Reset replays the
// author's per-feature colors, and doing that needs each leaf's value, so the
// walk happens on the user's click rather than being shipped in the payload.
//
// It never writes and never touches the DOM.
import { isArealStyleLeaf } from "../runtime/capabilityProbe.js";
import { walkLeaf } from "../runtime/walkLeaf.js";
import { leafProperties } from "#core/value/index.js";
import { normalizeHexColor } from "#platform/color.js";
import { isString } from "#platform/string.js";

/** folium's per-feature color property. */
const FOLIUM_COLOR_PROP = "__folium_color";

/** One paint, one string: #rgb and #rrggbb, any case. */
const normalizeFillColor = (value: unknown): string | null => {
  if (!isString(value)) return null;
  const raw = value.trim().toLowerCase();
  if (raw === "") return null;
  // normalizeHexColor expands a 3-digit hex and passes every other shape
  // through — the same one-paint rule the rest of the color pipeline uses.
  return normalizeHexColor(raw);
};

/** leaf → author color, or null when the feature carried no color. */
type AuthorFillSnapshot = Map<unknown, string | null>;

/** Read each areal leaf's declarative author color. Empty when the layer is
 *  not explore output (no leaf carries the property). */
const readFeatureFillColors = (layer: unknown): AuthorFillSnapshot => {
  const snapshot: AuthorFillSnapshot = new Map();
  walkLeaf(layer, leaf => {
    if (!isArealStyleLeaf(leaf)) return;
    const props = leafProperties(leaf);
    snapshot.set(leaf, normalizeFillColor(props?.[FOLIUM_COLOR_PROP]));
  });
  return snapshot;
};

export { readFeatureFillColors };
