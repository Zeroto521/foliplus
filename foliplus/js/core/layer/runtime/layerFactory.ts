// core/layer/runtime/layerFactory — standalone createLayers/createCanvas factories.
// Pure logic, no CONFIG / translator dependency. Takes map + PaneManager +
// register/unregister callbacks via dependency injection.
import {
  CANVAS_PANE_PREFIX,
  COLOR_PANE_PREFIX,
  CONTENT_KIND,
  HIDDEN,
  LAYER_KIND,
  PANE_ROLE,
  ROLE,
} from "../const.js";
import type { LayerFilter, LayerFilterModel } from "../model/filterAst.js";
import type { LabelAwareLayer, LayerRecord } from "../model/layer.js";
import { withCanvasLayerAlpha } from "../paint/canvasAlpha.js";
import type { LayerRole } from "../role.js";
import type { LayerRegistry } from "./layerRegistry.js";
import type { PaneManager } from "./pane.js";
import type {
  CreateCanvasApi,
  CreateCanvasOpts,
  CreateColorApi,
  CreateColorOpts,
  CreateLayersApi,
  CreateLayersOpts,
  PaneSpec,
  RegisterLayerOpts,
  StyleApply,
} from "./type.js";
import { zFor } from "./z.js";
import { cancelMapPaneTranslate } from "#core/leaflet/index.js";
import { dom } from "#platform/dom.js";
import { finalize } from "#platform/finalize.js";
import { createLogger } from "#platform/log.js";
import { throttleRaf } from "#platform/throttle.js";
import { LABEL_CLASS } from "#ui/index.js";

/** One entry in `CreateLayersOpts.panes`. The caller names the pane and its
 *  label semantics; the role and draw order come from the entry's position in
 *  the list — the first is the base, everything after it is a `sub`. */
interface CreateLayersPane {
  name: string;
  /** Marks the leaves routed here as labels. See `PaneSpec.isLabel`. */
  isLabel?: boolean;
}

/** Content options for `createSurface` — the discriminated-union branch. */
type SurfaceContentOpts =
  | { kind: "layers"; panes?: CreateLayersPane[] }
  | {
      kind: "canvas";
      className?: string;
      getBounds?: (() => L.LatLngBounds | null) | null;
      source?: string | null;
      updatedAt?: string | number | null;
      meta?: Record<string, string | number> | null;
    }
  | {
      /** A solid-color basemap: no Leaflet layer and no canvas, just a flat
       *  fill written onto the pane the surface owns. Anything the CSS
       *  `background` shorthand accepts. */
      kind: "color";
      color: string;
    }
  | {
      /** Third-party carrier. Shape first, door later: no public
       *  registerDimension / third-party docs in this step. The factory does
       *  not synthesize panes; capability defaults are the honest `none`. */
      kind: "custom";
      custom: unknown;
      layer?: L.Layer | null;
    };

/** Options for `LayerFactory.createSurface`. */
interface CreateSurfaceOpts {
  id: string;
  name?: string;
  iconSvg?: string;
  content: SurfaceContentOpts;
  featureCountProvider?: (() => number) | null;
  styleProvider?: (() => Record<string, unknown>) | null;
  styleApply?: StyleApply | null;
  styleDefaultsProvider?: (() => Record<string, unknown>) | null;
  filterProvider?: (() => LayerFilterModel | null) | null;
  filterSetter?: ((filter: LayerFilter | undefined) => void) | null;
  metaProvider?: (() => Record<string, string | number>) | null;
  /** See {@link RegisterLayerOpts.onOpacity}. */
  onOpacity?: ((opacity: number) => void) | null;
  /** See {@link RegisterLayerOpts.opacityBake}. */
  opacityBake?: "commit" | "redraw";
  /** See {@link RegisterLayerOpts.folder}. */
  folder?: string | null;
}

/** Content handle returned by `createSurface` — the discriminated-union branch. */
type SurfaceContentHandle =
  | {
      kind: "layers";
      mainLayer: L.LayerGroup;
      addLayer: (layer: L.Layer, paneName?: string) => L.Layer;
      removeLayer: (...items: (L.Layer | null | undefined)[]) => void;
      clearLayers: () => void;
    }
  | {
      kind: "canvas";
      canvas: HTMLCanvasElement;
      ctx: CanvasRenderingContext2D | null;
      resize: () => void;
      getSize: () => { width: number; height: number };
      updatePosition: () => void;
      setVisible: (v: boolean) => void;
    }
  | {
      /** The canvas element that paints the fill, inside a dedicated
       *  pane. Full-size viewport canvas, same plumbing as createCanvas:
       *  the pane owns its z in the ladder, the canvas fills it. */
      element: HTMLCanvasElement;
      kind: "color";
      /** The fill currently written onto `element`. */
      color: string;
      setColor: (color: string) => void;
      /** Show or hide the color basemap. Visibility toggles the HIDDEN
       *  class on `element`; the pane itself stays in the DOM so its z
       *  in the ladder is preserved across toggles. */
      setVisible: (v: boolean) => void;
    }
  | {
      /** Third-party carrier handle. Opaque `custom` payload; no synthesized
       *  content API — the owner writes its own paint. */
      kind: "custom";
      custom: unknown;
      layer: L.Layer | null;
    };

