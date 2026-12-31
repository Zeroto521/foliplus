// core/leaflet/markerIcon/apply — apply a marker-icon write to a layer's leaves:
// the single `setLeafIcon` call site, the in-place paint fast paths, the replay
// hook registry, and Reset.
//
// Every rebuild flows through `setLeafIcon` so the architecture guard has one
// whitelisted direct `leaf.setIcon` call; a pure color/opacity write paints the
// already-mounted inner nodes instead of rebuilding the icon element.
import { DEFAULT_GLYPH, DEFAULT_GLYPH_PREFIX } from "../glyphSource.js";
import { MARKER_CLASS } from "../markerClassName.js";
import type { MarkerClass } from "../markerClassName.js";
import { authorIcon, captureAuthorIcon, isIconLeaf } from "./author.js";
import {
  type IconPaintPlan,
  buildDivIconClassIcon,
  buildMarkerIcon,
  buildUrlIcon,
  identityOf,
  planIconPaint,
} from "./build.js";
import { readChassisSprite, spriteBaseOf } from "./chassis.js";
import { walkLeaf } from "#core/layer/runtime/walkLeaf.js";
import { mountedIconElement, removeMarkerIcons } from "#core/leafletAdapter.js";
import { composeColorAlpha, parseColorAlpha } from "#platform/color.js";
import { GLYPH_CLASS } from "#ui/index.js";

/** The mounted icon's paintable nodes, read once from the live element. */
type MountedPaint = {
  /** The inner glyph <i>, or null when the mounted icon carries no foliplus glyph. */
  glyph: Element | null;
  /** The chassis span, or null when the mounted icon paints the library class alone. */
  chassis: Element | null;
  /** The declared-size scale wrapper, or null when the icon sits at its natural box. */
  scale: Element | null;
};

const mountedPaintOf = (el: HTMLElement | null): MountedPaint => ({
  glyph: el?.querySelector(`.${GLYPH_CLASS.SHELL}`) ?? null,
  chassis: el?.querySelector(`.${MARKER_CLASS.CHASSIS satisfies MarkerClass}`) ?? null,
  scale: el?.querySelector(`.${MARKER_CLASS.SCALE_WRAPPER}`) ?? null,
});

/** The one in-place gate. Every structural fact of the plan must already be on
 *  the mounted icon, and nothing may need to disappear:
 *  - glyph matching is by EXACT class token, never a substring (fa-circle is a
 *    prefix of fa-circle-info and would otherwise keep the wrong symbol);
 *  - a declared whole-icon scale is never paintable in place: Leaflet already
 *    sized the box and anchor, so only a rebuild can apply a different size;
 *  - a chassis write needs an existing span: a span-less preset paint lives on
 *    the container class, which only a rebuild re-derives.
 *  A pure glyph-color write ignores the chassis span on purpose - it repaints
 *  the glyph and must preserve the chassis an earlier write mounted. */
const canPaintInPlace = (plan: IconPaintPlan, mounted: MountedPaint): boolean => {
  const identity = identityOf(plan);
  if (!mounted.glyph) return false;
  if (!mounted.glyph.classList.contains(identity.glyphToken)) return false;
  if (!mounted.glyph.classList.contains(identity.glyphPrefix)) return false;
  if (identity.scaleFactor !== 1 || mounted.scale) return false;
  if (plan.chassis && (!identity.span || !mounted.chassis)) return false;
  return true;
};

/** Paint the mounted chassis span in place. The caller has already proved
 *  through canPaintInPlace that the span is the right shape, so this only
 *  re-derives its pixels. Both faces are cleared (including their repeat
 *  mode) before the new one is applied: a preset-to-custom mechanism switch is
 *  still a single in-place write, and it can never leave the previous face's
 *  repeat behind (the build path always sets no-repeat; a leftover
 *  background-repeat on a mask face would tile the sprite). */
