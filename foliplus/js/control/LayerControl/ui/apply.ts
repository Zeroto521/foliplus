// control/LayerControl/ui/apply — diff-driven projection executor for the layer panel
// LayerControl UI — diff-driven projection executor.
//
// `applyProjection(ui, id)` reads the layer's projection from
// `projection.ts`, diffs it against the last projection it wrote to the map
// (`appliedOf(ui, id)`), and calls `dispatchStateOp` only for the dimensions
// that actually moved. The old model — a sweep that re-read the whole
// registry per layer, walked `intents.visible` / `intents.opacity` / `intents.zoomRange`
// by id, and picked per-dimension helpers — is what made the three
// regressions structurally reachable:
//
//   - late-registration replay: the sweep only ran on `applyIntentState`
//     entry; a layer whose stored dimensions arrived after its own
//     registration were only picked up by the id-specified drain, so a
//     missed sweep silently meant a lost opacity / zoom range.
//   - scrambled row lookup: row lookups inside the sweep keyed off
//     positional indices, which the stored-order replay could shift.
//   - a zoom sweep writing over intent (#329): a policy sweep could reach
//     `applyLayerState({visible})` on a stored intent it had not compared
//     against, and — if the row-paint rode the same path — repainted a
//     checkbox the user never touched.
//
// With one writer that diffs against its own last write, the "did we
// already have this" step is structural, not something each caller
// remembers to do.
//
// Naming: "state op" is the shape the carrier dispatcher accepts.
// "Projection" is what the diff compares — intent + policy together, so
// a change on either side produces an op.
import * as CONST from "../const.js";
import { policyOf, projectLayer, visibilityIntentFactOf } from "./projection.js";
import type { LayerUi } from "./surface.js";
import type { SettledOperation } from "#core/event/index.js";
import {
  CAP_TIER,
  HIDDEN,
  type LayerRecord,
  PANE_ROLE,
  type VisibilityCarrier,
  type VisibilityCommit,
  carrierTargetOf,
  changeChannelOf,
  commitVisibility,
  getLayerAlpha,
  setLayerAlpha,
} from "#core/layer/index.js";
import { isFiniteNumber } from "#core/value/index.js";

/** How an opacity change repaints: coalesced on a short debounce, or not at all.
 *  The table is the only source of the strings: the union indexes it and every
 *  construction / compare uses its members. */
const REPAINT_MODE = {
  DEBOUNCE: "debounce",
  NONE: "none",
} as const;

type RepaintMode = (typeof REPAINT_MODE)[keyof typeof REPAINT_MODE];

/** Lazy-cached per-layer read for the multiplier-write family: freeze an
 *  author-declared value on first access, never re-read.
 *
 *  Shared by `authorOpacityBaseOf` and `authorZoomBoundsOf` below. Both
 *  freeze on first write and never re-read (the slider is a multiplier /
 *  bounds overlay on the author's declared value), but their read closures
 *  differ — opacity reads `options.opacity` and defaults to 1, while zoom
 *  bounds also folds in `map.getMinZoom/MaxZoom` and cannot collapse to a
 *  single constant fallback. What they share is the lazy-capture skeleton
 *  itself: one `WeakMap<L.Layer, T>` container, one key (`layer`), one
 *  closure (`read`). Keeping the skeleton in one place makes the two
 *  readers' cache discipline identical, so a new multiplier family adds a
 *  cache + closure, not another copy of the fetch-or-compute dance.
 *
 *  Uses `!== undefined` (not truthy) for the cache-hit test so a valid
 *  zero-valued opacity base is returned, not re-read. A null/undefined
 *  layer (a layer that hasn't materialized yet) writes no cache entry,
 *  so a later call with a live layer starts fresh. */
const memoizeLayer = <T>(
  cache: WeakMap<L.Layer, T>,
  layer: L.Layer | null | undefined,
  read: () => T,
): T => {
  const hit = layer ? cache.get(layer) : undefined;
  if (hit !== undefined) return hit;
  const value = read();
  if (layer) cache.set(layer, value);
  return value;
};

