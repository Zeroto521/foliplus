// LayerControl/domain — the domain orchestration layer for LayerControl.
//
// Owns the registry / order / persistence / surface / pane / factory
// coordination that registerLayer, unregisterLayer, deleteLayer, enforceOrder
// and friends need. Extracted from LayerController so the controller can stay
// thin: build store + build view + wire up.
//
// Lives beside LayerController (not in core/layer/) because it depends on
// LayerPersistence and LabelManager — both LayerControl-local.
import { readDeclaredOpacity } from "../declared/index.js";
import type { LabelManager } from "../label/index.js";
import type { LayerPersistence } from "../persistence.js";
import type { LayerIntentStore } from "./layerIntentStore.js";
import { hasLabelField } from "#core/label/index.js";
import {
  type EntrySlotInput,
  HIDDEN,
  INTENT,
  KIND,
  type LayerFactory,
  type LayerInfo,
  type LayerInfoRegistry,
  type LayerMutation,
  LayerSurface,
  NATIVE_PANE_Z_OFFSET,
  PANE_ROLE,
  type PaneManager,
  type PaneSpec,
  ROLE,
  type RegisterLayerOpts,
  type SurfaceIndex,
  type VisibilityFactors,
  entryTopZ,
  findLayer as findLayerUtil,
  labelPaneNameOf,
  paintProjection,
  paintsAtZoom,
  resolvePaintOpacity,
  zForEntry,
} from "#core/layer/index.js";
import { attributionEntries, refreshAttributions } from "#core/leafletAdapter.js";
import { finalizeEach } from "#platform/finalize.js";

/** The pane specs a surface is declared with: the registry entry's own, plus
 *  the label (label) pane when the layer's features expose a labelable
 *  field. This is the one probe behind `capabilities.label` — run on
 *  *every* surface resolution, so a live layer that gained its first
 *  labelable feature flips the declared specs on the next gate / menu /
 *  panel read and `matches` rebuilds the surface (pane and capability with
 *  it) — no reload. Losing the last one flips back the same way.
 *
 *  The spec rides this call's copy, never `layerInfo.paneSpecs`: the
 *  declaration belongs to the surface face (like the fill / stroke probe
 *  results), and a re-registration re-derives it fresh. A spec someone else
 *  already declared is theirs — the probe only appends what is absent and
 *  never removes a foreign declaration. */
const withLabelSpec = (layerInfo: LayerInfo, layer: L.Layer | null): PaneSpec[] => {
  const paneSpecs = layerInfo.paneSpecs ?? [];
  if (paneSpecs.some(spec => spec.role === PANE_ROLE.LABEL)) return paneSpecs;
  if (!layer || !hasLabelField(layer)) return paneSpecs;
  return [
    ...paneSpecs,
    {
      role: PANE_ROLE.LABEL,
      order: paneSpecs.length,
      name: labelPaneNameOf(layerInfo.id),
    },
  ];
};

class LayerOrchestration {
  private map: L.Map;
  private layerRegistry: LayerInfoRegistry;
  private panes: PaneManager;
  private surfaceIndex: SurfaceIndex;
  /** Per-layer intent store — the single source for every user-chosen
   *  dimension (visible / fill / border / opacity / zoomRange / name /
   *  label). Absent key = never touched. Provenance rides the same
   *  `IntentRow` beside the values. Domain-owned because it is the axis on
   *  which registerLayer (hidden → skip `map.addLayer`), deleteLayer (drop
   *  row + clear name), and persistence replay decide — not a view-only
   *  concern.
   *
   *  Backed by a getter so the controller can swap it out (tests do this by
   *  injecting a mock via `manager.intentStore = mock`); the domain never
   *  caches a stale reference. */
  get intentStore(): LayerIntentStore {
    return this.deps.getIntentStore();
  }

  private deps: {
    getIntentStore: () => LayerIntentStore;
  };
  constructor(deps: {
    map: L.Map;
    layerRegistry: LayerInfoRegistry;
    panes: PaneManager;
    factory: LayerFactory;
    persistence: LayerPersistence;
    label: LabelManager;
    surfaceIndex: SurfaceIndex;
    getIntentStore: () => LayerIntentStore;
  }) {
    this.deps = {
      getIntentStore: deps.getIntentStore,
    };
    this.map = deps.map;
    this.layerRegistry = deps.layerRegistry;
    this.panes = deps.panes;
    this.surfaceIndex = deps.surfaceIndex;
  }

