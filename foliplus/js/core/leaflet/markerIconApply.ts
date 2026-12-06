// core/leaflet/markerIconApply — apply a marker-icon write to a layer's leaves:
// the single `setLeafIcon` call site, the in-place paint fast paths, the replay
// hook registry, and Reset.
//
// Every rebuild flows through `setLeafIcon` so the architecture guard has one
// whitelisted direct `leaf.setIcon` call; a pure colour/opacity write paints the
// already-mounted inner nodes instead of rebuilding the icon element.
import { DEFAULT_GLYPH_PREFIX } from "./glyphSource.js";
import { MARKER_CLASS } from "./markerClassName.js";
import { presetNameOfHex } from "./markerColorPreset.js";
import { authorIcon, captureAuthorIcon, isIconLeaf } from "./markerIconAuthor.js";
import {
  buildDivIconClassIcon,
  buildMarkerIcon,
  buildUrlIcon,
} from "./markerIconBuild.js";
import { readChassisSprite } from "./markerIconChassis.js";
import { walkLeaf } from "#core/layer/runtime/walkLeaf.js";
import { detachMarkerIcons, mountedIconElement } from "#core/leafletAdapter.js";
import { composeColorAlpha, parseColorAlpha } from "#platform/color.js";
import { GLYPH_CLASS } from "#ui/index.js";

/** Whether a leaf's mounted glyph already carries the requested glyph token
 *  under the requested FontAwesome prefix — the condition for a colour /
 *  opacity write to paint the mounted node in place instead of rebuilding the
 *  icon. The caller guarantees the mounted symbol is a `.foliplus-marker-glyph`
 *  (an author's own symbol — no `.foliplus-marker-glyph` — is an honest
 *  degradation, a rebuild would be needed to re-derive). A `null` glyph (a
 *  colour or opacity write that names no glyph) matches whatever is mounted
 *  and falls back to the panel default `circle`, so the write still lands
 *  in place instead of rebuilding an unchanged icon. */
const mountedGlyphMatches = (
  inner: Element,
  glyph: string | null,
  prefix: string,
): boolean => {
  const cls = inner.className;
  const name = glyph ?? "circle";
  const token = name.startsWith("fa-") ? name : `fa-${name}`;
  return cls.includes(token) && cls.includes(prefix);
};

/** Paint the mounted chassis span in place (no icon rebuild). Returns
 *  true when the write was handled in place — the mounted element already
 *  carries a chassis span AND the new paint still wants one (so the
 *  mechanism is preserved: sprite-to-sprite or mask-to-mask, only the offset /
 *  flat colour / opacity change). The span is re-derived fully (clearing
 *  both faces) so a preset-to-custom switch still paints correctly; a span
 *  presence change (custom / alpha<100 to preset at alpha 100, which drops
 *  the span) is NOT paintable in place and returns false so the caller
 *  rebuilds through the single setLeafIcon. */
const paintMountedChassis = (
  el: HTMLElement,
  markerColor: string,
  markerColorOpacity?: number,
): boolean => {
  const chassisPreset = presetNameOfHex(markerColor);
  const opacity = markerColorOpacity ?? 100;
  const wantSpan = chassisPreset === null || opacity < 100;
  const span = el.querySelector(`.${MARKER_CLASS.CHASSIS}`) as HTMLElement | null;
  if (!span || !wantSpan) return false;
  // Re-derive the span's full paint so a preset-to-custom mechanism switch is
  // still a single in-place write (clear both faces, then apply the new one).
  span.style.backgroundImage = "";
  span.style.backgroundPosition = "";
  span.style.maskImage = "";
  span.style.maskPosition = "";
  span.style.backgroundColor = "";
  if (chassisPreset) {
    // The preset keeps the sprite face; the offset is the preset's column.
    const sprite = readChassisSprite(chassisPreset, el);
    if (sprite) {
      span.style.backgroundImage = sprite.url;
      span.style.backgroundPosition = sprite.position;
    }
  } else {
    // The custom hex takes the sprite as a mask (same URL, same offset) and
    // the flat colour as the paint — the baked gradient/stroke are color
    // channels, not alpha, so they are lost (the sprite's physical limit).
    const sprite = readChassisSprite("blue", el);
    // unreachable: the blue sprite is always readable once any span is mounted
    // (the container that produced it painted it from the live stylesheet).
    /* v8 ignore start -- the blue sprite is always readable once any span is
     * mounted: the container that produced the span painted it from the live
     * stylesheet (or an inline background), so a re-paint reads the cached
     * URL. The null arm is a no-body defensive guard, not a state this flow
     * reaches. */
    if (sprite) {
      span.style.maskImage = sprite.url;
      span.style.maskPosition = sprite.position;
    }
    /* v8 ignore stop */
    span.style.backgroundColor = markerColor;
  }
  span.style.opacity = String(opacity / 100);
  return true;
};
/** A per-leaf callback invoked after `setLeafIcon` rebuilds a marker's icon
 *  element. The filter hidden-class projection (controller hidden-state
 *  index) is keyed by leaf identity, but the DOM class lives on the element
 *  identity —
 *  a rebuild swaps the element, so the controller re-applies the class here.
 *  Registered per controller (idempotent, unregistered on destroy) so
 *  multi-map pages each dispatch to their own hidden set. */