/** Cache the layer's original `options.opacity` so repeated slider drags
 *  don't compound. The base is captured on first write and never re-read;
 *  the slider value is a multiplier over the author's declared default. */
const authorOpacityBase = new WeakMap<L.Layer, number>();

const authorOpacityBaseOf = (layer: L.Layer): number =>
  memoizeLayer(authorOpacityBase, layer, () => {
    // A Leaflet layer always has `options` — PaneManager already walks
    // `options.pane` for every layer before we get here.
    const opts = layer.options as L.LayerOptions & { opacity?: number };
    return typeof opts.opacity === "number" ? opts.opacity : 1;
  });

/** The layer's own author-declared min/max, frozen on first access.
 *
 *  #709 deleted the `zoomRange` state op, so nothing in foliplus writes
 *  `layer.options.minZoom/maxZoom` anymore — the slider commits to the
 *  intent store instead. The freeze survives for persistence-replay safety:
 *  on reload the state replay fires before the panel opens, so a snapshot at
 *  first read sees the pre-replay map state, not a drifted live re-read.
 *
 *  `layer.options.minZoom/maxZoom` fall back to the map's declared values
 *  when the layer declares none — a TileLayer without `options.maxZoom`
 *  means "whatever the map allows", not "Infinity". `map.getMaxZoom()`
 *  returns `Infinity` for a map without a declared max, so that path gets
 *  its own finite fallback: `CONST.AUTHOR_ZOOM_FALLBACK_MAX`. This is a
 *  display-only guard — the values row must not print the literal string
 *  "Infinity" — and is decoupled from the map's actual zoom ceiling, which
 *  Leaflet now derives on its own from layers actually on the map. */
const authorZoomBounds = new WeakMap<L.Layer, [number, number]>();

const finiteOr = (v: number | undefined, fallback: number): number =>
  isFiniteNumber(v) ? v : fallback;

/** Snapshot the layer's declared zoom bounds on first access. Callers must
 *  call this before any write to `options.minZoom/maxZoom`, so the value
 *  is the author's declaration and not our own previous write. */
const authorZoomBoundsOf = (
  ui: LayerUi,
  layer: L.Layer | null | undefined,
): [number, number] =>
  memoizeLayer(authorZoomBounds, layer, () => {
    const opts = (layer?.options ?? {}) as L.LayerOptions & {
      minZoom?: number;
      maxZoom?: number;
    };
    const mapMin = finiteOr(ui.c.map.getMinZoom(), 0);
    const mapMax = finiteOr(ui.c.map.getMaxZoom(), CONST.AUTHOR_ZOOM_FALLBACK_MAX);
    return [finiteOr(opts.minZoom, mapMin), finiteOr(opts.maxZoom, mapMax)];
  });

/** Same lookup keyed by layer id — the panel code has only the id in hand. */
const authorZoomBoundsForLayer = (ui: LayerUi, layerId: string): [number, number] =>
  authorZoomBoundsOf(ui, ui.c.layerRegistry.get(layerId)?.layer);

/** The redraw branch does not clear CSS opacity on the write itself: the drawer
 *  that owns the face reads layerAlpha off the canvas and repaints there,
 *  then drops the CSS so the two carriers never compound. Because a full
 *  repaint can be expensive (see the R11 measurement note in the redraw
 *  branch), a continuous slider drag must not repaint on every input.
 *
 *  So: coalesce repaints with a short debounce. Each new commit within
 *  the window replaces the pending one, so a drag produces many O(1)
 *  CSS writes but a repaint only after the user pauses. Debounce is
 *  chosen over rAF because rAF still fires every frame during a drag
 *  and a 5k-cell heatmap takes 30-320ms to repaint — repainting per
 *  frame would drop frames. Debouncing past a couple of frames keeps
 *  the drag frame-rate clean; the 60ms window is ~3 frames at 60fps,
 *  invisible to the eye but enough to settle a drag. At repaint time
 *  the drawer reads the latest layerAlpha off its canvas (see the
 *  redraw branch and HeatmapManager.redrawHeatmap), so the pixel state
 *  converges to the slider's terminal position — no more waiting
 *  for pan/zoom. */