/** Return type of `LayerFactory.createSurface`. Discriminated union over the
 *  content kind: every variant answers the public `SurfaceHandle` half
 *  (`register`/`unregister`/`isRegistered`/`bringToFront`/`dispose`), and the
 *  canvas and color variants own a pane, so only they carry a real `dispose`.
 *  The layers and custom variants release no factory-owned resource, so their
 *  `dispose` is the registry half alone (`unregister()`). */
type FactorySurfaceHandle =
  | {
      content: Extract<SurfaceContentHandle, { kind: "layers" }>;
      register: () => void;
      unregister: () => void;
      isRegistered: boolean;
      bringToFront: () => void;
      dispose: () => void;
    }
  | {
      content: Extract<SurfaceContentHandle, { kind: "canvas" }>;
      register: () => void;
      unregister: () => void;
      isRegistered: boolean;
      bringToFront: () => void;
      dispose: () => void;
    }
  | {
      content: Extract<SurfaceContentHandle, { kind: "color" }>;
      register: () => void;
      unregister: () => void;
      isRegistered: boolean;
      bringToFront: () => void;
      dispose: () => void;
    }
  | {
      content: Extract<SurfaceContentHandle, { kind: "custom" }>;
      register: () => void;
      unregister: () => void;
      isRegistered: boolean;
      bringToFront: () => void;
      dispose: () => void;
    };

/** Dependency injection contract for LayerFactory. */
interface LayerFactoryDeps {
  map: L.Map;
  panes: PaneManager;
  registerLayer: (opts: RegisterLayerOpts) => HTMLElement | null;
  unregisterLayer: (id: string) => boolean;
  bringLayerToFront: (id: string) => void;
  /** Live registry, for the registration lease: a surface only ever
   *  unregisters the entry IT registered, and only while that entry is
   *  still the registry's owner. Optional for callers that never see a
   *  registry (tests, the lightweight stub): without it the lease answers
   *  "not owned", which keeps a failed surface from unregistering anything. */
  registry?: () => LayerRegistry;
  /** Drop a registered layer's cached geometry type when its content changes
   *  (add/remove/clear). */
  invalidateType: (id: string) => void;
  /**
   * Optional: notify on runtime layer content changes (add/remove/clear).
   * Lets LayerControl refresh a layer's feature count column live when a
   * third party mutates the layer tree through the createLayers API.
   * NOTE: if a featureCountProvider is supplied, this is skipped — the
   * owning component manages its own counts via emit(LAYER_CONTENT_CHANGED).
   * For them, onDataChange would over-fire on every addLayer (preview layers
   * in MeasureControl alone call addLayer 6-7 times per measurement),
   * causing redundant UI refreshes of an unchanged count. Skip it.
   */
  onDataChange?: (id: string) => void;
  /**
   * The slot a layer occupies once `registerLayer` has placed it — what `zFor`
   * prices. Canvas and color surfaces mount their pane inside `register()` and
   * need its final z before the first paint, so the slot is asked for here
   * rather than assumed. Null when the id never joined a registry (the
   * lightweight LayerApi has no ordering pass either): no slot exists to price.
   */
  slotOf?: (id: string) => { index: number; count: number; role: LayerRole } | null;
}

// core/layer is not a component dir, so CONFIG is unavailable here — the module
// prefixes with its own class name.
const log = createLogger("LayerFactory");

/** The pane a canvas or color surface paints into. `opts.id` is caller input
 *  and this name reaches Leaflet's `createPane` as both an element id and a
 *  CSS class, so it has to satisfy `PANE_NAME_PATTERN` first — the same gate
 *  `PaneSpec.name` and the declared `paneName` pass through. Such a pane
 *  cannot be dropped the way an invalid spec is (the content has to live
 *  somewhere), so disallowed runs collapse to `-` instead: the pane stays
 *  recognisable and the caller's own `id` is left untouched. */
