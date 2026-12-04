// core/layer/LayerInfoRegistry — ordered layer data model (list + id index + read-only view).
// Pure data, no DOM / CONFIG dependency. The LayerController orchestrates mutations.
import { ROLE } from "./const.js";
import {
  FOLDER_NAME_MAX,
  folderNameLength,
  folderNameTooLong,
} from "./model/folderName.js";
import type { LayerInfo, LayerKind } from "./model/layer.js";
import { deriveLayerKind, findLayer } from "./runtime/capabilityQuery.js";
import type { RegisterLayerOpts } from "./runtime/type.js";
import { safeSVG } from "#core/sanitize.js";
import { createLogger } from "#platform/log.js";

// Mutating methods blocked on the read-only view.
const log = createLogger("LayerInfoRegistry");

/** Reject a position the array mutators cannot honour. `max` is inclusive:
 *  `insertAt` may append at `items.length`. Without this
 *  the splice coerces (`"1"`, `2.5`, `NaN`) or writes past the end, and the
 *  ordering backstop would be the thing corrupting the order. */
const assertIndex = (method: string, idx: number, max: number): void => {
  if (!Number.isInteger(idx) || idx < 0 || idx > max) {
    throw new Error(log.msg(`${method}: index ${String(idx)} is outside 0..${max}`));
  }
};

// Mutating methods blocked on the read-only view.
const MUTATING_METHODS = new Set([
  "push",
  "pop",
  "shift",
  "unshift",
  "splice",
  "reverse",
  "sort",
  "fill",
  "copyWithin",
]);
/** Resolve one author's declared folder with the registry's validation rules.
 *  Mirrors Python's normalise_folder: a non-empty string within
 *  FOLDER_NAME_MAX code points passes through, an omitted value (null/undefined)
 *  keeps the previous folder on re-registration, and an illegal value
 *  (non-string, blank or over-long) warns and is treated as undeclared — the
 *  layer stays at the role root rather than hiding in a folder the author
 *  never saw validated. Registration is never blocked. */
const declaredFolderOf = (
  opts: RegisterLayerOpts,
  existingLi?: LayerInfo | null,
): string | null => {
  if (opts.folder == null) {
    return existingLi?.folder ?? null;
  }
  if (typeof opts.folder !== "string" || opts.folder.trim() === "") {
    const shown =
      typeof opts.folder === "string"
        ? JSON.stringify(opts.folder)
        : typeof opts.folder;
    log.warn(
      `layer ${JSON.stringify(opts.id ?? "<unknown>")} declares folder as ${shown}; expected a non-empty string - ignored`,
    );
    return null;
  }
  // Judged on the normalised name by the one shared predicate the panel's
  // create and rename paths ask as well, so the cap is guarded at every
  // entry rather than only this one.
  if (folderNameTooLong(opts.folder)) {
    log.warn(
      `layer ${JSON.stringify(opts.id ?? "<unknown>")} declares folder at ${folderNameLength(opts.folder)} code points; expected at most ${FOLDER_NAME_MAX} - ignored`,
    );
    return null;
  }
  // The author's spelling is returned untouched: the cap above is judged on
  // the normalised length, but this reader never rewrites the string. That
  // is a pre-existing asymmetry with Python - normalise_folder returns the
  // normalised name, so a CONF arriving from Python is already trimmed and
  // the raw spelling survives only when an author calls the JS API directly.
  // Display converges either way: folderDisplayName trims, and
  // normalizeFolderName owns the identity key.
  return opts.folder;
};

/** Derive `kind` at the registration edge — the single place in the codebase
 *  where a layer's kind is derived. `LayerController.surfaceFor` forwards the
 *  result to `LayerSurface`, which never re-derives it, so the registry and
 *  the surface cannot disagree about what a layer is. */
const kindFor = (opts: RegisterLayerOpts, layer: L.Layer | null): LayerKind =>
  deriveLayerKind({
    kind: opts.kind,
    color: opts.color,
    custom: opts.custom,
    canvas: Boolean(opts.canvas),
    layer,
  });

/** Build the carrier projection — the single write entry for where a layer's
 *  paint lives. `carrier` and the flat `layer` / `canvas` / `color` fields are
 *  stamped together here and never touched again, so the flat fields are read-only
 *  snapshots of this projection rather than a second, driftable source. Explicit
 *  no-carrier shapes (canvas-only / color / custom) fill the matching slot;
 *  `layer` stays null when there is no Leaflet layer. */