const OPACITY_REPAINT_DEBOUNCE_MS = 60;
const scheduleOpacityRedraw = (
  ui: LayerUi,
  layerInfo: LayerRecord,
  mode: RepaintMode = REPAINT_MODE.NONE,
): void => {
  if (mode === REPAINT_MODE.NONE) return;
  // The repaint is the panel's timer, named by layer: re-scheduling one layer
  // replaces its pending paint (the primitive releases the previous timer), and
  // the panel's teardown disposes the owner, so a removed panel cannot paint
  // into a canvas it no longer owns.
  ui.timers.timeout(
    `opacity:${layerInfo.id}`,
    () => layerInfo.onOpacity?.(getLayerAlpha(layerInfo.canvas)),
    OPACITY_REPAINT_DEBOUNCE_MS,
  );
};

/** Carrier identity the executor's last write landed on.
 *
 *  The projection's numeric diff is not enough for carriers that can be
 *  replaced underneath the executor: a re-registered canvas element starts
 *  opaque, so the executor's `prev.opacity` can match `next.opacity` while
 *  the DOM in front of it is fresh. The fix is to record which DOM element
 *  we last wrote to, and force a rewrite when the carrier has moved.
 *
 *  The token is opaque to callers: it's just enough identity to say "the
 *  thing I wrote to before is not the thing in front of me now". A
 *  canvas-only layer is one DOM element; a pane carrier is the surface's
 *  own pane set — which, since the label pane is a declared `role:
 *  "label"` PaneSpec, already includes it with no side channel (the
 *  pane exists from surface construction, so there is no late carrier to
 *  splice in). Anything else (native `options.opacity`) is keyed by the
 *  layer's own `options` object, which is the actual write target.
 *
 *  The declaration shape and the token itself live in
 *  `core/layer/carrierTarget`, so the export walk derives its pane set from
 *  the same declaration this writer keys on — one carrier answer, two readers. */
const carrierOf = (ui: LayerUi, layerInfo: LayerRecord): unknown => {
  const surface = ui.c.surfaceFor(layerInfo);
  return carrierTargetOf({
    canvas: layerInfo.canvas,
    layer: layerInfo.layer,
    panes: surface.paneNames,
    opacityTier: surface.capabilities.opacity,
  });
};

/** Whether the executor's last write reached the same carrier as the one
 *  in front of it now. `undefined` at the call site means "no record yet"
 *  — first write always goes through, so the answer is trivially false. */
const sameCarrier = (prev: unknown, curr: unknown): boolean =>
  prev !== undefined && prev === curr;

/** The physical shown-face carrier, read side.
 *
 *  Every layer resolves to exactly one write target per dimension (see
 *  `LayerSurface.capabilities.*`): map membership ("native") for real
 *  L.Layers including MarkerCluster, canvas HIDDEN class ("pane") for
 *  canvas-only surfaces (heatmap / measure / color face), "none" when no
 *  honest write exists (the UI hides the checkbox rather than offering one
 *  that lies). Reading the carrier, not the last value we wrote, is what makes
 *  the commit converge no matter who moved the layer in between.
 *
 *  `null` means "no carrier to read": a native layer whose JS global is not
 *  linked yet, or a canvas-only entry without its canvas. The commit treats it
 *  as "no write", never as "hidden". */
