// core/leafletAdapter — the only module that reaches into Leaflet's
// private surface.
//
// Leaflet keeps everything pane hosting needs off its public interface:
//   - pane teardown: `map._panes` / `map._paneRenderers` (no public API);
//   - the per-pane renderer registry: `map._paneRenderers`, which both
//     `getRenderer` and pane teardown have to agree with;
//   - a renderer's root element: `renderer._container`;
//   - a layer's DOM nodes and map back-reference: `layer._icon` / `_path` /
//     `_container` / `_map` / `_image` (runtime state, not API);
//   - a marker's drop shadow: `marker._shadow`;
//   - the hook that re-registers a marker's hit target and drag handles:
//     `layer._initInteraction`;
//   - a tile layer's URL template: `layer._url`, which CRS detection and the
//     export renderer both need and Leaflet exposes nowhere;
//   - a pixel-radius leaf's own state: `layer._radius` / `_mRadius`, which
//     the size row and its capability probe both read and Leaflet exposes
//     nowhere — `_mRadius` is the metre-radius field that keeps `L.Circle`
//     out of a pixel-radius match;
//   - the attribution control's entry table and its redraw hook:
//     `attrCtrl._attributions` / `_update`, read only when Leaflet's public
//     `addAttribution` / `removeAttribution` are missing.
//   - an icon's private image factory and style hook: `icon._createImg` /
//     `_setIconStyles`, which the URL-marker path builds its own <img> with;
//   - a marker's private detach hooks: `marker._removeIcon` / `_removeShadow`;
//   - a popup's private close button: `popup._closeButton`;
//   - a leaf's parent registry and the cluster plugin's level marker:
//     `layer._eventParents` / `layer._topClusterLevel`, which geometry's
//     inherited-feature walk and the kind derivation both read.
//
// Every such reach in foliplus goes through this module and nowhere else, so a
// Leaflet upgrade is a one-file problem instead of a grep across the tree.
// test/js/core/leafletAdapter.test.ts enforces both halves of that: no other
// production module names one of the fields, and this one still does.
//
// Deliberately absent: anything that merely forwards a public call. `getPane`,
// `createPane` and `getPanes` are Leaflet's own API, so callers use them
// directly — a wrapper here would add a hop without removing a private reach.
//
// Every read is probed rather than assumed: a field a future Leaflet stops
// setting yields null (or an empty list), so version drift degrades — a pane
// left in the DOM, a layer that stops taking the interactive cursor — instead
// of throwing out of the middle of a map operation.

/** The private fields this module reads that Leaflet's public types do carry,
 *  once declared: `_icon` / `_path` / `_container` / `_initInteraction` come
 *  from the `Layer` augmentation in type/global.d.ts. The probes take this
 *  rather than `L.Layer`, so the signature says exactly what they touch and a
 *  caller holding a stub can hand one over without an assertion. */
type LeafInternals = {
  _icon?: HTMLElement;
  _path?: SVGElement;
  _container?: HTMLElement;
  _shadow?: HTMLElement;
  _initInteraction?: () => void;
};

/** `_map` is `protected` on Leaflet's `Layer`. Making it public in
 *  type/global.d.ts stops `Marker` from being assignable to `Layer` — which
 *  every `map.eachLayer` consumer in the tree depends on — so the probe below
 *  narrows to the one field it reads instead. */
type LayerWithMap = L.Layer & { _map?: L.Map | null };

/** `_url` is declared on `TileLayer` only, but callers hand over whatever the
 *  map's child registry holds — and they deliberately do not narrow with
 *  `instanceof`, because a registry entry that is not a TileLayer simply has no
 *  URL rather than being a programming error. */
type LayerWithUrl = L.Layer & { _url?: string };

/** The attribution control's two internals, described structurally.
 *
 *  `L.Control.Attribution` cannot be named here as a type: type/global.d.ts
 *  aliases `L.Control` to Leaflet's Control *instance* type, so `L.Control` in a
 *  type position has no `Attribution` member and the label fails. A
 *  structural type also keeps the probe's contract readable — the two fields it
 *  touches and nothing else. */
type AttributionInternals = {
  _attributions: Record<string, number>;
  _update: () => void;
};

/** A layer-tree node. Leaflet's `Map` and `LayerGroup` key children by
 *  `L.stamp` in `_layers` and enumerate them through `eachLayer`. A
 *  non-Leaflet container — a window global, an ad-hoc registry wrapper — carries
 *  `_layers` without being a LayerGroup at all, which is why this is structural
 *  too. */
