// core/leaflet/markerIcon/author — the author's own marker-icon facts: the
// per-leaf icon capture, the readback the row and Reset share, and the declared
// glyph/chassis reads.
//
// The authored icon is captured, not cloned. `setIcon` mutates
// `options.icon`, so reading it back after a write would feed the leaf its own
// last write; the author's icon is captured once per leaf on the first write (a
// WeakMap keyed by leaf, so a re-rendering GeoJSON recaptures honestly) and is
// what Reset restores from. A leaf with no explicit icon falls back to
// `L.Icon.Default.prototype` (Leaflet's shared default), so Reset always has a
// target.
import { isGlyphSyntax } from "../glyphSource.js";
import { MARKER_COLOR_PRESET_HEX, markerColorHexOf } from "../markerColorPreset.js";
import { walkLeaf } from "#core/layer/runtime/walkLeaf.js";

/** The leaf probe for the icon axis: a runtime `setIcon` (a marker). Same
 *  guard as the capability probe — a throwing getter answers nothing. */
const isIconLeaf = (leaf: unknown): leaf is L.Marker =>
  typeof (leaf as { setIcon?: unknown }).setIcon === "function";
/** The author's icon per leaf — captured on the layer's first write, and by
 *  reset time the only copy of it (`setIcon` replaces `options.icon` in
 *  place). Keyed by leaf so a tree that replaces its children (a
 *  re-rendering GeoJSON) recaptures honestly. */
const authorIcon = new WeakMap<object, unknown>();

/** Capture a leaf's author icon once. A leaf with no explicit icon falls
 *  back to `L.Icon.Default.prototype` so Reset always has a target. */
const captureAuthorIcon = (leaf: object): void => {
  if (authorIcon.has(leaf)) return;
  const own = (leaf as { options?: { icon?: unknown } }).options?.icon;
  authorIcon.set(leaf, own ?? defaultIconProto());
};

/** The author's icon for a leaf — the CAPTURED one when a write captured
 *  it (setIcon replaces options.icon in place, so after a write the live
 *  icon is the user's derived icon, not the author's), else the leaf's own
 *  live icon (a leaf that never wrote IS its author). The row and reset
 *  both read this, so the row never shows the user's paint as the author's
 *  and reset restores exactly what the row showed. */
const authorIconOf = (leaf: object): unknown =>
  authorIcon.get(leaf) ??
  (leaf as { options?: { icon?: unknown } }).options?.icon ??
  defaultIconProto();

/** The Leaflet default-icon prototype a leaf with no explicit icon falls
 *  back to, or undefined in a Leaflet-free DOM. */
const defaultIconProto = (): unknown => {
  // jsdom always defines the Leaflet global, so the no-L branch is a
  // Leaflet-free-DOM guard, not a state this flow produces.
  // unreachable: this flow always runs with a Leaflet global (jsdom defines
  // it), so the Leaflet-free-DOM arms are guards for a DOM we never reach.
  /* v8 ignore start -- Leaflet-free DOM only: this flow always runs with a
   * Leaflet global and a present Icon.Default.prototype; both arms are
   * guards for a DOM we never reach. */
  if (typeof L === "undefined") return undefined;
  return (
    (L as { Icon?: { Default?: { prototype?: unknown } } }).Icon?.Default?.prototype ??
    undefined
  );
  /* v8 ignore stop */
};

/** The author's own glyph paint for one icon, read in the SAME order the
 *  derive consumes it: the inner <i> inline color (the author's createIcon
 *  output — awesome-markers paints the glyph inline) first, then the declared
 *  iconColor option, then nothing (the caller applies its own default, e.g.
 *  "#ffffff"). `renderedDiv` lets the derive pass the div it already built so
 *  it is not created twice; without it the icon's createIcon is called once.
 *  Empty strings mean "no paint" and fall through, matching the derive's ??
 *  chain. The row and the derive both call this — one read, one order. */
const authorGlyphColorOf = (
  icon: unknown,
  renderedDiv?: HTMLElement | null,
): string | undefined => {
  let div = renderedDiv;
  if (!div) {
    const create = (icon as { createIcon?: unknown })?.createIcon;
    if (typeof create === "function") {
      div = (create as () => HTMLElement).call(icon) as HTMLElement;
    }
  }
  const inner = div ? div.querySelector("i") : null;
  const inline = inner ? (inner as HTMLElement).style.color : "";
  if (inline) return inline;
  const declared = (icon as { options?: { iconColor?: unknown; icon_color?: unknown } })
    ?.options?.iconColor;
  // folium camelizes every option key at render (folium/template.py); the snake spelling is accepted for hand-built Leaflet icons and as a guard if folium ever stops camelizing. CamelCase wins when both are present.
  const snake = (icon as { options?: { icon_color?: unknown } })?.options?.icon_color;
  const paint = declared ?? snake;
  return typeof paint === "string" && paint !== "" ? paint : undefined;
};