type IconReplayHandler = (leaf: L.Layer) => void;

const iconReplayHandlers = new Set<IconReplayHandler>();

/** Register a controller's icon-replay handler. Idempotent: re-registering the
 *  same handler is a no-op; unregister removes it. */
const registerIconReplay = (handler: IconReplayHandler): void => {
  iconReplayHandlers.add(handler);
};

/** Unregister a controller's icon-replay handler. */
const unregisterIconReplay = (handler: IconReplayHandler): void => {
  iconReplayHandlers.delete(handler);
};

/** The single `leaf.setIcon` call site. The architecture guard whitelists
 *  exactly this one direct call; every other icon write in this module either
 *  paints the already-mounted inner nodes in place (a pure colour / opacity
 *  write) or routes through here for a rebuild. */
const setLeafIcon = (leaf: L.Marker, derived: unknown): void => {
  leaf.setIcon(derived as Parameters<L.Marker["setIcon"]>[0]);
  // A rebuilt element starts classless (Leaflet tears down the old one); let
  // each registered controller re-apply its filter hidden-class projection so
  // the DOM class and the leaf-keyed hidden set never drift.
  for (const handler of iconReplayHandlers) handler(leaf);
};
/** Apply the layer's glyph to every marker leaf, capturing each leaf's
 *  author icon on first write. A missing intent is a no-op — a layer the
 *  user never touched keeps exactly what the author declared. */
const applyIconToLeaves = (
  layer: L.Layer,
  glyph: string,
  color?: string,
  opacity?: number,
  prefix?: string,
  source?: { kind: string; value: string },
  iconSize?: number,
): void => {
  walkLeaf(layer, leaf => {
    if (!isIconLeaf(leaf)) return;
    captureAuthorIcon(leaf);
    const author = authorIcon.get(leaf);

    // The three icon sources share this one walk. A URL or an authorized
    // divIcon className is a WHOLE-ICON shape (not a glyph swap inside the
    // author's chassis), so they build their own icon from the author capture
    // (the Reset target) and skip the glyph-derive path entirely. The caller
    // (the panel's applyIconToLayer) reads the intent kind and forwards it as
    // `source`; a glyph intent (or no source) takes the derive path.
    if (source?.kind === "url") {
      setLeafIcon(leaf, buildUrlIcon({ url: source.value, author }));
      return;
    }
    if (source?.kind === "divicon-class") {
      setLeafIcon(
        leaf,
        buildDivIconClassIcon({
          shape: source.value,
          glyph,
          author,
          color,
          opacity,
          prefix,
        }),
      );
      return;
    }

    const derived = buildMarkerIcon({
      author,
      glyph,
      color,
      opacity,
      prefix,
      iconSize,
    });
    setLeafIcon(leaf, derived);
  });
};

/** Apply the user's icon colour (and optional opacity) to every marker
 *  leaf. A pure colour/opacity write paints the already-mounted inner glyph
 *  node IN PLACE (no icon rebuild, no DOM churn, no `setIcon`); a glyph or
 *  prefix change still rebuilds through the single `setLeafIcon`. A missing
 *  intent is a no-op. */