const carrierFor = (
  layer: L.Layer | null,
  canvas: HTMLCanvasElement | null,
  color: string | null,
  custom: unknown,
): LayerInfo["carrier"] => ({
  layer,
  canvas,
  element: color != null ? canvas : null,
  custom,
});

/**
 * Ordered layer info list with O(1) id index.
 *
 * **Two ledgers, one id map.** `items` is the ordered ladder every panel /
 * view / resolve reader walks; `transientItems` is the paint-only tail
 * (newest first) that shares `byId` so `get`/`has` answer for both. The
 * transient ledger is written through `insertTransient` / `remove` only —
 * never through the ladder mutators (`insertAt` / `prepend` / `replace`).
 *
 * **Public API (read-only, safe for external callers):**
 *   `size` / `at(i)` / `get(id)` / `has(id)` / `indexOfId(id)` / `firstBaseIdx`
 *   `transientSize` / `indexOfTransient(info)`
 *
 * **Internal (Manager only, not for external use):**
 *   `createLayerInfo` / `upsert` / `prepend` / `insertAt` / `remove`
 *   `moveToFront` / `replace` / `clear` / `normalizeGroups`
 *   `canReorderBetween` / `refreshFirstBaseIdx`
 *   `items` / `byId` / `view` / `layers`
 *
 * External callers must use the Manager API for mutations:
 *   `api.registerLayer({...})`   — insert/update
 *   `api.unregisterLayer(id)`    — remove
 *   `api.bringLayerToFront(id)`  — reorder
 */
class LayerInfoRegistry {
  /** Ordered entries. Direct mutation is unsupported: it desynchronizes
   *  `byId` and the id → position map. Go through the methods below; a
   *  caller that injects corruption must run a structural method (or
   *  `upsert`) before trusting `indexOfId` again. */
  /** The ordered ladder (panel rows, resolve, order doc). Transient entries
   *  are NOT here: no row, no doc node, no aggregate counts them. */
  items: LayerInfo[];
  /** The transient ledger, newest insertion first (ordinal 0 = topmost z).
   *  One `byId` map serves both ledgers so an id is addressable regardless of
   *  which one owns it; `get`/`has` answer for both. */
  transientItems: LayerInfo[];
  byId: Map<string, LayerInfo>;
  /** id → live array position. Maintained by every structural mutator so the
   *  drag hot path resolves a row without an O(N) scan per event. Transient
   *  ids live in `transientItems`, so their position is an ordinal, never a
   *  ladder index. */
  private indexById: Map<string, number>;
  _firstBaseIdx: number;
  view: LayerInfo[];

  constructor(data: LayerInfo[] = [], map?: L.Map) {
    const entries = data.map(l => this.createLayerInfo(l, undefined, map));
    this.items = entries.filter(info => !info.transient);
    this.transientItems = entries.filter(info => info.transient);
    this.byId = new Map(entries.map(l => [l.id, l]));
    this.indexById = new Map();
    this.reindex();
    this._firstBaseIdx = -1;
    this.refreshFirstBaseIdx();
    this.view = this.createReadonlyView();
  }