  /** Ordered layers (read-only view; always reflects the registry). */
  get layers(): readonly LayerInfo[] {
    return this.layerRegistry.layers;
  }

  findLayer(idOrInfo: string | LayerInfo): L.Layer | null {
    const layerInfo =
      typeof idOrInfo === "string" ? this.layerRegistry.get(idOrInfo) : idOrInfo;
    if (layerInfo?.layer) return layerInfo.layer;
    return findLayerUtil(
      this.map,
      typeof idOrInfo === "string" ? idOrInfo : (layerInfo?.id ?? ""),
    );
  }

  hasUnresolvedLayers(): boolean {
    for (const layerInfo of this.layers) {
      if (layerInfo.layer) continue;
      const kind = layerInfo.kind;
      if (kind === KIND.CANVAS || kind === KIND.SOLID || kind === KIND.CUSTOM) {
        continue;
      }
      return true;
    }
    return false;
  }

  canReorderBetween(fromIdx: number, toIdx: number): boolean {
    return this.layerRegistry.canReorderBetween(fromIdx, toIdx);
  }

  /** Which attribution string belongs to the topmost *painting* base - ''
   *  when none paints. Pure (no Leaflet writes), so it is unit-testable
   *  without mocking the control's private table.
   *
   *  Registry order is list order, and index 0 is the visually topmost layer
   *  (`zFor` prices `count - index`). The first base that is *painting* is
   *  therefore the one whose attribution the user expects. Painting is the
   *  shared paint composition (`paintProjection` over the six factors), not a
   *  local zoom check: a base dragged to opacity 0, or one whose HIDDEN face
   *  is off the map, paints nothing, and its attribution leaves the table with
   *  it - the basemap hatch already judges the same observation, so the two
   *  can no longer disagree on screen.
   */
  desiredAttribution(): string {
    for (
      let i = this.layerRegistry.firstBaseIdx;
      i !== -1 && i < this.layers.length;
      i++
    ) {
      const layerInfo = this.layers[i];
      if (layerInfo.role !== ROLE.BASE) continue;
      const layer = this.findLayer(layerInfo);
      if (!(layer instanceof L.TileLayer) || !layer.options.attribution) continue;
      if (!paintProjection(this.paintFactors(layerInfo, layer))) continue;
      return layer.options.attribution;
    }
    return "";
  }

  /** The paint facts of one layer, gathered from the sources the domain
   *  owns. The three factors that decide the verdict are read from the same
   *  sources the panel reads: container from the map membership and the
   *  HIDDEN face, zoom from the shared `paintsAtZoom` probe, and opacity
   *  through the shared `resolvePaintOpacity` rule - so an author-declared
   *  opacity lands here exactly as it lands in the panel. The intent-facing
   *  factors (`declared` / `filter` / `ancestor`) are ignored by the paint
   *  composition; they stay true because this read answers whether the layer
   *  paints, and the domain carries no panel state to answer them with. Focus
   *  is not read either (the domain has no focus controller): a focused base
   *  still paints at full strength, so the attribution follows its stored
   *  opacity.
   */
  private paintFactors(layerInfo: LayerInfo, layer: L.Layer): VisibilityFactors {
    const intent = this.intentStore.get(layerInfo.id, INTENT.OPACITY);
    const opacity = resolvePaintOpacity({
      focused: false,
      intent: typeof intent === "number" ? intent : undefined,
      declared: () => readDeclaredOpacity(layer, layerInfo.id).declared,
      authorDefault: layerInfo.opacity,
    });
    return {
      declared: true,
      container: this.containerPaints(layerInfo.id, layer),
      zoom: paintsAtZoom(this.map, layer),
      opacity: opacity > 0,
      filter: true,
      ancestor: true,
    };
  }

  /** On the map and not carrying the HIDDEN class on the face its paint
   *  lands in - the layer own container when it has one, else its auto pane.
   *  The same read `visibilityQueryOf` performs; it lives here because the domain
   *  owns the map and no ui handle reaches this class.
   */
  private containerPaints(id: string, layer: L.Layer): boolean {
    if (!this.map.hasLayer(layer)) return false;
    const element =
      (layer as { getContainer?: () => HTMLElement | null }).getContainer?.() ?? null;
    const face = element ?? this.map.getPane(`leaflet-${id}`) ?? null;
    return !(face?.classList.contains(HIDDEN) ?? false);
  }