type LayerTreeNode = {
  _layers?: Record<string, L.Layer>;
  eachLayer?: (fn: (layer: L.Layer) => void) => void;
};

/** The child registry of a layer-tree node, when it has one. */
const internalLayers = (node: LayerTreeNode): Record<string, L.Layer> | undefined =>
  node._layers;

/** Whether a node enumerates children — through Leaflet's `eachLayer`, or
 *  through the `_layers` registry a wrapper exposes instead. */
const isGroupLike = (node: LayerTreeNode): boolean =>
  typeof node.eachLayer === "function" || Boolean(node._layers);

/** Detach a pane and drop it from Leaflet's registries — the one teardown for a
 *  pane this tree owns.
 *
 *  Three things have to go, in this order:
 *    - the renderer, off the map first. `map.removeLayer` is what unbinds its
 *      map listeners (zoom / moveend / viewreset) and detaches the SVG root;
 *      leaving it registered grows that listener set on every add/remove cycle.
 *    - `_paneRenderers`. `getRenderer` re-adds any renderer it finds off the map,
 *      so a stale entry resurrects a dead renderer into a pane that no longer
 *      belongs to it.
 *    - the pane element and `_panes`, or `getPane` keeps returning a detached
 *      node and `createPane` never rebuilds. */
const destroyPane = (map: L.Map, name: string): void => {
  const renderer = map._paneRenderers?.[name];
  if (renderer && map.hasLayer(renderer)) map.removeLayer(renderer);
  if (map._paneRenderers) delete map._paneRenderers[name];
  map.getPane(name)?.remove();
  if (map._panes) delete map._panes[name];
};

/** The SVG renderer a pane's Path layers must be pinned to, created on demand.
 *
 *  Leaflet's `_paneRenderers` is both the lookup and the record: `getRenderer`
 *  hands a Path with no `options.renderer` whatever that registry holds for the
 *  pane, so a renderer missing from it lets Leaflet build a **second** `<svg>`
 *  inside the same pane. Registering ours there is what keeps one pane to one
 *  renderer.
 *
 *  @returns the pane's renderer, or null when it has none and none could be
 *    built (the caller then leaves the layer on Leaflet's default renderer). */
const getRendererFor = (map: L.Map, name: string): L.SVG | null => {
  const existing = map._paneRenderers?.[name];
  if (existing) return existing as L.SVG;
  try {
    const renderer = L.svg({ pane: name });
    renderer.addTo(map);
    if (map._paneRenderers) map._paneRenderers[name] = renderer;
    return renderer;
  } catch {
    return null;
  }
};

/** A renderer's root element — the `<svg>` / `<canvas>` holding its shapes. */
const getRendererContainer = (renderer: LeafInternals | null): HTMLElement | null =>
  renderer?._container ?? null;

/** The map a layer is attached to, or null while it is off the map. */
const layerMap = (layer: L.Layer): L.Map | null => (layer as LayerWithMap)._map ?? null;

/** A tile layer's URL template, or null when the layer carries none.
 *
 *  Callers must not narrow with `instanceof L.TileLayer` first: a registry
 *  holds whatever the map holds, and an entry that is not a tile layer answers
 *  null rather than requiring the caller to know which of its layers paint
 *  tiles. */
const layerUrl = (layer: L.Layer): string | null =>
  (layer as LayerWithUrl)._url ?? null;

/** A marker's icon element, or null. Kept apart from `layerElements` because
 *  `setInteractive` re-runs the marker's own interaction setup for this node and
 *  must skip it in the manual class / hit-target pass. */
const layerIcon = (layer: LeafInternals): HTMLElement | null => layer._icon ?? null;
/** The mounted icon element of a leaf, or null when the leaf is detached
 *  (never added to the map) or the icon element was removed.
 *
 *  Unlike `layerIcon`, this treats a stale `_icon` reference (the element was
 *  removed from the document but the back-reference was not cleared) as
 *  absent, so the incremental paint path rebuilds instead of painting a dead
 *  node. The `instanceof` check is what separates a real element from the
 *  null/undefined a detached or removed marker leaves behind. */
const mountedIconElement = (layer: L.Layer): HTMLElement | null => {
  const el = layer._icon ?? null;
  return el instanceof HTMLElement ? el : null;
};

/** A marker's drop-shadow element, or null — the pin moves it into the
 *  layer's own shadow pane (`PaneManager.pinLateContent`), and a marker
 *  without a shadow (DivIcon) answers null like any non-marker. Kept apart
 *  from `layerElements` for the same reason as `layerIcon`: shadows are not
 *  hit targets, so the interactive passes must not see them. */