const readCarrierShown = (ui: LayerUi, layerInfo: LayerRecord): boolean | null => {
  const capability = ui.c.surfaceFor(layerInfo).capabilities.visibility;
  if (capability === CAP_TIER.NATIVE) {
    const layer = layerInfo.layer ?? ui.c.findLayer(layerInfo);
    return layer ? ui.c.map.hasLayer(layer) : null;
  }
  if (capability === CAP_TIER.PANE) {
    const canvas = layerInfo.canvas;
    return canvas ? !canvas.classList.contains(HIDDEN) : null;
  }
  return null;
};

/** The physical shown-face carrier, write side. Returns whether the carrier
 *  really changed: `addLayer` on a live layer is a no-op at best and re-orders
 *  the stacking at worst, and a same-value HIDDEN toggle is not a change, so
 *  both arms collapse to one condition. */
const writeCarrierShown = (
  ui: LayerUi,
  layerInfo: LayerRecord,
  isShown: boolean,
): boolean => {
  const capability = ui.c.surfaceFor(layerInfo).capabilities.visibility;
  if (capability === CAP_TIER.NATIVE) {
    const layer = layerInfo.layer ?? ui.c.findLayer(layerInfo);
    if (!layer) return false;
    if (isShown === ui.c.map.hasLayer(layer)) return false;
    if (isShown) ui.c.map.addLayer(layer);
    else ui.c.map.removeLayer(layer);
    return true;
  }
  if (capability === CAP_TIER.PANE) {
    const canvas = layerInfo.canvas;
    if (!canvas) return false;
    const wasHidden = canvas.classList.contains(HIDDEN);
    canvas.classList.toggle(HIDDEN, !isShown);
    return wasHidden === isShown;
  }
  return false;
};

/** The carrier adapter one visibility commit receives. */
const visibilityCarrierOf = (
  ui: LayerUi,
  layerInfo: LayerRecord,
): VisibilityCarrier => ({
  read: () => readCarrierShown(ui, layerInfo),
  write: shown => writeCarrierShown(ui, layerInfo, shown),
});

/** The opacity write pipeline: one value onto its carrier. `undefined` means
 *  "no user value" — a Reset back to the author's default — not "leave the
 *  carrier alone".
 *
 *  Every layer resolves to exactly one opacity target (see
 *  `LayerSurface.capabilities.opacity`): canvas element / own pane / native
 *  setter / "none". The "none" check is the rule that a slider that writes
 *  nothing must not persist.
 */