  /** Syncs the attribution control to show exactly one entry: the topmost
   *  visible base's attribution.
   *
   *  foliplus is the sole writer of the entry table. Leaflet's own
   *  `layeradd` handler increments a per-layer entry on every base tile
   *  layer addition (and decrements on remove), so diffing against a cached
   *  "last value" is unsound under multiple simultaneous base layers: a base
   *  that Leaflet already registered underneath another visible base would
   *  linger in the table and show up in the rendered attribution. Clearing
   *  and rebuilding the table on every sync makes the invariant "exactly one
   *  entry == the topmost visible base's attr" independent of Leaflet's own
   *  bookkeeping order.
   *
   *  `attributionEntries` hands back the live table by reference and
   *  `refreshAttributions` re-runs the control's private redraw — the two are
   *  the sanctioned adapter route around Leaflet's private
   *  `addAttribution` / `removeAttribution` / `_update`. */
  syncAttribution(): void {
    const attrCtrl = this.map.attributionControl;
    if (!attrCtrl) return;
    const topAttr = this.desiredAttribution();
    const entries = attributionEntries(attrCtrl);
    const keys = Object.keys(entries);
    // Already exactly the expected single entry: skip the redraw. `_update()`
    // rewrites the attribution element, and this runs on every ordering pass
    // (register / delete / drag), so an unchanged table must not pay for it.
    // Reading the *live* table (not a private cache) still catches an entry
    // Leaflet's own layeradd added behind our back — that makes the key count
    // wrong and falls through to the rebuild.
    const settled =
      topAttr === ""
        ? keys.length === 0
        : keys.length === 1 && keys[0] === topAttr && entries[topAttr] === 1;
    if (settled) return;
    for (const key of keys) delete entries[key];
    if (topAttr) entries[topAttr] = 1;
    refreshAttributions(attrCtrl);
  }

  /** The surface for a registry entry, built on first use. Registration builds
   *  it explicitly (see registerLayer); this lazy path is for the entries that
   *  never go through `registerLayer` — folium adds its own layers, so the
   *  registry knows them only as unresolved ids and the ordering pass is where
   *  they first get a rendering face. */
  surfaceFor(layerInfo: LayerInfo): LayerSurface {
    const layer = this.findLayer(layerInfo);
    const surfaceFace = {
      id: layerInfo.id,
      layer,
      // The registry is the only place a kind is derived, so forward its answer
      // instead of letting the surface re-probe the tree: without this a
      // declared `kind` (and a `custom` carrier) would be re-derived away from
      // its own declaration on the surface side.
      kind: layerInfo.kind,
      custom: layerInfo.carrier.custom,
      paneName: layerInfo.paneName,
      paneSpecs: withLabelSpec(layerInfo, layer),
      canvas: Boolean(layerInfo.carrier.canvas),
      getBounds: layerInfo.getBounds,
      color: layerInfo.color,
    };
    const existing = this.surfaceIndex.get(layerInfo.id);
    if (existing?.matches(surfaceFace)) return existing;
    if (existing) {
      // The layer object (or its declaration) was replaced. Release the old
      // surface's resources before the new face takes the id: its
      // synthesized base pane and marker-shadow pane would otherwise linger
      // as unowned DOM, and the replacement's claim on its own pane names
      // would collide with a stale claim. The reverse edge goes first so a
      // lookup by the superseded layer cannot answer with a surface nobody
      // paints into anymore.
      if (existing.layer) this.surfaceIndex.deleteByLayer(existing.layer);
      existing.destroy();
    }
    const surface = new LayerSurface(this.panes, surfaceFace);
    // One write books both directions; a same-id replacement drops the old
    // stamp edge as part of the same call.
    this.surfaceIndex.register(surface);
    return surface;
  }

  /** The surface that currently paints a live layer, or null. */
  surfaceForLayer(layer: L.Layer): LayerSurface | null {
    return this.surfaceIndex.getByLayer(layer) ?? null;
  }

  /** Panes a registered layer's content lives in, including the pane its
   *  surface synthesized. Falls back to the names in the layer's own tree for a
   *  layer nobody registered. */
  resolveLayerPanes(layer: L.Layer): string[] {
    const surface = this.surfaceForLayer(layer);
    if (surface?.panes.length) return surface.paneNames;
    return this.panes.getLayerPanes(layer);
  }