const layerShadow = (layer: LeafInternals): HTMLElement | null => layer._shadow ?? null;

/** A layer's Leaflet parent registry — the `_eventParents` record
 *  `FeatureGroup.addLayer` fills via `addEventParent`, or null.
 *
 *  Geometry walks it as a best-effort inherited-feature fallback: a GeoJSON
 *  layer puts a MultiPoint/GeometryCollection feature on the FeatureGroup it
 *  builds, while the child leaves only carry this parent chain. The read lives
 *  here so core/layer/geometry never names the private field; the walk
 *  (cycle/depth guard, `feature` read) stays in geometry, which owns that
 *  algorithm. A future Leaflet that stops keeping `_eventParents` answers
 *  null and the inherited envelope is simply lost — the leaf's own
 *  geometry/capability still decides its family. */
const eventParentsOf = (layer: L.Layer): Record<number, L.Layer> | null =>
  (layer as L.Layer & { _eventParents?: Record<number, L.Layer> })._eventParents ??
  null;

/** Whether a layer carries the MarkerCluster plugin's level marker —
 *  the `_topClusterLevel` private tell, used as the kind-derivation fallback
 *  when the plugin's public `MarkerClusterGroup` constructor is not loaded.
 *  The `instanceof` probe against the public constructor stays with the
 *  caller (capabilityQuery); only this private reach is adapter-owned. */
const hasTopClusterLevel = (layer: L.Layer): boolean =>
  !!(layer as L.Layer & { _topClusterLevel?: unknown })._topClusterLevel;

/** An ImageOverlay's painted <img>, or null. VideoOverlay (an ImageOverlay
 *  subclass) included: Leaflet appends the image to `options.pane` once at
 *  addLayer, and a surface that adopts a declared pane must physically move it
 *  (`PaneManager.pinLateContent`). The `_image` field is the only handle, so
 *  the reach lives here — never in core/runtime — keeping a Leaflet upgrade a
 *  one-file problem. The `typeof` guard keeps a stripped Leaflet mock (no
 *  ImageOverlay) from throwing on `instanceof undefined`, like the GridLayer
 *  probe's `getContainer` check in pane.ts. */
const imageOverlayElementOf = (layer: L.Layer): HTMLElement | null => {
  if (typeof L.ImageOverlay === "undefined") return null;
  if (!(layer instanceof L.ImageOverlay)) return null;
  return (layer as L.ImageOverlay & { _image?: HTMLElement | null })._image ?? null;
};

/** Detach a marker's icon + drop-shadow DOM before `setIcon` swaps them.
 *
 *  `Marker._removeIcon` / `_removeShadow` are Leaflet private methods that
 *  unpin the marker's `<img>` / shadow element and null the `_icon` /
 *  `_shadow` back-references. The icon dimension calls this before restoring
 *  the author's icon: `Icon.Default._createImg` REUSES the existing
 *  `<img>` when the marker already has one, so an element still carrying a
 *  swapped glyph would be returned unchanged and `_initIcon` would see it
 *  already attached — the glyph would survive Reset. Detaching first makes
 *  `createIcon(null)` build a fresh author `<img>`. Missing hooks are a
 *  no-op (a DivIcon or shadowless marker simply has none).
 *
 *  This is the only place foliplus calls `_removeIcon` / `_removeShadow`;
 *  a Leaflet upgrade is a one-file problem here, not a grep across the tree. */
const removeMarkerIcons = (marker: L.Marker): void => {
  const m = marker as L.Marker & {
    _removeIcon?: () => void;
    _removeShadow?: () => void;
  };
  m._removeIcon?.();
  m._removeShadow?.();
};

/** The DOM nodes a leaf draws itself with — marker icon, SVG path, DivOverlay
 *  container. A given layer populates exactly one of them.
 *
 *  `_path` is an `SVGElement`, but every caller treats the result as a generic
 *  element (classList + Leaflet hit targets), which is what the predicate
 *  narrows to. */
const layerElements = (layer: LeafInternals): HTMLElement[] =>
  [layerIcon(layer), layer._path, layer._container].filter(
    (el): el is HTMLElement => !!el,
  );

/** Whether a Path still has its element in the document.
 *
 *  `bringToFront` moves that element inside its parent, so it throws when the
 *  layer was detached between the caller's decision and the call — which the
 *  z-order pass does (it briefly removes layers from the map) and a concurrent
 *  mousemove can still reach. */