const dispatchOpacityOp = (
  ui: LayerUi,
  layerInfo: LayerRecord,
  opacity: number | undefined,
  repaintMode: RepaintMode = REPAINT_MODE.NONE,
): void => {
  if (layerInfo.canvas) {
    // R11: layer alpha for self-drawn canvases. Two arms, one helper
    // (`#core/layer/paint/canvasAlpha.js`), switched by `opacityBake`:
    //
    //   "commit"  — bake layerAlpha and redraw on the slider commit.
    //               Cheap for a one-rect color face or a label pass.
    //   "redraw"  — slider commit keeps CSS `opacity` (O(1), live
    //               feedback); the next pan/zoom redraw bakes and drops
    //               the CSS. Default. Heatmap ≥5k takes this branch because
    //               a full hexagon redraw per commit is jank (measured
    //               8ms warm / 30-320ms under load on a stub ctx @5k —
    //               over a 16ms frame; real rasterization is slower).
    //
    // `capabilities.opacity` still reports `"pane"` — the write target is
    // the canvas face. The bake-vs-CSS mechanism tier ("baked"/"redraw")
    // belongs to a separate capabilities concern; `"pane"` stays the honest
    // "we own this face" answer and this comment is what stops it from lying.
    const value = opacity ?? 1;
    // Registry fills `opacityBake` (default "redraw"); treat unset as
    // "redraw" via the else branch so there is no second default to drift.
    const bake = layerInfo.opacityBake;
    setLayerAlpha(layerInfo.canvas, value);
    if (bake === "commit") {
      layerInfo.canvas.style.opacity = "";
      layerInfo.onOpacity?.(value);
    } else {
      // Live CSS branch: the value lands on the canvas face as CSS opacity
      // (O(1) per drag event). We do NOT defer the bake to the next
      // pan/zoom — that would leave canvas pixels showing a stale
      // alpha × the new CSS opacity, i.e. a compounded wrong value,
      // and the drag wouldn't self-correct until the user happened to
      // move the map. Instead we coalesce repaints via a short
      // debounce (see scheduleOpacityRedraw), so a continuous drag
      // runs many CSS writes but repaints only after the user pauses.
      // At repaint time the drawer reads the latest layerAlpha off its
      // canvas and repaints, then clears the CSS so the two never
      // compound.
      layerInfo.canvas.style.opacity = String(value);
      scheduleOpacityRedraw(ui, layerInfo, repaintMode);
    }
    layerInfo.opacity = value;
    return;
  }
  const carrier = ui.c.surfaceFor(layerInfo).capabilities.opacity;
  if (carrier === CAP_TIER.NONE) return; // no honest write exists
  // Snapshot-then-resolve: registry reference wins when populated, the
  // controller's findLayer re-resolves against the live map for a folium
  // layer whose registry reference is still null. Same late-binding
  // defense as the visible-write path above.
  const layer = layerInfo.layer ?? ui.c.findLayer(layerInfo);
  if (!layer) return;
  if (carrier === CAP_TIER.NATIVE) {
    // The layer paints through a setter of its own. `setOpacity`
    // (ImageOverlay) is immediate; `options.opacity` (GridLayer /
    // TileLayer) is honored at the next tile cycle. The slider is a
    // multiplier over the author's declared default, so the base is
    // captured once.
    const opts = layer.options as L.LayerOptions & { opacity?: number };
    const base = authorOpacityBaseOf(layer);
    const target = base * (opacity ?? 1);
    if (typeof (layer as L.ImageOverlay).setOpacity === "function") {
      (layer as L.ImageOverlay).setOpacity(target);
    } else {
      opts.opacity = target;
    }
    layerInfo.opacity = opacity ?? 1;
  } else {
    // One CSS write per pane the surface owns — declared, sub, synthesized,
    // and the marker-shadow pane. Multiplicative over each feature's own
    // style, so a hollow polygon keeps its hole. Written through the pane
    // handle's element (the surface's own DOM), not a `map.getPane` name
    // lookup, and gated through `assertOwnedPane`: a shared pane in
    // `surface.panes` would fade every other layer on the map, which is the
    // failure the gate exists to make impossible.
    //
    // The `role: "label"` label pane is deliberately excluded: its
    // canvas bakes layerAlpha into the label draws (R11). Writing CSS
    // here as well would double-compound. Mixed layers therefore take
    // CSS on the vector data panes and bake on the label canvas — both
    // sides land at the same visual opacity.
    const value = opacity ?? 1;
    const surface = ui.c.surfaceFor(layerInfo);
    for (const pane of surface.panes) {
      if (pane.role === PANE_ROLE.LABEL) continue;
      ui.c.panes.assertOwnedPane(pane.name);
      pane.element.style.opacity = String(value);
    }
    ui.c.label.applyLayerAlpha(layerInfo.id, value);
    layerInfo.opacity = value;
  }
};

/** One layer's last opacity write plus the carrier identity it landed on. Per
 *  UI instance (a WeakMap key), dropped with the UI and by
 *  {@link deleteApplied} on the delete path. The visibility half of the diff is
 *  core-owned now (`commitVisibility` reads the carrier and keeps its own
 *  intent baseline), so it is not duplicated here. */
type AppliedRow = { opacity: number | undefined; carrier: unknown };

const appliedRows = new WeakMap<LayerUi, Map<string, AppliedRow>>();

const appliedOf = (ui: LayerUi): Map<string, AppliedRow> => {
  let rows = appliedRows.get(ui);
  if (!rows) {
    rows = new Map();
    appliedRows.set(ui, rows);
  }
  return rows;
};