  /** Give every layer a surface and reprice its z.
   *
   *  Re-ordering only. Panes are allocated at register time — a canvas or
   *  color face inside `register()`, a layer's tree inside `materialize()` —
   *  and each is priced at its own slot then, so a pane is never seen at
   *  Leaflet's default z. Content that arrived since the last pass is
   *  re-pinned by `materialize()` itself. What is left here is to reprice
   *  after the registry moves (add, delete, drag) and to place the shared
   *  panes around the ladder.
   *
   *  The controller holds the re-entry guard (`isEnforcing`) and the debounce
   *  cancellation; this pass assumes it is safe to run.
   *
   *  @returns the ids that could not be priced, in registry order — empty on a
   *    clean pass. A throwing layer must not strand the layers above it.
   */
  enforceOrder(): string[] {
    const count = this.layers.length;
    const transientCount = this.layerRegistry.transientSize;
    const failed = finalizeEach(
      this.layers,
      (layerInfo, i) =>
        this.priceLayer(layerInfo, { index: i, count, role: layerInfo.role }),
      layerInfo => layerInfo.id,
    );
    // The transient tail extends the same ladder above every ordinary entry
    // (ordinal 0 = topmost). Ordinals are re-read here, not cached: every
    // insertion shifts them, so this pass is their single pricing point.
    const transientFailed = finalizeEach(
      this.layerRegistry.transientItems,
      (layerInfo, ordinal) =>
        this.priceLayer(layerInfo, {
          index: -1,
          count,
          role: layerInfo.role,
          transient: true,
          transientIndex: ordinal,
          transientCount,
        }),
      layerInfo => layerInfo.id,
    );

    // Data panes start at BASE (== Leaflet's markerPane 600). Popup must sit
    // above the highest data pane (NATIVE_PANE_Z_OFFSET.popup), tooltip exactly
    // at topZ (NATIVE_PANE_Z_OFFSET.tooltip), and markers (search/locate pins,
    // ✕, data markers) one step below topZ (NATIVE_PANE_Z_OFFSET.marker) but
    // still above every data pane — otherwise markerPane would hide under
    // overlays. The base comes from the ladder — including the transient tail,
    // so a transient paint never covers Leaflet's native panes.
    const topZ = entryTopZ(count, transientCount);
    const popupPaneEl = this.map.getPane("popupPane");
    if (popupPaneEl) {
      popupPaneEl.style.zIndex = String(topZ + NATIVE_PANE_Z_OFFSET.popup);
    }
    const tooltipPaneEl = this.map.getPane("tooltipPane");
    if (tooltipPaneEl) {
      tooltipPaneEl.style.zIndex = String(topZ + NATIVE_PANE_Z_OFFSET.tooltip);
    }
    const markerPaneEl = this.map.getPane("markerPane");
    if (markerPaneEl) {
      markerPaneEl.style.zIndex = String(topZ + NATIVE_PANE_Z_OFFSET.marker);
    }

    return [...failed, ...transientFailed].map(f => f.item.id);
  }

  /** Price one layer: resolve (or build) its surface, materialize the face and
   *  write its slot's z. Split out so a throw is attributable to exactly one
   *  layer. `slot` is the entry's ladder input — ordinary (`index` into the
   *  ladder) or transient (`-1 - ordinal` above it); the arithmetic lives in
   *  `zForEntry`, never here. */
  private priceLayer(layerInfo: LayerInfo, slot: EntrySlotInput): void {
    const layer = this.findLayer(layerInfo);
    // Base-role layers (tile basemaps + the solid-color basemap) share
    // the 200 ladder, so a color pane interleaves with tile basemaps
    // row-by-row. Overlay-role layers use the 600 ladder; a transient extends
    // the same overlay ladder at its top.
    const z = zForEntry(slot);

    // Callback-only layers (createCanvas / heatmap): no Leaflet layer, but
    // they own a dedicated pane that must still take its place in the stack.
    if (!layer) {
      const surface = this.surfaceFor(layerInfo);
      surface.materialize();
      surface.setZ(z);
      return;
    }

    if (!this.map.hasLayer(layer)) return;

    const surface = this.surfaceFor(layerInfo);
    surface.materialize();
    // One write covers every pane the face owns — including the
    // `role: "label"` label pane, a PaneHandle since the surface
    // materialized it. The ordering pass used to spot-write that pane by
    // name here; `writeZ` prices it through the same `zFor({ paneRole:
    // "label" })` ladder now, so the special case is gone.
    surface.setZ(z);
  }