/** The author's declared glyph on a layer, with its syntax verdict.
 *  `isValid` is false when the author wrote a name that fails glyph syntax (a
 *  typo — never renderable). The UI keeps the raw `name` either way so a
 *  wrong declaration is surfaced instead of silently reading as "Original". */
type AuthorGlyph = { name: string; isValid: boolean };

/** The author's own glyph name when the layer's marker icon declares one
 *  (awesome-markers/Leaflet put the name in
 *  `leaf.options.icon.options.icon`). Used for the row preview only — the
 *  write semantics are unchanged: an uncovered layer keeps the author icon.
 *  Walks leaves and returns the first DECLARED name: the first syntactically
 *  valid one if any (existing short-circuit), else the first declared name
 *  whatever its syntax, so a typo is never silently dropped. Returns null only
 *  when no leaf declares a string icon name at all. */
const authorGlyphName = (layer: L.Layer): AuthorGlyph | null => {
  let found: AuthorGlyph | null = null;
  let invalid: AuthorGlyph | null = null;
  walkLeaf(layer, leaf => {
    if (found) return;
    if (!isIconLeaf(leaf)) return;
    const own = (leaf as { options?: { icon?: { options?: { icon?: unknown } } } })
      .options?.icon?.options?.icon;
    if (typeof own !== "string" || own.length === 0) return;
    const candidate = { name: own, isValid: isGlyphSyntax(own) };
    if (candidate.isValid) found = candidate;
    else invalid ??= candidate;
  });
  return found ?? invalid;
};

/** The author's FontAwesome family prefix (leaf.options.icon.options.prefix)
 *  for the same first icon leaf authorGlyphName recognizes. The render path
 *  (awesome-markers) paints `prefix + " " + icon`, so the availability probe
 *  must use this prefix — probing the panel's fa-solid family would mismatch
 *  an author who writes `prefix="fa"` (see glyphClassName). Returns null when
 *  the author declares no prefix (callers fall back to the panel family). */
const authorGlyphPrefix = (layer: L.Layer): string | null => {
  let found: string | null = null;
  walkLeaf(layer, leaf => {
    if (found) return;
    if (!isIconLeaf(leaf)) return;
    const own = (leaf as { options?: { icon?: { options?: { prefix?: unknown } } } })
      .options?.icon?.options?.prefix;
    if (typeof own === "string" && own.length > 0) found = own;
  });
  return found;
};

/** The author's own chassis value on the first icon leaf that declares one —
 *  the raw `options.markerColor` (a preset name or a hex), or null. Same walk
 *  the capability gate uses: a nested group is descended, a one-level read is
 *  not. Informational: a layer is one chassis row, the write reaches every leaf. */
const authorMarkerColor = (layer: unknown): string | null => {
  let found: string | null = null;
  walkLeaf(layer, leaf => {
    if (found) return;
    const icon = authorIconOf(leaf);
    if (!icon) return;
    const options = (
      icon as { options?: { markerColor?: unknown; marker_color?: unknown } }
    )?.options;
    // folium camelizes every option key at render (folium/template.py); the snake spelling is accepted for hand-built Leaflet icons and as a guard if folium ever stops camelizing. Same vocabulary fallback as the glyph read.
    const own = options?.markerColor ?? options?.marker_color;
    if (typeof own === "string" && own) found = own;
  });
  return found;
};

/** The author's own chassis as a hex, or null when no leaf declares one (or
 *  the declared value is neither a preset nor a CSS hex). */
const authorMarkerColorHex = (layer: unknown): string | null =>
  markerColorHexOf(authorMarkerColor(layer));

/** The chassis paint when the user has not picked one: the author's own
 *  chassis, else the author-declared `foliplus={"marker_color": ...}` value
 *  (passed in by the control layer, which owns the declaration readers), else
 *  the awesome-markers default blue. One priority chain for the panel row, the
 *  apply path and the paint read — never a second rule set. */
/** The marker body paint: author chassis, else declared marker_color, else the
 *  default blue. `chassis` is the render-side word for the `markerColor`
 *  dimension the control persists; the control-side bridge that adds the
 *  declaration value is `LayerControl/ui/style/markerColor.ts`. */
const resolveChassisPaint = (
  layer: unknown,
  declaredMarkerColor?: string | null,
): string =>
  authorMarkerColorHex(layer) ??
  markerColorHexOf(declaredMarkerColor) ??
  MARKER_COLOR_PRESET_HEX.blue;

export type { AuthorGlyph };
export {
  authorGlyphColorOf,
  authorGlyphName,
  authorGlyphPrefix,
  authorIcon,
  authorIconOf,
  authorMarkerColor,
  authorMarkerColorHex,
  captureAuthorIcon,
  isIconLeaf,
  resolveChassisPaint,
};