  /**
   * Create a layer info object with all fields populated.
   *
   * @param {RegisterLayerOpts} opts - Raw options from registerLayer().
   * @param {LayerInfo} [existingLi] - Existing layer info for re-registration.
   * @param {L.Map} [map] - Leaflet map. If provided, resolves `layer` from
   *   the map/window globals when `opts.layer` is absent.
   * @returns {LayerInfo} A complete layerInfo object.
   */
  createLayerInfo(
    opts: RegisterLayerOpts,
    existingLi?: LayerInfo,
    map?: L.Map,
  ): LayerInfo {
    // Resolve-once at registration (target: no `layer: null` lazy residue on
    // this path). A later `layerInfo.layer ?? findLayer` is the documented
    // late-binding fallback for folium's script-stream order only.
    const layer =
      opts.layer ??
      (map && opts.id ? findLayer(map, opts.id) : null) ??
      existingLi?.layer ??
      null;
    const canvas = opts.canvas ?? existingLi?.canvas ?? null;
    const color = opts.color ?? existingLi?.color ?? null;
    const custom = opts.custom ?? existingLi?.carrier?.custom;
    // Author-declared base: folium's `TileLayer(opacity=0.7)` lands on
    // `layer.options.opacity` without surfacing as `opts.opacity`, so a bare
    // `?? 1` snapshot would print 100% in the panel while the map renders
    // 70%. Same read as `authorOpacityBaseOf` (LayerControl/ui/apply.ts),
    // but a different capture discipline — that one is a per-layer WeakMap
    // frozen on first write, this one is a one-shot snapshot at registration;
    // they share only the read site, not the caching strategy. `opacity` is
    // not on the base `L.LayerOptions` type (it lives on GridLayer /
    // TileLayer / ImageOverlay), so the cast matches the apply.ts read.
    const authorOpts = layer?.options as { opacity?: unknown } | undefined;
    const authorOpacity =
      opts.opacity ??
      existingLi?.opacity ??
      (typeof authorOpts?.opacity === "number" ? authorOpts.opacity : 1);
    // Resolve the author's declared folder with the registry's validation
    // rules (see the field comment above). Mirrors Python's normalise_folder:
    // a non-empty string passes through, an omitted value keeps the previous
    // folder on re-registration, and an illegal value (non-string or blank)
    // warns once and is treated as undeclared.
    const declaredFolder = declaredFolderOf(opts, existingLi);
    // The ledger is a lifetime property of the id, like its role: a
    // re-registration may not move an entry between the ladder and the
    // transient tail (the two arrays have different invariants, and the panel
    // would either grow a row for a transient or lose one).
    const transient = opts.transient ?? existingLi?.transient ?? false;
    // `?? false` on both sides: an entry built before the flag existed (a
    // test fixture, a persisted-shaped object) is an ordered entry.
    // An OMITTED flag follows the id's lifetime ledger (a re-registration is
    // the caller's "this layer changed" signal and must not guess); an
    // EXPLICIT contradiction is a caller bug.
    if (
      existingLi &&
      opts.transient !== undefined &&
      opts.transient !== (existingLi.transient ?? false)
    ) {
      throw new Error(
        log.msg(
          `createLayerInfo: "${opts.id}" is registered as ${existingLi.transient ? "transient" : "an ordered entry"}; re-registering it as the other is a ledger change. Unregister the layer first.`,
        ),
      );
    }
    if (transient && (opts.role ?? existingLi?.role ?? ROLE.OVERLAY) === ROLE.BASE) {
      throw new Error(
        log.msg(
          `createLayerInfo: "${opts.id}" is transient and base — a basemap is a user-visible choice, not a transient paint.`,
        ),
      );
    }

    return {
      // A re-registration's caller name is the provider's own metadata, which
      // resets `name` and would clobber a user rename on the next render or
      // reload. The caller's explicit name only applies to a fresh id; an
      // existing layer keeps its current name (it is the registry's single
      // source of truth for what the user last saw).
      name: existingLi ? existingLi.name : (opts.name ?? opts.id),
      // Author identity is captured once here, at the creation edge. A rename
      // writes only `name` (the display projection), so a re-registration that
      // re-advertises the provider's own name cannot clobber the declaration.
      authorName: existingLi?.authorName ?? opts.name ?? opts.id,
      id: opts.id,
      opacity: authorOpacity,
      onOpacity: opts.onOpacity ?? existingLi?.onOpacity ?? null,
      opacityBake: opts.opacityBake ?? existingLi?.opacityBake ?? "redraw",
      // The one write point for a layer's role: a re-registration keeps the
      // role it already had, and a fresh layer defaults to overlay.
      role: opts.role ?? existingLi?.role ?? ROLE.OVERLAY,
      transient,
      // Carried, never normalised: a caller that declared nothing leaves it
      // absent, and the seed sites apply folium's `true` default. Normalising
      // here would make every reader's `?? true` dead code — and would invent
      // a value for the callers that never spoke.
      show: opts.show ?? existingLi?.show,
      paneName: opts.paneName ?? existingLi?.paneName ?? null,
      paneSpecs: opts.paneSpecs ?? existingLi?.paneSpecs ?? [],
      // The only externally supplied HTML in the layer model: callers of
      // LayerAPI.registerLayer / createLayers may pass arbitrary markup, and
      // it lands in an innerHTML sink on the type-icon column. Clean it once,
      // here, so all three sinks share one value and a re-registration cannot
      // re-inject a payload the first pass rejected.
      iconSvg:
        opts.iconSvg != null
          ? safeSVG(opts.iconSvg) || null
          : (existingLi?.iconSvg ?? null),
      type: null,
      layer,
      kind: kindFor(opts, layer),
      carrier: carrierFor(layer, canvas, color, custom),
      canvas,
      color,
      featureCountProvider:
        opts.featureCountProvider ?? existingLi?.featureCountProvider ?? null,
      styleProvider: opts.styleProvider ?? existingLi?.styleProvider ?? null,
      styleSetters: opts.styleSetters ?? existingLi?.styleSetters ?? null,
      filterProvider: opts.filterProvider ?? existingLi?.filterProvider ?? null,
      filterSetter: opts.filterSetter ?? existingLi?.filterSetter ?? null,
      styleDefaultsProvider:
        opts.styleDefaultsProvider ?? existingLi?.styleDefaultsProvider ?? null,
      getBounds: opts.getBounds ?? existingLi?.getBounds ?? null,
      // Static caller-supplied metadata for the attributes panel. `??` (not
      // a spread) so a re-registration leaves the previous values in place —
      // the provider does not necessarily resend provenance on every call,
      // and clearing it on a silent refresh would lose it.
      source: opts.source ?? existingLi?.source ?? null,
      updatedAt: opts.updatedAt ?? existingLi?.updatedAt ?? null,
      meta: opts.meta ?? existingLi?.meta ?? null,
      metaProvider: opts.metaProvider ?? existingLi?.metaProvider ?? null,
      fillAuthor: opts.fillAuthor ?? existingLi?.fillAuthor ?? null,
      // Carried the same way `fill_author` is: CONF `data[].zoom_range`
      // reaches this entry through the bulk build's `opts`, and a
      // re-registration that does not resend it keeps the declared range
      // (`existingLi.zoomRange`).
      zoomRange: opts.zoomRange ?? existingLi?.zoomRange ?? null,
      // The per-layer declared filter (CONF `data[].filter`, or a third-party
      // registerLayer call), carried the same way `zoomRange` is: it is the
      // declared default that becomes the layer's initial committed filter
      // (seeded by the controller at init). A re-registration that omits it
      // keeps the previous committed filter (`existingLi.filter`).
      filter: opts.filter ?? existingLi?.filter,
      // Declared folder (CONF `data[].folder`, or a third-party JS
      // registerLayer call). Python's normalise_folder already validated the
      // CONF value, so this guards the direct-JS path: a non-string or blank
      // folder is an author error — warn and treat it as undeclared (the
      // layer stays at the role root) rather than hiding the layer in a
      // folder the author never saw validated. A re-registration that omits
      // the folder (null/undefined) keeps the previous declared folder.
      folder: declaredFolder,
      // Registration time: set once on first registration, never rewritten by a
      // provider re-registration.
      registeredAt: existingLi?.registeredAt ?? Date.now(),
    };
  }