/** Delete one layer's last-write record (delete path). */
const deleteApplied = (ui: LayerUi, id: string): void => {
  appliedRows.get(ui)?.delete(id);
  changeChannelOf(ui, ui.events).delete(id);
};

/** Diff one entry's current projection against the last one we wrote, run the
 *  core visibility commit and the opacity write, and return the commit token.
 *
 *  Takes the entry rather than its id so the commit and the entry it was
 *  computed against can never disagree: a sweep stamps its round with the
 *  entries it snapshotted, and a lookup by id inside this pass could resolve a
 *  different instance by the time the round is delivered.
 *
 *  Opacity is independent of visibility and stays UI-local: it has its own
 *  carrier diff here. The shown face is not computed here anymore — the core
 *  command owns intent, authorization, policy, the carrier diff and the write
 *  outcome, so this adapter only supplies the ports.
 *
 *  This pass never emits. It returns an immutable commit and its caller — the
 *  operation layer that owns the user action — announces through
 *  `announceCommits` once every side effect of that operation has landed (row
 *  paint, tri-state count, basemap hatch, attribution). A notify fired
 *  mid-operation would hand a subscriber a partially-updated UI. */
const projectEntry = (
  ui: LayerUi,
  layerInfo: LayerRecord,
  repaintMode: RepaintMode = REPAINT_MODE.NONE,
): VisibilityCommit | null => {
  const id = layerInfo.id;
  // A surface is mandatory for a write target (see `carrierOf` / `dispatchOpacityOp`
  // below) — the same defensive gate `hideOtherLayers` carries against a
  // missing surface. A layer whose surface could not be built (a late-
  // registered entry the ordering pass hasn't stamped yet, or a test
  // fixture that returns `null`) has nothing to write to, so skip it.
  if (!ui.c.surfaceFor(layerInfo)) return null;
  const next = projectLayer(ui, layerInfo);
  const prev = appliedOf(ui).get(id);

  // Carrier identity for this write. A changed carrier forces a rewrite
  // even when the numeric value is unchanged — a re-registered canvas
  // element or a lazily-appearing label pane needs the stored
  // opacity applied to the new DOM, not to whatever the last write hit.
  const carrierKey = carrierOf(ui, layerInfo);

  // Opacity — independent of zoom/focus. Rewritten whenever the carrier
  //    has moved, not just when the value has.
  if (prev?.opacity !== next.opacity || !sameCarrier(prev?.carrier, carrierKey)) {
    dispatchOpacityOp(ui, layerInfo, next.opacity, repaintMode);
  }

  appliedOf(ui).set(id, {
    opacity: next.opacity,
    carrier: carrierKey,
  });

  const result = commitVisibility(layerInfo, {
    intentOf: layerId => visibilityIntentFactOf(ui, layerId),
    authorVisibleOf: layerId => ui.getAuthorVisible(layerId),
    policyOf: () => policyOf(ui, layerInfo),
    carrierOf: () => visibilityCarrierOf(ui, layerInfo),
    change: changeChannelOf(ui, ui.events),
  });
  if (!result.ok) throw result.error;
  return result.commit;
};

/** Project one registered layer. The id-resolving entry point for callers that
 *  hold an id rather than an entry; a sweep goes straight to `projectEntry` so
 *  its stamp and its work stay on the same instance. */
const applyProjection = (
  ui: LayerUi,
  id: string,
  repaintMode: RepaintMode = REPAINT_MODE.NONE,
): VisibilityCommit | null => {
  const layerInfo = ui.c.layerRegistry.get(id);
  return layerInfo ? projectEntry(ui, layerInfo, repaintMode) : null;
};

/** Whether the entry that ran a pass is still the one registered under its id.
 *  A view without a controller has no registry to retire anything against, so
 *  it cannot retire the entry either — that is the "still registered" answer,
 *  not a suppression. */