const hasAttachedPath = (layer: LeafInternals): boolean => !!layer._path?.parentNode;

/** A node that reports a *pixel* radius through Leaflet's public
 *  `getRadius` / `setRadius` pair. The capability probe and the size write
 *  path share this one type, so a leaf the probe accepts is always a leaf the
 *  writer can write. */
type PixelRadiusLeaf = {
  getRadius: () => number;
  setRadius: (radius: number) => unknown;
};

/** The private state a radius probe reads, described structurally — `_radius`
 *  is the field `setRadius` writes, `_mRadius` is the metre-radius field that
 *  keeps `L.Circle` out. */
type RadiusInternals = {
  getRadius?: unknown;
  setRadius?: unknown;
  _radius?: unknown;
  _mRadius?: unknown;
};

/** Whether a node is a leaf that carries a *pixel* radius — the single
 *  recognition of a radius carrier, shared by the capability probe
 *  (`hasRadiusLeaf`) and the size write path.
 *
 *  Three carrier features, no class check:
 *    - `getRadius` is the reader, and it is shared by `L.CircleMarker` and
 *      `L.Circle`, so it cannot tell them apart;
 *    - `_radius` is the field `setRadius` writes — the pixel radius;
 *    - `_mRadius === undefined` is the discriminator. `L.Circle` *does* end up
 *      with a numeric `_radius`: its `_project` derives a pixel value from the
 *      metre radius as soon as the layer is attached, which is exactly the
 *      moment it shows up in the layer list. Reading `_mRadius` is the only
 *      field that excludes it whether or not the circle is on the map.
 *
 *  `setRadius` is required as well, because the caller writes through it: a
 *  node that could be read but not written would claim a capability it cannot
 *  honour, and a row would render with nothing to write to. */
const isPixelRadiusLeaf = (node: unknown): node is PixelRadiusLeaf => {
  const n = node as RadiusInternals;
  // A third-party or cross-realm leaf can expose throwing getters. This
  // recognizer is shared by the capability probe and the size write path, so
  // the boundary belongs here rather than in one caller: a failed read is
  // evidence of nothing, and the leaf simply carries no pixel radius.
  try {
    return (
      typeof n.getRadius === "function" &&
      typeof n.setRadius === "function" &&
      typeof n._radius === "number" &&
      n._mRadius === undefined
    );
  } catch {
    return false;
  }
};

/** Exported so the size write path (`size.ts`) narrows through the same carrier
 *  contract this module defines, instead of restating it. */
export type { PixelRadiusLeaf };

/** Re-run a marker's own interaction setup: `Marker._initInteraction` re-adds
 *  the icon class, the hit target and the dragging hooks, and early-returns when
 *  the layer is being turned non-interactive.
 *
 *  @returns whether the layer has the hook, so the caller can skip its manual
 *  pass on the icon instead of registering the same target twice. */
const reinitInteraction = (layer: LeafInternals): boolean => {
  const reinit = layer._initInteraction;
  if (typeof reinit !== "function") return false;
  reinit.call(layer);
  return true;
};

/** The attribution control's live entry table, which the caller mutates.
 *
 *  Leaflet's public `addAttribution` / `removeAttribution` are the supported
 *  route and this table is what they write to. It is the only route left when a
 *  build ships without them, which is the only branch that reaches for it — so
 *  an absent table means nothing usable at all and is left to throw, as the
 *  direct read did.
 *
 *  Returned by reference on purpose: the caller deletes and sets entries, the
 *  same way `internalLayers` hands over the map's child registry. */
const attributionEntries = (attrCtrl: AttributionInternals): Record<string, number> =>
  attrCtrl._attributions;

/** Re-run the control's own redraw — the private counterpart of a public-API
 *  edit, which repaints on its own. */
const refreshAttributions = (attrCtrl: AttributionInternals): void =>
  attrCtrl._update();

/** Set the popup close button's `title` (hover tooltip).
 *
 *  Leaflet builds `_closeButton` when `closeButton` is enabled but exposes no
 *  public way to title it. Location markers are the only caller in-tree; they
 *  want a locale-translated hover label on the X. Called after
 *  `bindPopup`/`openPopup` so the popup element exists. Missing button
 *  (closeButton disabled, popup not yet built) is a no-op. */
const setPopupCloseTitle = (popup: L.Popup | undefined | null, title: string): void => {
  const btn = popup?._closeButton;
  if (btn) btn.title = title;
};