const applyIconColorToLeaves = (
  layer: L.Layer,
  color: string,
  glyph: string | null,
  opacity?: number,
  prefix?: string,
  iconSize?: number,
): void => {
  const panelPrefix = prefix ?? DEFAULT_GLYPH_PREFIX;
  walkLeaf(layer, leaf => {
    if (!isIconLeaf(leaf)) return;
    captureAuthorIcon(leaf);
    const author = authorIcon.get(leaf);

    // A colour/opacity-only write on an already-mounted leaf whose glyph is
    // unchanged paints the node in place — same element reference, no rebuild.
    const el = mountedIconElement(leaf);
    const inner = el?.querySelector(`.${GLYPH_CLASS.SHELL}`) ?? null;
    if (inner && mountedGlyphMatches(inner, glyph, panelPrefix)) {
      // The same compose the derive path uses: a user colour paints at the
      // user's opacity (default 100 = opaque).
      const parsed = parseColorAlpha(color);
      const paint = composeColorAlpha(parsed?.hex ?? color, opacity ?? 100);
      (inner as HTMLElement).style.color = paint;
      return;
    }
    const derived = buildMarkerIcon({
      author,
      glyph: glyph ?? "circle",
      color,
      opacity,
      prefix: panelPrefix,
      iconSize,
    });
    setLeafIcon(leaf, derived);
  });
};

/** Apply the user's chassis colour (and optional opacity) to every marker
 *  leaf. A pure colour/opacity write paints the already-mounted chassis span
 *  IN PLACE (no icon rebuild); a glyph or prefix change still rebuilds
 *  through the single `setLeafIcon`. A missing intent is a no-op. */
const applyMarkerColorToLeaves = (
  layer: L.Layer,
  markerColor: string,
  glyph: string | null,
  color?: string,
  markerColorOpacity?: number,
  iconSize?: number,
): void => {
  walkLeaf(layer, leaf => {
    if (!isIconLeaf(leaf)) return;
    captureAuthorIcon(leaf);
    const author = authorIcon.get(leaf);

    // A colour/opacity-only write on an already-mounted leaf whose chassis
    // span already carries the pin paints the span in place — same element
    // reference, no rebuild. A mechanism change (span dropped by a preset at
    // alpha 100) is not paintable in place and falls through to a rebuild.
    const el = mountedIconElement(leaf);
    if (el && paintMountedChassis(el, markerColor, markerColorOpacity)) {
      return;
    }
    const derived = buildMarkerIcon({
      author,
      glyph: glyph ?? "circle",
      color,
      markerColor,
      markerColorOpacity,
      iconSize,
    });
    setLeafIcon(leaf, derived);
  });
};

/** Reset every marker leaf to the author's icon and drop the capture. The
 *  authored icons come from the WeakMap, never from a re-read — a re-read
 *  would restore the user's own choice, and a layer that never wrote has
 *  nothing to restore anyway. */
const resetIconLeaves = (layer: L.Layer): void => {
  walkLeaf(layer, leaf => {
    if (!isIconLeaf(leaf)) return;
    const captured = authorIcon.get(leaf);
    if (captured !== undefined) {
      // Leaflet's Icon.Default creates an <img> and _createImg REUSES the
      // existing element when the marker already has one. An <img> that
      // carries our glyph would be returned unchanged, so _initIcon sees
      // the glyph element as already attached and never swaps — the glyph would survive
      // Reset. Detach the glyph-laden element first so createIcon(null)
      // builds a fresh author <img> instead of reusing it.
      // The private icon-detach hooks live behind the single
      // Leaflet adapter (core/leafletAdapter.detachMarkerIcons) — this module
      // must not name them.
      detachMarkerIcons(leaf);
      setLeafIcon(leaf, captured);
    }
    authorIcon.delete(leaf);
  });
};

export {
  applyIconColorToLeaves,
  applyIconToLeaves,
  applyMarkerColorToLeaves,
  registerIconReplay,
  resetIconLeaves,
  unregisterIconReplay,
};