  /** The domain half of {@link LayerController.registerLayer}: build or update
   *  the registry entry, materialize its rendering face, and decide whether the
   *  layer joins the map on re-entry.
   *
   *  The `hidden` result is the only intent read of the whole registration
   *  entry point — when the user marked the layer hidden it stays off the map
   *  on runtime re-registration, so nothing is silently re-added. A
   *  canvas-only hidden layer (no Leaflet layer) is projected through
   *  `applyIntentState` on the controller side; that carries the hidden intent
   *  through the executor's single write path.
   *
   *  Returns the insertion outcome so the controller can dispatch the right UI
   *  event (new row vs. re-registration) and skip `map.addLayer` when the
   *  intent says so. No UI side effects: events, applyIntentState, persistence
   *  are all controller-owned. */
  registerEntry(
    opts: RegisterLayerOpts,
    hasUi: boolean,
  ): {
    layerInfo: LayerInfo;
    hidden: boolean;
    mutation: Extract<LayerMutation, { kind: "insert" | "replace-content" }>;
  } {
    const existingLi = this.layerRegistry.get(opts.id);

    // Same-layer re-registration is the caller's "this layer changed"
    // signal. `matches()` no longer probes content, so drop the cached audit
    // here — the `materialize()` below then re-pins the tree and re-derives
    // the capability projection (a tree that became migratable again recovers
    // without waiting for a `layeradd`). A replaced layer object rebuilds the
    // surface anyway; the mark on the old surface is harmless.
    if (existingLi) this.surfaceIndex.get(opts.id)?.markContentDirty();
    const layerInfo = this.layerRegistry.createLayerInfo(opts, existingLi, this.map);

    // Same id, new layer object: the old layer is being replaced, not
    // joined. Retire it from the map BEFORE the registry forgets it —
    // otherwise it keeps painting as an unmanageable ghost (no row, no
    // opacity, no focus, no sort can reach it) for as long as the session
    // lives. Same-object re-registration (the "this layer changed" signal)
    // is untouched.
    if (
      existingLi?.layer &&
      opts.layer &&
      existingLi.layer !== opts.layer &&
      this.map.hasLayer(existingLi.layer)
    ) {
      this.map.removeLayer(existingLi.layer);
    }

    if (existingLi) this.layerRegistry.upsert(layerInfo);
    else if (layerInfo.transient) {
      // The transient tail is not the ladder: it has no role placement, no doc
      // node and no saved slot to replay. Ordinal 0 is the newest paint.
      this.layerRegistry.insertTransient(layerInfo);
    } else if (layerInfo.role === ROLE.BASE) {
      const firstBaseIdx = this.layerRegistry.firstBaseIdx;
      const atBottom = opts.baseInsert === "bottom";
      if (firstBaseIdx === -1 || atBottom) {
        this.layerRegistry.insertAt(layerInfo, this.layers.length);
      } else {
        this.layerRegistry.insertAt(layerInfo, firstBaseIdx);
      }
      // The doc placement (controller.presentDeclared) + applyDoc's
      // normalizeGroups re-derives the registry order from the doc; the old
      // savedOrder string[] placement (placeAtSavedSlot / insertOverlayAt) is
      // superseded and does not run here.
    } else {
      // A fresh overlay enters at the top of the overlay role (the old
      // insertOverlayAt prepend); the doc placement + normalizeGroups then
      // re-ranks it by the persisted doc if the user arranged it.
      this.layerRegistry.prepend(layerInfo);
    }

    // Report the committed entry through the factory's one-shot sink HERE, at
    // the registry write point and before anything below can throw. A token
    // that arrives after this point leaves a committed-but-unannounced entry
    // behind when `materialize()` (pane / DOM work) or a later step fails:
    // the factory's rollback drops only the entry it was told about, so the
    // ghost would otherwise stay in the registry with no row and no surface.
    // The controller no longer forwards this — the write point is the only
    // place that knows the entry exists before it can fail.
    opts.onCommitted?.(layerInfo);

    // Give the layer its rendering face and materialize it *before* it joins
    // the map. `options.pane` is read by `map.addLayer` and ignored afterwards,
    // so this is the last moment at which the pane can be decided without
    // moving DOM — which is why the ordering pass no longer has to.
    const surface = this.surfaceFor(layerInfo);
    surface.materialize();
    // materialize() may have written options.pane across the tree, so the
    // cached child-pane list for this layer is stale.
    if (opts.layer) this.panes.invalidateDiscoveryCache(L.stamp(opts.layer));

    // Hidden gate reads the store only when the panel is attached. The store
    // lives on the controller and survives attach, but before attach the
    // intent has not yet been applied to any live layer, so a pre-attach
    // registration takes the map path (a runtime re-registration with a
    // panel still respects the user's hide).
    // A transient entry is never hidden by intent: it has no intent row (no
    // panel, no persistence) and its owner decides when it paints.
    const hidden =
      !layerInfo.transient &&
      hasUi &&
      this.intentStore.get(opts.id, INTENT.VISIBLE) === false;
    // The insertion outcome carries the live position after the whole
    // placement (upsert in place, or insert + saved-slot replay), so no
    // pre-mutation index has to survive the call. A transient's position is
    // its ordinal in the transient ledger, never a ladder index.
    const index = layerInfo.transient
      ? this.layerRegistry.indexOfTransient(layerInfo)
      : this.layerRegistry.indexOf(layerInfo);
    const mutation: Extract<LayerMutation, { kind: "insert" | "replace-content" }> =
      existingLi
        ? { kind: "replace-content", previous: existingLi, entry: layerInfo, index }
        : { kind: "insert", entry: layerInfo, index };
    return { layerInfo, hidden, mutation };
  }