const namedPaneNameFor = (id: string, prefix: string, label: string): string => {
  const raw = String(id);
  const safe = raw.replace(/[^a-zA-Z0-9_-]+/g, "-");
  if (safe !== raw) {
    log.warn(`${label} id normalized for injection safety: "${raw}" -> "${safe}"`);
  }
  return `${prefix}${safe}`;
};

class LayerFactory {
  private deps: LayerFactoryDeps;

  constructor(deps: LayerFactoryDeps) {
    this.deps = deps;
  }

  createLayers(opts: CreateLayersOpts): CreateLayersApi {
    const handle = this.createSurface({
      id: opts.id,
      name: opts.name,
      iconSvg: opts.iconSvg,
      featureCountProvider: opts.featureCountProvider,
      styleProvider: opts.styleProvider,
      styleApply: opts.styleApply,
      styleDefaultsProvider: opts.styleDefaultsProvider,
      filterProvider: opts.filterProvider,
      filterSetter: opts.filterSetter,
      metaProvider: opts.metaProvider,
      folder: opts.folder,
      content: { kind: CONTENT_KIND.LAYERS, panes: opts.panes },
    });
    return {
      mainLayer: handle.content.mainLayer,
      addLayer: handle.content.addLayer,
      removeLayer: handle.content.removeLayer,
      clearLayers: handle.content.clearLayers,
      register: handle.register,
      unregister: handle.unregister,
      get isRegistered() {
        return handle.isRegistered;
      },
      bringToFront: handle.bringToFront,
      dispose: handle.dispose,
    };
  }

  createCanvas(opts: CreateCanvasOpts): CreateCanvasApi {
    const handle = this.createSurface({
      id: opts.id,
      name: opts.name,
      iconSvg: opts.iconSvg,
      featureCountProvider: opts.featureCountProvider,
      styleProvider: opts.styleProvider,
      styleApply: opts.styleApply,
      styleDefaultsProvider: opts.styleDefaultsProvider,
      filterProvider: opts.filterProvider,
      filterSetter: opts.filterSetter,
      onOpacity: opts.onOpacity,
      opacityBake: opts.opacityBake,
      folder: opts.folder,
      content: {
        kind: CONTENT_KIND.CANVAS,
        className: opts.className,
        getBounds: opts.getBounds,
        source: opts.source,
        updatedAt: opts.updatedAt,
        meta: opts.meta,
      },
    });
    return {
      canvas: handle.content.canvas,
      ctx: handle.content.ctx,
      resize: handle.content.resize,
      getSize: handle.content.getSize,
      updatePosition: handle.content.updatePosition,
      register: handle.register,
      unregister: handle.unregister,
      get isRegistered() {
        return handle.isRegistered;
      },
      dispose: handle.dispose,
      bringToFront: handle.bringToFront,
      setVisible: handle.content.setVisible,
    };
  }

  createColor(opts: CreateColorOpts): CreateColorApi {
    const handle = this.createSurface({
      id: opts.id,
      name: opts.name,
      onOpacity: opts.onOpacity,
      opacityBake: opts.opacityBake,
      content: { kind: CONTENT_KIND.COLOR, color: opts.color },
    });
    // register() is called by the caller (LayerControl UI) after setting
    // ui.colorSurface, to avoid a recursive call through applyProjection.
    return {
      canvas: handle.content.element,
      setColor: handle.content.setColor,
      setVisible: handle.content.setVisible,
      register: handle.register,
      unregister: handle.unregister,
      get isRegistered() {
        return handle.isRegistered;
      },
      bringToFront: handle.bringToFront,
      dispose: handle.dispose,
    };
  }