  /** Recompute the cached first-base-layer index. */
  refreshFirstBaseIdx() {
    this._firstBaseIdx = this.items.findIndex(l => Boolean(l.role === ROLE.BASE));
  }

  /** Index of the first base layer, or -1 if none. */
  get firstBaseIdx() {
    return this._firstBaseIdx;
  }

  /** Create a read-only proxy over the internal array. */
  createReadonlyView() {
    return new Proxy(this.items, {
      set() {
        throw new TypeError(log.msg("layers is read-only, mutate via API"));
      },
      deleteProperty() {
        throw new TypeError(log.msg("cannot delete layers directly"));
      },
      defineProperty() {
        // Without this trap, Object.defineProperty(view, '0', {...}) forwarded
        // to the internal mutable array and bypassed the read-only guarantee.
        throw new TypeError(log.msg("cannot define properties on layers"));
      },
      get(target, prop, receiver) {
        if (typeof prop === "string" && MUTATING_METHODS.has(prop)) {
          throw new TypeError(log.msg(`read-only method "${String(prop)}" is blocked`));
        }
        return Reflect.get(target, prop, receiver);
      },
    });
  }

  /** The ordered ladder (read-only view; mutate via methods). Transient
   *  entries are not in it — see `transientItems`. */
  get layers() {
    return this.view;
  }

  get size() {
    return this.items.length;
  }

  at(i: number) {
    return this.items[i];
  }

  get(id: string) {
    return this.byId.get(id);
  }