const entryStillRegistered = (ui: LayerUi, entry: LayerRecord): boolean =>
  !ui.c || ui.c.layerRegistry.get(entry.id) === entry;

/** Announce a round through the core channel. Every commit is attempted even
 *  after one failed, and the first failure is raised once: a consumer that
 *  throws cannot strand the layers behind it, whose state is already committed
 *  and would never announce again on a retry. */
const announceCommits = (ui: LayerUi, commits: readonly VisibilityCommit[]): void => {
  const failure = changeChannelOf(ui, ui.events).announceBatch(commits, entry =>
    entryStillRegistered(ui, entry),
  );
  if (failure) throw failure.error;
};

/** Announce one layer's commit; a null commit is a pass that had nothing to
 *  say. The single-entry counterpart of {@link announceCommits}. */
const announceCommit = (ui: LayerUi, commit: VisibilityCommit | null): void => {
  if (commit) announceCommits(ui, [commit]);
};

/** Announce a batch into a wider operation instead of raising here. The
 *  caller's `SettledOperation` owns the error boundary, so the registration
 *  change (or removal event) behind the projection round is still attempted
 *  when a projection consumer throws. */
const collectCommits = (
  ui: LayerUi,
  commits: readonly VisibilityCommit[],
  operation: SettledOperation,
): void => {
  operation.absorb(
    changeChannelOf(ui, ui.events).announceBatch(commits, entry =>
      entryStillRegistered(ui, entry),
    ),
  );
};

/** Diff every layer's projection. Called on attach, on late
 *  registration (`applyIntentState`), and on zoom-end / focus dismiss.
 *  Idempotent — a changeless call is a no-op because every diff misses.
 *
 *  When the zoom sweep finishes, every layer's `effectiveShown` may have
 *  changed — a basemap that was the sole visible base can drop out of its
 *  stored zoom range. `syncNoBasemap` reconciles the hatch and the role
 *  label from the fresh projection, so the sweep must call it at the end.
 *  Goes through the `ui.syncNoBasemap` delegate to avoid a cross-module
 *  import back into `listPanel/visibility.js` (which already imports
 *  `apply.js` — a direct import here would close the cycle).
 *
 *  Returns only the layers that actually moved, in sweep order — the sweep
 *  is registry order, and an id that has stored dimensions but never
 *  registered is skipped rather than dropped: its record stays in the intent
 *  store and is projected when the component that owns the id registers.
 *  The caller announces through `announceCommits` after its own
 *  reconcile steps, so a batch goes out as one settled round instead of a
 *  mid-sweep spray. */
const applyProjectionAll = (
  ui: LayerUi,
  repaintMode: RepaintMode = REPAINT_MODE.NONE,
): VisibilityCommit[] => {
  const commits: VisibilityCommit[] = [];
  // The registry, snapshotted as entries before the first write: a projection
  // that brings a layer onto the map mid-sweep must not widen the set this
  // pass walks, and a mid-sweep replacement stays out of the round this sweep
  // started so the caller can still tell the two apart at delivery. Each entry
  // is projected *as itself* — the commit and the entry it travels with are the
  // same instance by construction, not by a lookup that happened to agree.
  for (const entry of [...ui.c.layers]) {
    const commit = projectEntry(ui, entry, repaintMode);
    if (commit && (commit.hasWrittenVisible || commit.hasIntentMoved)) {
      commits.push(commit);
    }
  }
  ui.syncNoBasemap();
  return commits;
};

/** A round of commits, in sweep order. */
type VisibilityCommitBatch = readonly VisibilityCommit[];

export type { VisibilityCommit, VisibilityCommitBatch };

export {
  applyProjection,
  applyProjectionAll,
  announceCommits,
  announceCommit,
  collectCommits,
  authorZoomBoundsForLayer,
  deleteApplied,
  REPAINT_MODE,
};