  createSurface(
    opts: CreateSurfaceOpts & { content: { kind: "layers" } },
  ): Extract<FactorySurfaceHandle, { content: { kind: "layers" } }>;
  createSurface(
    opts: CreateSurfaceOpts & { content: { kind: "canvas" } },
  ): Extract<FactorySurfaceHandle, { content: { kind: "canvas" } }>;
  createSurface(
    opts: CreateSurfaceOpts & { content: { kind: "color"; color: string } },
  ): Extract<FactorySurfaceHandle, { content: { kind: "color" } }>;
  createSurface(
    opts: CreateSurfaceOpts & { content: { kind: "custom" } },
  ): Extract<FactorySurfaceHandle, { content: { kind: "custom" } }>;
  createSurface(opts: CreateSurfaceOpts): FactorySurfaceHandle {
    // Unreachable for typed callers (CreateSurfaceOpts.id is required); kept as a
    // guard for untyped JS callers that skip the overload.
    if (opts.content.kind === CONTENT_KIND.CANVAS && !opts.id) {
      throw new Error(log.msg("createCanvas requires an id"));
    }
    if (opts.content.kind === CONTENT_KIND.COLOR && !opts.id) {
      throw new Error(log.msg("color surface requires an id"));
    }

    const { map, panes, registerLayer, unregisterLayer, bringLayerToFront } = this.deps;

    // The exact entry the controller committed, reported through the one-shot
    // sink installed below. It survives a throw from any post-commit step, so
    // the rollback can drop only THIS entry — never whatever now owns the id.
    let committedEntry: LayerRecord | null = null;

    const commonLayerOpts = {
      id: opts.id,
      name: opts.name || opts.id, // eslint-disable-line @typescript-eslint/prefer-nullish-coalescing -- empty name should fall back to id
      iconSvg: opts.iconSvg ?? null,
      featureCountProvider: opts.featureCountProvider ?? null,
      styleProvider: opts.styleProvider ?? null,
      styleApply: opts.styleApply ?? null,
      styleDefaultsProvider: opts.styleDefaultsProvider ?? null,
      filterProvider: opts.filterProvider ?? null,
      filterSetter: opts.filterSetter ?? null,
      metaProvider: opts.metaProvider ?? null,
      onOpacity: opts.onOpacity ?? null,
      opacityBake: opts.opacityBake,
      // The author's folder declaration flows to the registry; the controller
      // seeds the order doc from it on registration (see order/view).
      folder: opts.folder ?? null,
      onCommitted: (entry: LayerRecord) => {
        committedEntry = entry;
      },
    };

    let registered = false;
    // The entry THIS surface registered, taken from the commit token. It is the
    // lease: unregister only ever removes that exact entry, so a failed
    // sibling, or an old owner after a same-id replacement, cannot delete
    // the registry's current owner by bare id. Never read back from the
    // registry — a subscriber can retire this entry and install a same-id
    // replacement inside the registration fan-out, and a read-back would adopt
    // the replacement as this surface's lease.
    let registeredEntry: LayerRecord | null = null;
    // Whether `dispose` already ran: the release half must be idempotent, so
    // the second call is a no-op instead of re-running map/registry teardown.
    let disposed = false;
    let layerOpts: RegisterLayerOpts;
    let registerIdempotent = false;
    // Hook slots, overwritten per surface kind (layers vs canvas) below.
    /* eslint-disable @typescript-eslint/no-empty-function -- hook slots, overwritten per surface kind */
    let preRegister: () => void = () => {};
    let rollbackPreRegister: () => void = () => {};
    let postRegister: () => void = () => {};
    let preUnregister: () => void = () => {};
    /* eslint-enable @typescript-eslint/no-empty-function */
    let shouldUnregister: () => boolean = () => true;
    let content: SurfaceContentHandle;

    const register = () => {
      // registerIdempotent: the layers branch sets it false (register always
      // fires), the canvas branch true (idempotent). The compiler can't narrow
      // a let across the if (content.kind) split, so the check is kept for
      // canvas; layers never takes the return path.
      if (registerIdempotent && registered) return;
      // The registration is not owned until every step succeeded: a throw
      // (the controller's role gate, a notification consumer, pane wiring)
      // leaves `registered` false and the prepared face unmounted, so the
      // next register() retries for real, and unregister() holds no authority
      // to touch the id. `preRegister` and `postRegister` are inside the try
      // on purpose: the whole register is one transaction, and a throw from
      // either end must return the surface to its pre-register state.
      try {
        preRegister();
        registerLayer(layerOpts);
        // Lease first, then prove the entry still owns the id before the
        // post-register step runs. A registration whose id was retired (or
        // replaced by a subscriber mid-notify) returned normally from the
        // controller, so this is the only place that can spot it.
        registeredEntry = committedEntry;
        const registry = this.deps.registry?.();
        if (
          registeredEntry &&
          registry &&
          registry.get?.(opts.id) !== registeredEntry
        ) {
          // Fail closed: the surface does not own the id any more. Unmount the
          // face and report "not registered" (no authority, no id write) so
          // the replacement that now owns the id survives an outer unregister.
          finalize([["rollback-mount", rollbackPreRegister]], failure =>
            log.warn(
              `register fail-closed step "${failure.name}" threw`,
              failure.error,
            ),
          );
          return;
        }
        postRegister();
      } catch (error) {
        // Two compensations are owed: drop the entry the controller committed
        // (it may throw after commit, and postRegister throws after
        // `registerLayer` returned) and unmount the face. The registry could
        // already hold a same-id replacement — a subscriber can swap it
        // mid-notify — so drop only by the commit token's identity.
        finalize(
          [
            [
              "drop-half-registered",
              () => {
                const registry = this.deps.registry?.();
                if (!committedEntry || registry?.get?.(opts.id) !== committedEntry) {
                  return;
                }
                unregisterLayer(opts.id);
              },
            ],
            ["rollback-mount", rollbackPreRegister],
          ],
          failure =>
            log.warn(`register rollback step "${failure.name}" threw`, failure.error),
        );
        throw error;
      }
      registered = true;
    };

    const unregister = () => {
      if (!registered) return;
      // shouldUnregister: the canvas branch pins it to () => true (always
      // unregister), the layers branch evaluates remaining content. The check
      // is kept for layers; canvas never takes the return path.
      if (!shouldUnregister()) return;
      // Stale-owner guard: a same-id replacement now owns the registry entry;
      // this surface's lease has lapsed, and removing by bare id would delete
      // the replacement. The registry stays untouched, but the surface still
      // ends in its terminal state: its registration is over (it can never
      // unregister now) and its face is tidied — otherwise the retired
      // canvas keeps drawing under the replacement's.
      const current = this.deps.registry?.().get?.(opts.id);
      // A lease that was never read back (`registeredEntry` null) is still a
      // lease this surface does NOT hold: fail closed, or a same-id
      // replacement is deleted by bare id exactly when the read-back failed.
      // This also covers the narrow case where `current` is this surface's
      // own entry: without the read-back the factory cannot prove ownership,
      // and re-reading the same registry returns the same answer, so the
      // entry is deliberately left alone. No registry wired (`current`
      // undefined) keeps the lightweight path.
      if (current && current !== registeredEntry) {
        registered = false;
        registeredEntry = null;
        preUnregister();
        return;
      }
      registered = false;
      registeredEntry = null;
      preUnregister();
      unregisterLayer(opts.id);
    };

    const bringToFront = () => bringLayerToFront(opts.id);

    // A canvas or color face paints into its own pane, which is born at register
    // time rather than at createSurface: only once registerLayer has placed the
    // layer does it have a slot, and the pane must carry that slot's z from the
    // moment it exists. Created earlier it would hold Leaflet's default z of
    // 400 — above every basemap — until the ordering pass caught up.
    let facePane: HTMLElement | null = null;
    // Whether the last preRegister() actually appended the face: a refused
    // pane leaves nothing to remove, and the rollback must not dereference
    // the pane to discover that.
    let faceMounted = false;
    /** Mount the face into its pane. Returns whether it actually landed:
     *  `ensurePane` can refuse the name (held by another surface, foreign
     *  content), and the rollback must tell that apart from a mount it owns. */
    const mountFace = (paneName: string, face: HTMLCanvasElement): boolean => {
      const { pane } = panes.ensurePane(paneName, false, opts.id);
      if (!pane) {
        log.warn(`canvas pane "${paneName}" is not acquireable; face not mounted`);
        return false;
      }
      facePane = pane;
      facePane.appendChild(face);
      return true;
    };
    const stampBirthZ = (id: string) => {
      const slot = this.deps.slotOf?.(id);
      if (slot && facePane) facePane.style.zIndex = String(zFor(slot));
    };

    if (opts.content.kind === CONTENT_KIND.LAYERS) {
      const { invalidateType, onDataChange } = this.deps;

      const paneEntries = opts.content.panes ?? [];
      const paneSpecs: PaneSpec[] = paneEntries.map((p, i) => ({
        role: i === 0 ? PANE_ROLE.BASE : PANE_ROLE.SUB,
        order: i,
        name: p.name,
        isLabel: p.isLabel,
      }));
      const paneNames = paneSpecs.map(s => s.name);
      const basePaneName = paneNames[0] ?? null;
      const labelPanes = new Set(paneEntries.filter(p => p.isLabel).map(p => p.name));

      const onDataChangeSkip = Boolean(opts.featureCountProvider);
      const mainLayer = L.layerGroup();
      const subLayers = new Map<string, L.LayerGroup>();
      for (const name of paneNames) {
        const g = L.layerGroup([], { pane: name });
        subLayers.set(name, g);
        mainLayer.addLayer(g);
      }

      const proto = L.LayerGroup?.prototype;
      const origAddLayer = proto
        ? proto.addLayer.bind(mainLayer)
        : mainLayer.addLayer.bind(mainLayer);
      const origRemoveLayer = proto
        ? proto.removeLayer.bind(mainLayer)
        : mainLayer.removeLayer.bind(mainLayer);

      layerOpts = {
        ...commonLayerOpts,
        name: opts.name,
        kind: LAYER_KIND.VECTOR,
        role: ROLE.OVERLAY,
        layer: mainLayer,
        paneName: basePaneName,
        paneSpecs,
      };
      if (paneSpecs.length) panes.registerPaneSpecs(paneSpecs);

      const directCount = (): number => mainLayer.getLayers().length - subLayers.size;
      /** The sub-layer scaffold itself, told apart from direct content in
       *  `clearLayers`: only the direct children are cleared there. */
      const subLayerGroups = new Set<L.Layer>(subLayers.values());

      mainLayer.addLayer = (layer: LabelAwareLayer) => {
        const declared = layer.options.pane;
        const requested =
          declared && paneNames.includes(declared) ? declared : basePaneName;
        if (requested && paneNames.includes(requested)) {
          if (!map.hasLayer(mainLayer)) register();
          panes.pinTree(layer, requested);
          // Write-point membership index: the next leaf of this group
          // attributes to the surface in O(1) instead of a registry scan.
          panes.rememberChildOwnership(layer, mainLayer);
          const target = subLayers.get(requested)!;
          const result = target.addLayer(layer);
          panes.invalidateDiscoveryCache(L.stamp(mainLayer));
          invalidateType(opts.id);
          if (!onDataChangeSkip) onDataChange?.(opts.id);
          return result;
        }
        return origAddLayer(layer);
      };

      mainLayer.removeLayer = (layer: LabelAwareLayer) => {
        // Delete point for `childOwners`: the leaf stops belonging to this
        // group, so its ownership entry goes with it. Deletion at teardown
        // would leave one row per leaf the group has ever held.
        panes.forgetChildOwnership(layer);
        for (const g of subLayers.values()) {
          if (g.hasLayer(layer)) {
            const result = g.removeLayer(layer);
            panes.invalidateDiscoveryCache(L.stamp(mainLayer));
            panes.invalidateDiscoveryCache(L.stamp(layer));
            invalidateType(opts.id);
            if (!onDataChangeSkip) onDataChange?.(opts.id);
            return result;
          }
        }
        return origRemoveLayer(layer);
      };

      mainLayer.clearLayers = () => {
        const hadContent =
          directCount() > 0 ||
          Array.from(subLayers.values()).some(g => g.getLayers().length > 0);
        for (const g of subLayers.values()) g.clearLayers();
        // Direct children (the no-panes route adds through `origAddLayer`) live
        // on `mainLayer` itself, so the sub-layer loop never reaches them.
        // Dropping them through the same primitive that added them keeps the
        // group and the registry consistent: otherwise they stayed in the
        // group while the map dropped it, `directCount() > 0` made `unregister`
        // refuse, and the next visibility projection re-added them.
        for (const child of [...mainLayer.getLayers()]) {
          if (!subLayerGroups.has(child)) origRemoveLayer(child);
        }
        // The bulk delete point: these leaves never pass through `removeLayer`.
        panes.forgetAllChildOwnership(mainLayer);
        if (hadContent) {
          invalidateType(opts.id);
          if (!onDataChangeSkip) onDataChange?.(opts.id);
        }
        if (map.hasLayer(mainLayer)) map.removeLayer(mainLayer);
        unregister();
        return mainLayer;
      };

      const addLayer = (layer: L.Layer, paneName?: string): L.Layer => {
        const target = paneName ?? undefined;
        if (target && paneNames.includes(target)) {
          (layer as LabelAwareLayer).options.pane = target;
          (layer as LabelAwareLayer).isLabel = labelPanes.has(target);
        }
        mainLayer.addLayer(layer as LabelAwareLayer);
        return layer;
      };
      const removeLayer = (...items: Array<L.Layer | null | undefined>) => {
        items.forEach(l => {
          if (l != null) mainLayer.removeLayer(l as LabelAwareLayer);
        });
      };
      const clearLayers = () => {
        mainLayer.clearLayers();
      };

      registerIdempotent = false;
      shouldUnregister = () =>
        !(
          directCount() > 0 ||
          Array.from(subLayers.values()).some(g => g.getLayers().length > 0)
        );
      content = {
        kind: CONTENT_KIND.LAYERS,
        mainLayer,
        addLayer,
        removeLayer,
        clearLayers,
      };

      return {
        content,
        register,
        unregister,
        get isRegistered() {
          return registered;
        },
        bringToFront,
        // `unregister` alone keeps a surface that still holds content (that is
        // the registry rule for layers). Disposal means the handle is over, so
        // it drops the content first — `clearLayers` removes the group from the
        // map and unregisters, leaving nothing for `unregister` to keep alive.
        // Idempotent: the second call finds no content and does not re-register.
        dispose: () => {
          if (disposed) return;
          disposed = true;
          clearLayers();
        },
      };
    }

    if (opts.content.kind === CONTENT_KIND.COLOR) {
      const { color } = opts.content;
      const paneName = namedPaneNameFor(opts.id, COLOR_PANE_PREFIX, "color surface");

      // The face is built detached and mounted into its pane at register time
      // (`preRegister` below): a detached canvas takes sizing and paint exactly
      // like an attached one, so `resize()` runs here and the first mount is
      // already at container size.
      // A canvas face, reused rather than invented: a Leaflet pane has no size
      // of its own, so the fill must live on a child element that is sized to
      // the container and counter-translated against the map's pan, exactly the
      // plumbing `createCanvas` already owns (and `.foliplus-canvas-layer`
      // already styles). Drawing one pixel of it is not "canvas drawing" — it
      // keeps the fourth variant of viewport geometry from being born here.
      const face = dom.el("canvas", {
        class: LABEL_CLASS.CANVAS_LAYER,
      }) as HTMLCanvasElement;
      const ctx = face.getContext("2d");
      if (!ctx) throw new Error(log.msg("color surface requires a 2d context"));

      let fill = color;
      // R11: bake the layer opacity into the single fillRect. CSS opacity on
      // a full-viewport canvas forces a GPU composite buffer; the redraw is
      // one rect, so baking is free and keeps pixels honest. Callers that
      // want a redraw-on-commit pass `onOpacity`; when they do not, the
      // factory supplies `paint` itself so the bake still lands.
      const paint = () => {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, face.width, face.height);
        withCanvasLayerAlpha(ctx, () => {
          ctx.fillStyle = fill;
          ctx.fillRect(0, 0, face.width, face.height);
        });
      };
      const setColor = (next: string) => {
        fill = next;
        paint();
      };

      const resize = () => {
        const container = map.getContainer();
        const dpr = window.devicePixelRatio || 1;
        const w = container.clientWidth;
        const h = container.clientHeight;
        if (face.width !== w * dpr) face.width = w * dpr;
        if (face.height !== h * dpr) face.height = h * dpr;
        face.style.width = `${w}px`;
        face.style.height = `${h}px`;
        paint();
      };
      const updatePosition = () => cancelMapPaneTranslate(face, map);
      resize();
      updatePosition();
      setColor(color);

      const setVisible = (v: boolean) => {
        face.classList.toggle(HIDDEN, !v);
      };

      layerOpts = {
        ...commonLayerOpts,
        kind: LAYER_KIND.SOLID,
        // Default the opacity redraw hook to the face's own paint so a
        // caller that only wants the fill still gets the bake live. Color
        // is a single fillRect — `"commit"` (bake + repaint on the slider
        // itself) is cheaper than keeping a CSS composite layer around.
        onOpacity: commonLayerOpts.onOpacity ?? paint,
        opacityBake: opts.opacityBake ?? "commit",
        role: ROLE.BASE,
        baseInsert: "bottom",
        canvas: face,
        color,
        paneName,
      };

      const onMove = throttleRaf(() => updatePosition());
      // listener-exempt: map move sync is owned by this factory runtime and
      // torn down with the map runtime, never per-call.
      map.on("move", onMove);

      const onResize = () => resize();
      // listener-exempt: map resize sync is owned by this factory runtime and
      // torn down with the map runtime, never per-call.
      map.on("resize", onResize);

      registerIdempotent = true;
      preRegister = () => {
        faceMounted = mountFace(paneName, face);
        resize();
        updatePosition();
        setVisible(true);
      };
      rollbackPreRegister = () => {
        // Undo only a mount that landed: a refused pane leaves `facePane`
        // null or stale, and preRegister may throw after mounting (resize /
        // position), so the two cases cannot be told apart by `facePane`.
        if (faceMounted && facePane?.contains(face)) facePane.removeChild(face);
        faceMounted = false;
        // preRegister turned the face on (and with it the shared pane state
        // the color surface toggles); a failed registration must not leave it
        // visible behind a detached canvas.
        preUnregister();
      };
      postRegister = () => stampBirthZ(opts.id);
      preUnregister = () => setVisible(false);
      shouldUnregister = () => true;
      content = {
        kind: CONTENT_KIND.COLOR,
        element: face,
        get color() {
          return fill;
        },
        setColor,
        setVisible,
      };

      return {
        content,
        register,
        unregister,
        get isRegistered() {
          return registered;
        },
        bringToFront,
        dispose: () => {
          if (disposed) return;
          disposed = true;
          map.off("move", onMove);
          map.off("resize", onResize);
          onMove.cancel();
          // Unconditional, not left to `preUnregister`: a caller that called
          // `setVisible(true)` without registering still left the shared tile
          // panes hidden, and unlike a `hidden` class on this face (which
          // detaches with it) that side effect lives on a pane that outlives
          // this surface.
          setVisible(false);
          unregister();
          face.remove();
          // One retirement path: `releasePane` holds the lease check, so a face
          // whose pane booking was refused deletes nobody else's carrier.
          panes.releasePane(paneName, opts.id, true);
        },
      };
    }