/** Bind a map onto a control before a manual `onAdd()`, so `onAdd` sees
 *  `this._map`.
 *
 *  `Control.onAdd` reads `this._map` on entry, but the only public route that
 *  binds it is `addTo()`, which also attaches the returned element to the
 *  map's corner. The caller wants the element back to wrap it in its own DOM,
 *  so it takes `onAdd` off the base and calls it by hand — which needs the
 *  back-reference written first. Not a substitute for `addTo`: this only
 *  primes the field, the caller still owns the element and its attachment.
 *  ScaleControl is the only caller; it builds its own `L.control.scale` and
 *  wraps the result in `.foliplus-scale-wrap`. */
const primeControlMap = (ctrl: L.Control, map: L.Map): void => {
  Reflect.set(ctrl, "_map", map);
};

/** A private method a Leaflet object carries, read structurally. */
type PrivateMethod = (...args: never[]) => unknown;

const isMethod = <fn extends PrivateMethod>(value: unknown): value is fn =>
  typeof value === "function";

/** Read one private method off a Leaflet object, or null when absent.
 *
 *  The single structural probe every private-method reach in this module goes
 *  through: the caller names the field once here, and gets the live function
 *  back with no `this` decision baked in. The thin wrappers below choose the
 *  binding their call site needs — `scaleUpdateFn` needs the raw identity for
 *  `map.off`, while `iconImageFactory` / `applyIconStyles` need a call bound to
 *  the icon. Not exported: control code may not borrow a general private-field
 *  reader, only the named probes below. */
const privateMethod = <fn extends PrivateMethod>(
  host: { readonly [key: string]: unknown },
  key: string,
): fn | null => {
  const candidate = host[key];
  return isMethod<fn>(candidate) ? candidate : null;
};

/** The scale control's parked first update, read off its instance.
 *
 *  `Control.Scale.onAdd` ends with `map.whenReady(this._update, this)`: on a
 *  not-yet-loaded map that parks the first `_update` on the map's `load`
 *  event, and `onRemove` only unbinds `move`/`moveend` — the parked `load`
 *  listener has no public symmetric off with a context argument in older
 *  typings, so the scale instance is the only handle that can name it. The
 *  probe returns the live `_update` function (or null when absent) so the
 *  caller can `map.off("load", fn, ctrl)`. */
type ScaleInternals = { _update?: () => void };

const scaleUpdateFn = (ctrl: ScaleInternals & object): (() => void) | null =>
  privateMethod<() => void>(ctrl, "_update");

/** The private image factory / style hook an `L.Icon` carries, described
 *  structurally — both are Leaflet internals with no public equivalent. */
type IconInternals = {
  _createImg?: unknown;
  _setIconStyles?: unknown;
};

/** The image factory an icon carries privately, bound to the icon — or null
 *  when the hook is absent or is not a function.
 *
 *  `Icon.Default._createImg` reuses an existing image element and applies the
 *  icon's own defaults; handing the caller a bound factory (rather than calling
 *  it here) preserves Leaflet's per-createIcon call timing and reuse behaviour
 *  exactly, while a missing hook degrades to the caller's own fallback instead
 *  of throwing mid-build. */
const iconImageFactory = (
  icon: IconInternals & object,
): (() => HTMLImageElement) | null => {
  const create = privateMethod<() => HTMLImageElement>(icon, "_createImg");
  return create === null ? null : () => create.call(icon);
};

/** Apply an icon's own private styles to a built image element.
 *
 *  `Icon._setIconStyles(img, "icon")` sizes the element and offsets it by the
 *  icon's own geometry. A missing/non-function hook is a no-op: the caller's
 *  plain element then stands unstyled rather than the build throwing. */
const applyIconStyles = (
  icon: IconInternals & object,
  img: HTMLElement,
  name: string,
): void => {
  privateMethod<(el: HTMLElement, name: string) => void>(icon, "_setIconStyles")?.call(
    icon,
    img,
    name,
  );
};

export {
  applyIconStyles,
  attributionEntries,
  destroyPane,
  eventParentsOf,
  getRendererContainer,
  getRendererFor,
  hasAttachedPath,
  hasTopClusterLevel,
  iconImageFactory,
  imageOverlayElementOf,
  internalLayers,
  isGroupLike,
  isPixelRadiusLeaf,
  layerElements,
  layerIcon,
  mountedIconElement,
  layerShadow,
  removeMarkerIcons,
  layerMap,
  layerUrl,
  primeControlMap,
  scaleUpdateFn,
  refreshAttributions,
  reinitInteraction,
  setPopupCloseTitle,
};