  /** Stamp `updatedAt` to now — runtime mutations (heatmap field, measure
   *  edits) that do not re-register the layer still refresh the attrs panel. */
  touch(id: string): boolean {
    const layerInfo = this.byId.get(id);
    if (!layerInfo) return false;
    layerInfo.updatedAt = Date.now();
    return true;
  }

  has(id: string) {
    return this.byId.has(id);
  }

  indexOf(layerInfo: LayerInfo) {
    return this.items.indexOf(layerInfo);
  }

  /** Live array position of an id, or -1. Identity still belongs to `at()`:
   *  an id that now names a replacement resolves to a position, not to the
   *  entry a gesture started with. */
  /** Ladder position of an id, or -1. A transient id is never in the ladder,
   *  so it always answers -1 — its position is its ordinal in
   *  `transientItems` (see `indexOfTransient`). */
  indexOfId(id: string): number {
    return this.indexById.get(id) ?? -1;
  }

  /** Rebuild the id → position map after a mutation that shifted indices. */
  private reindex(): void {
    this.indexById = new Map();
    for (let i = 0; i < this.items.length; i++) {
      this.indexById.set(this.items[i].id, i);
    }
  }

  /** First position the base role may occupy. With no base yet the role is
   *  empty and starts at the end, so the only legal base insertion is an
   *  append — never in front of the overlay role. */
  private baseBlockStart(): number {
    return this._firstBaseIdx === -1 ? this.items.length : this._firstBaseIdx;
  }

  /** Reject an id that is already registered. `prepend` / `insertAt` are
   *  insertion paths; an update belongs to `upsert`, and a duplicate here
   *  would put two list entries behind one `byId` slot. */
  private assertNewId(method: string, id: string): void {
    if (this.byId.has(id)) {
      throw new Error(
        log.msg(`${method}: "${id}" is already registered — update through upsert`),
      );
    }
  }

  /** Enforce the overlay-before-base partition at the write edge. `idx` is
   *  the insertion position in `0..items.length`; a base may land at or after
   *  the base role's start, an overlay only before it. */
  private assertPlacement(method: string, layerInfo: LayerInfo, idx: number): void {
    const firstBase = this.baseBlockStart();
    const valid = layerInfo.role === ROLE.BASE ? idx >= firstBase : idx <= firstBase;
    if (!valid) {
      throw new Error(
        log.msg(
          `${method}: cannot insert ${layerInfo.role} layer "${layerInfo.id}" at ${idx} — the base role starts at ${firstBase}`,
        ),
      );
    }
  }

  /** Iterate in order (keeps `for...of` and spread working). */
  [Symbol.iterator]() {
    return this.items[Symbol.iterator]();
  }

  /** Insert or update in place — never reorders an existing layer, and
   *  refuses to change one's role: an in-place swap keeps the slot, so a
   *  role change would strand the entry in the wrong role with a stale
   *  boundary. A NEW entry enters through the same placement gate as
   *  `insertAt` (overlays before the base role, bases appended), so upsert
   *  cannot be the second structural write that bypasses the partition. The
   *  registry enforces this itself, not through its callers — the
   *  controller's friendly gate is the first line, this is the backstop. */
  upsert(layerInfo: LayerInfo): LayerInfo {
    const existing = this.byId.get(layerInfo.id);
    if (!existing) {
      if (layerInfo.transient) return this.insertTransient(layerInfo);
      // A new entry enters at its role's edge: push() would let an overlay
      // land after the base role when bases already exist. `insertAt` owns
      // the placement gate and the derived-map rebuild.
      this.insertAt(
        layerInfo,
        layerInfo.role === ROLE.BASE ? this.items.length : this.baseBlockStart(),
      );
      return layerInfo;
    }
    if (existing.role !== layerInfo.role) {
      throw new Error(
        log.msg(
          `upsert: cannot change "${layerInfo.id}" from ${existing.role} to ${layerInfo.role} in place — a layer's role is fixed for its id's lifetime`,
        ),
      );
    }
    if (existing.transient !== layerInfo.transient) {
      throw new Error(
        log.msg(
          `upsert: cannot change "${layerInfo.id}" between the ordered ladder and the transient tail in place — the ledger is fixed for its id's lifetime`,
        ),
      );
    }
    // The ledger the existing entry lives in is the only one this swap may
    // touch: a transient's "position" is its ordinal, an ordinary entry's is
    // its ladder index.
    const ledger = existing.transient ? this.transientItems : this.items;
    const idx = ledger.indexOf(existing);
    if (idx === -1) {
      // The id and the list disagree (a lost delete, a bad replace). Repair
      // the whole registry from the list — appending only this entry would
      // leave a stale `byId` / positions for every other mismatch behind.
      ledger.push(layerInfo);
      this.byId = new Map([...this.items, ...this.transientItems].map(l => [l.id, l]));
      this.reindex();
      this.refreshFirstBaseIdx();
      return layerInfo;
    }
    // An in-place swap keeps the slot and cannot change the role (the gate
    // above), so neither the position nor `firstBaseIdx` can move.
    ledger[idx] = layerInfo;
    this.byId.set(layerInfo.id, layerInfo);
    return layerInfo;
  }