    // Third-party carrier: shape first, door later. No synthesized pane;
    // register the opaque payload and an optional layer. Capability defaults
    // are the honest `none` (see deriveLayerKind / detectCapabilities).
    if (opts.content.kind === CONTENT_KIND.CUSTOM) {
      const custom = opts.content.custom;
      const customLayer = opts.content.layer ?? null;
      layerOpts = {
        ...commonLayerOpts,
        kind: LAYER_KIND.CUSTOM,
        custom,
        layer: customLayer,
      };
      registerIdempotent = true;
      content = { kind: CONTENT_KIND.CUSTOM, custom, layer: customLayer };
      return {
        content,
        register,
        unregister,
        get isRegistered() {
          return registered;
        },
        bringToFront,
        dispose: unregister,
      };
    }

    if (opts.content.kind !== CONTENT_KIND.CANVAS) {
      throw new Error(
        log.msg(
          `unhandled surface kind: ${String((opts.content as { kind: string }).kind)}`,
        ),
      );
    }
    const { className, getBounds, source, updatedAt, meta } = opts.content;

    const paneName = namedPaneNameFor(opts.id, CANVAS_PANE_PREFIX, "createCanvas");

    // Detached until `preRegister` mounts it: the pane is created at register
    // time so it can be priced at its slot from birth (see `mountFace`).
    const canvas = dom.el("canvas", {
      class: LABEL_CLASS.CANVAS_LAYER,
    }) as HTMLCanvasElement;
    if (className) canvas.classList.add(className);

    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error(log.msg("createCanvas requires a 2d context"));