const paintMountedChassis = (
  container: HTMLElement,
  span: HTMLElement,
  chassis: NonNullable<IconPaintPlan["chassis"]>,
): void => {
  span.style.backgroundImage = "";
  span.style.backgroundPosition = "";
  span.style.backgroundRepeat = "";
  span.style.backgroundSize = "";
  span.style.maskImage = "";
  span.style.maskPosition = "";
  span.style.maskRepeat = "";
  span.style.maskSize = "";
  span.style.backgroundColor = "";
  if (chassis.preset) {
    // The preset keeps the sprite face; the offset is the preset's column.
    const sprite = readChassisSprite(chassis.preset, container);
    if (sprite) {
      span.style.backgroundImage = sprite.url;
      span.style.backgroundPosition = sprite.position;
      span.style.backgroundRepeat = "no-repeat";
      if (sprite.size) span.style.backgroundSize = sprite.size;
    }
  } else {
    // The custom hex takes the sprite as a mask (same URL, same offset) and
    // the flat color as the paint - the baked gradient/stroke are color
    // channels, not alpha, so they are lost (the sprite's physical limit).
    const sprite = readChassisSprite("blue", container);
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
      span.style.maskRepeat = "no-repeat";
      if (sprite.size) span.style.maskSize = sprite.size;
    }
    /* v8 ignore stop */
    span.style.backgroundColor = chassis.hex;
  }
  span.style.opacity = String(chassis.opacity / 100);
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
 *  paints the already-mounted inner nodes in place (a pure color / opacity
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

/** Apply the user's icon color (and optional opacity) to every marker
 *  leaf. A pure color/opacity write paints the already-mounted inner glyph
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
    const plan = planIconPaint({
      glyph,
      prefix: panelPrefix,
      base: spriteBaseOf(author),
      declaredSize: iconSize,
    });

    // A color/opacity-only write on an already-mounted leaf whose glyph is
    // unchanged paints the node in place — same element reference, no rebuild.
    const mounted = mountedPaintOf(mountedIconElement(leaf));
    if (canPaintInPlace(plan, mounted)) {
      // The same compose the derive path uses: a user color paints at the
      // user's opacity (default 100 = opaque).
      const parsed = parseColorAlpha(color);
      const paint = composeColorAlpha(parsed?.hex ?? color, opacity ?? 100);
      (mounted.glyph as HTMLElement).style.color = paint;
      return;
    }
    const derived = buildMarkerIcon({
      author,
      glyph: glyph ?? DEFAULT_GLYPH,
      color,
      opacity,
      prefix: panelPrefix,
      iconSize,
    });
    setLeafIcon(leaf, derived);
  });
};

/** Apply the user's chassis color (and optional opacity) to every marker
 *  leaf. A pure color/opacity write paints the already-mounted chassis span
 *  IN PLACE (no icon rebuild); a glyph or prefix change still rebuilds
 *  through the single `setLeafIcon`. A missing intent is a no-op.
 *
 *  `prefix` is the FontAwesome family the glyph is painted under, threaded
 *  from the caller exactly like the glyph / icon-color writes thread it. A
 *  chassis write re-derives the WHOLE icon, so omitting the family here would
 *  silently reset a mounted `fa-regular` glyph to the default solid one on the
 *  first chassis edit; the in-place gate and the rebuild must read the same
 *  family or they disagree about what is mounted. */
const applyMarkerColorToLeaves = (
  layer: L.Layer,
  markerColor: string,
  glyph: string | null,
  color?: string,
  markerColorOpacity?: number,
  prefix?: string,
  iconSize?: number,
): void => {
  const panelPrefix = prefix ?? DEFAULT_GLYPH_PREFIX;
  walkLeaf(layer, leaf => {
    if (!isIconLeaf(leaf)) return;
    captureAuthorIcon(leaf);
    const author = authorIcon.get(leaf);
    const plan = planIconPaint({
      glyph,
      prefix: panelPrefix,
      base: spriteBaseOf(author),
      declaredSize: iconSize,
      markerColor,
      markerColorOpacity,
    });

    // A color/opacity-only write on an already-mounted leaf whose chassis
    // span already carries the pin paints the span in place — same element
    // reference, no rebuild. A mechanism change (span dropped by a preset at
    // alpha 100) is not paintable in place and falls through to a rebuild.
    const el = mountedIconElement(leaf);
    const mounted = mountedPaintOf(el);
    if (el && mounted.chassis && plan.chassis && canPaintInPlace(plan, mounted)) {
      paintMountedChassis(el, mounted.chassis as HTMLElement, plan.chassis);
      return;
    }
    const derived = buildMarkerIcon({
      author,
      glyph: glyph ?? DEFAULT_GLYPH,
      color,
      markerColor,
      markerColorOpacity,
      prefix: panelPrefix,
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
      // Leaflet adapter (core/leafletAdapter.removeMarkerIcons) — this module
      // must not name them.
      removeMarkerIcons(leaf);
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