  /** Insert a transient entry at the head of the transient ledger — ordinal 0
   *  is the newest paint and therefore the topmost slot (`zForEntry` prices
   *  it). Refuses a base: a transient basemap is a contradiction, not a
   *  capability. */
  insertTransient(layerInfo: LayerInfo): LayerInfo {
    this.assertNewId("insertTransient", layerInfo.id);
    if (layerInfo.role === ROLE.BASE) {
      throw new Error(
        log.msg(
          `insertTransient: "${layerInfo.id}" is a base layer — a transient entry is paint-only and cannot be a basemap`,
        ),
      );
    }
    this.transientItems.unshift(layerInfo);
    this.byId.set(layerInfo.id, layerInfo);
    return layerInfo;
  }

  /** Live position inside `transientItems` (ordinal; 0 = topmost), or -1. */
  indexOfTransient(layerInfo: LayerInfo): number {
    return this.transientItems.indexOf(layerInfo);
  }

  /** How many transient entries the registry holds. */
  get transientSize(): number {
    return this.transientItems.length;
  }

  /** Insert at the front (used for new overlay layers). A base layer is
   *  refused: index 0 lives inside the overlay role, and letting one land
   *  there would break the partition this class exists to keep. */
  prepend(layerInfo: LayerInfo): LayerInfo {
    this.assertNewId("prepend", layerInfo.id);
    if (layerInfo.transient) {
      throw new Error(
        log.msg(
          `prepend: "${layerInfo.id}" is transient — insert it through insertTransient so the ledger owns its ordinal`,
        ),
      );
    }
    if (layerInfo.role === ROLE.BASE) {
      throw new Error(
        log.msg(
          `prepend: "${layerInfo.id}" is a base layer — index 0 lives in the overlay role`,
        ),
      );
    }
    this.items.unshift(layerInfo);
    this.byId.set(layerInfo.id, layerInfo);
    this.reindex();
    this.refreshFirstBaseIdx();
    return layerInfo;
  }

  /** Insert before the given index (used for new base layers). `idx` may be
   *  `items.length` (append); anything else is refused by `assertIndex`.
   *  The placement gate keeps the overlay/base partition intact, and an id
   *  already in the registry is refused — updates belong to `upsert`. */
  insertAt(layerInfo: LayerInfo, idx: number): LayerInfo {
    this.assertNewId("insertAt", layerInfo.id);
    if (layerInfo.transient) {
      throw new Error(
        log.msg(
          `insertAt: "${layerInfo.id}" is transient — insert it through insertTransient so the ledger owns its ordinal`,
        ),
      );
    }
    assertIndex("insertAt", idx, this.items.length);
    this.assertPlacement("insertAt", layerInfo, idx);
    this.items.splice(idx, 0, layerInfo);
    this.byId.set(layerInfo.id, layerInfo);
    this.reindex();
    this.refreshFirstBaseIdx();
    return layerInfo;
  }

  remove(id: string): LayerInfo | null {
    const layerInfo = this.byId.get(id);
    if (!layerInfo) return null;
    if (layerInfo.transient) {
      const ordinal = this.transientItems.indexOf(layerInfo);
      if (ordinal !== -1) this.transientItems.splice(ordinal, 1);
    } else {
      const idx = this.items.indexOf(layerInfo);
      if (idx !== -1) this.items.splice(idx, 1);
    }
    this.byId.delete(id);
    this.reindex();
    this.refreshFirstBaseIdx();
    return layerInfo;
  }