    const resize = () => {
      const container = map.getContainer();
      const dpr = window.devicePixelRatio || 1;
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (canvas.width !== w * dpr) canvas.width = w * dpr;
      if (canvas.height !== h * dpr) canvas.height = h * dpr;
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
    };

    const updatePosition = () => {
      cancelMapPaneTranslate(canvas, map);
    };

    const getSize = () => {
      const container = map.getContainer();
      return { width: container.clientWidth, height: container.clientHeight };
    };

    resize();
    updatePosition();

    layerOpts = {
      ...commonLayerOpts,
      kind: LAYER_KIND.CANVAS,
      role: ROLE.OVERLAY,
      canvas,
      paneName,
      getBounds: getBounds ?? null,
      source: source ?? null,
      updatedAt: updatedAt ?? null,
      meta: meta ?? null,
    };

    const onMove = throttleRaf(() => updatePosition());
    // listener-exempt: map move sync is owned by this factory runtime and
    // torn down with the map runtime, never per-call.
    map.on("move", onMove);

    const onResize = () => resize();
    // listener-exempt: map resize sync is owned by this factory runtime and
    // torn down with the map runtime, never per-call.
    map.on("resize", onResize);

    registerIdempotent = true;
    preRegister = () => {
      faceMounted = mountFace(paneName, canvas);
      resize();
      updatePosition();
      canvas.classList.remove(HIDDEN);
    };
    rollbackPreRegister = () => {
      if (faceMounted && facePane?.contains(canvas)) facePane.removeChild(canvas);
      faceMounted = false;
      canvas.classList.add(HIDDEN);
    };
    postRegister = () => stampBirthZ(opts.id);
    preUnregister = () => {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      canvas.classList.add(HIDDEN);
    };
    shouldUnregister = () => true;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      map.off("move", onMove);
      map.off("resize", onResize);
      onMove.cancel();
      unregister();
      canvas.remove();
      // One retirement path: `releasePane` holds the lease check, so a face
      // whose pane booking was refused deletes nobody else's carrier.
      panes.releasePane(paneName, opts.id, true);
    };
    content = {
      kind: CONTENT_KIND.CANVAS,
      canvas,
      ctx,
      resize,
      getSize,
      updatePosition,
      setVisible: (v: boolean) => {
        canvas.classList.toggle(HIDDEN, !v);
      },
    };

    return {
      content,
      register,
      unregister,
      get isRegistered() {
        return registered;
      },
      bringToFront,
      dispose,
    };
  }
}

export { LayerFactory };