  /** The domain half of {@link LayerController.unregisterLayer}: remove the
   *  registry entry and tear down its rendering face.
   *
   *  Generic teardown only — it never touches persisted user state. A layer
   *  unregistering itself may simply be temporarily empty (HeatmapControl
   *  unregisters its canvas when the data goes empty), and nothing about that
   *  says the user's stored opacity, zoom range, or hidden state is wanted
   *  back at the author default. Erasing stored state is an explicit user
   *  action and has its own entry point: {@link LayerController.deleteLayer}.
   *
   *  The map-level removal (`map.removeLayer` + `clearAllLayers`) stays on the
   *  controller because it walks the Leaflet tree — a UI side effect, not a
   *  domain decision. The registry / surface / pane teardown here is the
   *  bookkeeping half that a re-registration must not have to redo. */
  unregisterEntry(id: string): {
    layerInfo: LayerInfo | null;
    layer: L.Layer | null;
    layerStamp: number | null;
  } {
    const layerInfo = this.layerRegistry.remove(id);
    if (!layerInfo) return { layerInfo: null, layer: null, layerStamp: null };

    const layer = this.findLayer(layerInfo);
    const layerStamp = layer ? L.stamp(layer) : null;
    if (layerStamp !== null) this.panes.invalidateDiscoveryCache(layerStamp);
    // The layer is off the map first (controller side), so the pane teardown
    // never touches a live layer's renderer or path nodes. Only the pane the
    // surface synthesized goes away: a declared pane survives, because
    // re-registering the same id must not have to rebuild it.
    this.surfaceIndex.get(id)?.destroy();
    this.surfaceIndex.delete(id);
    // The surface's own layer may not be the one `findLayer` resolved (a
    // corrupted row); dropping the independently-resolved stamp keeps the
    // teardown complete either way.
    if (layerStamp !== null) this.surfaceIndex.deleteByStamp(layerStamp);
    // Drop child-pane bookkeeping for layers that no longer use them.
    this.panes.sweepChildPanes(this.layers);
    return { layerInfo, layer, layerStamp };
  }

  /** Drop one id's persisted user state (order slot + intent row) without
   *  retiring the layer — the domain half of {@link LayerController.deleteLayer}
   *  and its public `dropPersistedLayerState` counterpart.
   *
   *  `clearName` also drops the name rider, which {@link LayerIntentStore.dropRow}
   *  deliberately leaves (it prunes only override dims + provenance). The
   *  component-clear branch of `deleteLayer` keeps the name (a cleared heatmap
   *  is still the user's heatmap); the regular-branch delete drops it because
   *  the layer is gone for good.
   *
   *  Returns what actually changed so the controller can decide which
   *  persistence writes to schedule — an untuned layer must not rewrite the
   *  whole `layers` map on a delete. No UI side effects: the controller owns
   *  `saveState` / `saveNamesState` / events. */
  deleteEntry(
    id: string,
    opts: { clearName?: boolean } = {},
  ): {
    intentDropped: boolean;
    nameCleared: boolean;
  } {
    // The order slot is the doc node (suppressed on delete, dropped on clear)
    // — the controller owns that and reports orderDropped itself; the old
    // savedOrder string[] prune is gone.
    const intentDropped = this.intentStore.dropRow(id);
    let nameCleared = false;
    if (opts.clearName && this.intentStore.get(id, INTENT.NAME) != null) {
      this.intentStore.clearValue(id, INTENT.NAME);
      nameCleared = true;
    }
    return { intentDropped, nameCleared };
  }
}

export { LayerOrchestration };