  /** Move an existing layer to index 0 (bring to front). Refuses a base
   *  layer: index 0 lives inside the overlay role, and the partition is
   *  the registry's own invariant, not its callers' responsibility. */
  moveToFront(id: string): LayerInfo | null {
    const layerInfo = this.byId.get(id);
    if (!layerInfo) return null;
    const idx = this.items.indexOf(layerInfo);
    if (idx <= 0) return layerInfo;
    if (layerInfo.role === ROLE.BASE) {
      throw new Error(
        log.msg(
          `moveToFront: "${id}" is a base layer — it cannot cross the overlay/base boundary`,
        ),
      );
    }
    this.items.splice(idx, 1);
    this.items.unshift(layerInfo);
    this.reindex();
    return layerInfo;
  }

  /** Rebuild the ordered ladder from a new array. The transient tail is not
   *  part of the ladder (it has no doc order), so it is kept as-is; a
   *  transient entry inside `newList` is refused — its ledger is written
   *  through insertTransient / remove alone. */
  replace(newList: LayerInfo[]) {
    const transients = newList.filter(info => info.transient);
    if (transients.length) {
      throw new Error(
        log.msg(
          `replace: "${transients[0].id}" is transient — replace rebuilds the ordered ladder only`,
        ),
      );
    }
    // One id, one ledger entry. A list carrying the same id twice would leave
    // byId answering for the last copy while the earlier one stays reachable
    // in items, and an id already owned by the transient tail would be
    // shadowed or silently promoted. Both are caller bugs, refused here.
    const transientIds = new Set(this.transientItems.map(info => info.id));
    const seen = new Set<string>();
    for (const info of newList) {
      if (seen.has(info.id)) {
        throw new Error(
          log.msg(
            `replace: "${info.id}" appears twice — the ordered ladder holds one entry per id`,
          ),
        );
      }
      if (transientIds.has(info.id)) {
        throw new Error(
          log.msg(
            `replace: "${info.id}" is owned by the transient ledger — one id cannot live in both ledgers`,
          ),
        );
      }
      seen.add(info.id);
    }
    this.items.splice(0, this.items.length, ...newList);
    this.byId = new Map([...this.items, ...this.transientItems].map(l => [l.id, l]));
    this.reindex();
    this.refreshFirstBaseIdx();
  }

  clear() {
    this.items.splice(0, this.items.length);
    this.transientItems.splice(0, this.transientItems.length);
    this.byId.clear();
    this.indexById.clear();
    this.refreshFirstBaseIdx();
  }

  /** Reorder so the registry's z axis is the flat role ladder (`z`, overlays
   *  before bases): each role's folder order + members + root layers in the
   *  doc's leaf order. The doc is the single order source — the grouping only
   *  reorders what is shown, never the registry's index axis. Ids absent from
   *  `z` (a dormant/tombstone layer) stay at the tail in their current order. */
  normalizeGroups(z: string[]) {
    const orderSet = new Set(z);
    const display = z
      .map(id => this.byId.get(id))
      .filter((info): info is LayerInfo => info !== undefined)
      .concat(this.items.filter(info => !orderSet.has(info.id)));
    this.items.splice(0, this.items.length, ...display);
    // The transient ledger is outside the doc order: it keeps its ordinals.
    this.byId = new Map([...this.items, ...this.transientItems].map(l => [l.id, l]));
    this.reindex();
    this.refreshFirstBaseIdx();
  }

  /**
   * Check whether a layer at fromIdx can be reordered to toIdx.
   * Only same-role (base ↔ base or overlay ↔ overlay) reordering is allowed. */
  canReorderBetween(fromIdx: number, toIdx: number): boolean {
    if (fromIdx == null || toIdx == null) return false;
    if (fromIdx < 0 || toIdx < 0) return false;
    if (fromIdx >= this.items.length || toIdx >= this.items.length) return false;
    const from = this.items[fromIdx];
    const to = this.items[toIdx];
    if (!from || !to) return false;
    if (from.role !== to.role) return false;

    const firstBaseIdx = this._firstBaseIdx;
    const hasBase = firstBaseIdx !== -1;

    if (from.role !== ROLE.BASE) {
      const overlayEnd = hasBase ? firstBaseIdx - 1 : this.items.length - 1;
      return fromIdx <= overlayEnd && toIdx <= overlayEnd;
    }
    return hasBase && fromIdx >= firstBaseIdx && toIdx >= firstBaseIdx;
  }
}

export { LayerInfoRegistry };
