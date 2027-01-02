// core/layer/runtime/layerRegistry — ordered layer data model (list + id index + read-only view).
// Pure data, no DOM / CONFIG dependency. The LayerController orchestrates mutations.
import { ROLE } from "../const.js";
import {
  FOLDER_NAME_MAX,
  folderNameLength,
  isFolderNameTooLong,
} from "../model/folderName.js";
import type { LayerKind, LayerRecord } from "../model/type.js";
import { deriveLayerKind, findLayer } from "./capabilityQuery.js";
import { registerLayerLookup } from "./layerLookup.js";
import { isGroupLayer } from "./traverse.js";
import type { RegisterLayerOptions } from "./type.js";
import { walkTree } from "./walkLeaf.js";
import { safeSvg } from "#core/sanitize.js";
import { createLogger } from "#platform/log.js";
import { isString } from "#platform/string.js";

// Mutating methods blocked on the read-only view.
const log = createLogger("LayerRegistry");

/** Partition state of the committed list. The table is the only source of the
 *  strings: the union indexes it and every assignment / compare uses its
 *  members. */
const PARTITION_STATE = {
  UNKNOWN: "unknown",
  PARTITIONED: "partitioned",
} as const;

/** Partition state of the committed list. */
type PartitionState = (typeof PARTITION_STATE)[keyof typeof PARTITION_STATE];

/** Reject a position the array mutators cannot honour. `max` is inclusive:
 *  `insertAt` may append at `items.length`. Without this
 *  the splice coerces (`"1"`, `2.5`, `NaN`) or writes past the end, and the
 *  ordering backstop would be the thing corrupting the order. */
const assertIndex = (method: string, index: number, max: number): void => {
  if (!Number.isInteger(index) || index < 0 || index > max) {
    throw new Error(log.msg(`${method}: index ${String(index)} is outside 0..${max}`));
  }
};

// Mutating methods blocked on the read-only view.
const MUTATING_METHODS: ReadonlySet<string> = new Set([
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

/** One nested-folder warning per layer+declaration, mirroring Python's shared
 *  warning filter (`foliplus/_declaration/warning.py` `should_report`): the
 *  note carries the layer id, the reason and the folder, so re-registering the
 *  same declaration stays quiet while two layers each print once. The cap and
 *  the wholesale clear mirror `LOG_FILTER_CAP` — a long process that registers
 *  many layers cannot grow the set without bound, and clearing it wholesale is
 *  what #781 chose over an LRU on the Python side. JS has no built-in warning
 *  filter, so this module owns the one store for the family. */
const NESTED_FOLDER_LOG_CAP = 64;
const nestedFolderReports = new Set<string>();

const shouldReportNestedFolder = (note: string): boolean => {
  if (nestedFolderReports.has(note)) return false;
  if (nestedFolderReports.size >= NESTED_FOLDER_LOG_CAP) nestedFolderReports.clear();
  nestedFolderReports.add(note);
  return true;
};

/** The nested-folder reason for one layer, or null when the declaration is
 *  allowed. A container (group) layer cannot claim a folder, and neither can a
 *  layer that already sits inside a container at any depth — mirroring
 *  Python's `foliplus/control/LayerControl/_collect.py` `containers` / `nested` sets. The container reason
 *  is checked first, so a group nested in a group reads as a container, the
 *  same ordering Python's `collect_layer_data` uses. A group the map does not
 *  own is not a container here: Python reads only the control's and the parent
 *  map's children, and `map.eachLayer` is the JS analogue. */
const nestedFolderReasonOf = (
  layer: L.Layer | null,
  map: L.Map | undefined,
): string | null => {
  if (layer != null && isGroupLayer(layer)) return "a container layer";
  if (map == null || layer == null) return null;
  let inside = false;
  map.eachLayer(candidate => {
    if (inside || !isGroupLayer(candidate)) return;
    walkTree(candidate, node => {
      if (node === layer) inside = true;
    });
  });
  return inside ? "a layer inside a container" : null;
};

/** Resolve one author's declared folder with the registry's validation rules.
 *  Mirrors Python's normalize_folder: a non-empty string within
 *  FOLDER_NAME_MAX code points passes through, an omitted value (null/undefined)
 *  keeps the previous folder on re-registration, and an illegal value
 *  (non-string, blank or over-long) warns and is treated as undeclared — the
 *  layer stays at the role root rather than hiding in a folder the author
 *  never saw validated. Registration is never blocked. */
const declaredFolderOf = (
  opts: RegisterLayerOptions,
  existingLi?: LayerRecord | null,
  layer: L.Layer | null = null,
  map?: L.Map,
): string | null => {
  if (opts.folder == null) {
    return existingLi?.folder ?? null;
  }
  if (!isString(opts.folder) || opts.folder.trim() === "") {
    const shown = isString(opts.folder)
      ? JSON.stringify(opts.folder)
      : typeof opts.folder;
    log.warn(
      `layer ${JSON.stringify(opts.id ?? "<unknown>")} declares folder as ${shown}; expected a non-empty string - ignored`,
    );
    return null;
  }
  // Judged on the normalized name by the one shared predicate the panel's
  // create and rename paths ask as well, so the cap is guarded at every
  // entry rather than only this one.
  if (isFolderNameTooLong(opts.folder)) {
    log.warn(
      `layer ${JSON.stringify(opts.id ?? "<unknown>")} declares folder at ${folderNameLength(opts.folder)} code points; expected at most ${FOLDER_NAME_MAX} - ignored`,
    );
    return null;
  }
  // Folders are root-only (mirroring Python's
  // foliplus/control/LayerControl/_collect.py): a
  // container (group) layer cannot claim one, and neither can a layer that
  // already sits inside a container. The declaration is dropped, not moved,
  // and reported once per layer+declaration. Only a direct JS registerLayer
  // call reaches here — Python's CONF channel already rejected the same
  // declarations before serialization, so a Python-authored layer never
  // triggers this warning.
  const reason = nestedFolderReasonOf(layer, map);
  if (reason !== null) {
    const id = opts.id ?? "<unknown>";
    const note = `LayerControl:folder-nested:${id}:${reason}:${opts.folder}`;
    if (shouldReportNestedFolder(note)) {
      log.warn(
        `layer ${JSON.stringify(id)} is ${reason}; foliplus={'folder': ${JSON.stringify(opts.folder)}} is ignored (folders are root-only)`,
      );
    }
    return null;
  }
  // The author's spelling is returned untouched: the cap above is judged on
  // the normalized length, but this reader never rewrites the string. That is
  // an intentional asymmetry with Python: normalize_folder
  // (foliplus/_declaration/folder.py) returns the NFC/fold/trim name, so a CONF
  // arriving from Python is already normalized, while a direct JS API call
  // keeps its raw spelling for both storage and display (declaredFolderNode in
  // core/layer/command/present.ts writes it as the folder node's name;
  // FolderEntry.name in core/layer/resolve/folderView.ts is that first-seen
  // spelling, not a trimmed copy). Identity is not affected: both stacks meet
  // in normalizeFolderName (core/layer/model/folderName.ts), which is pinned by
  // layerRegistry.test.ts and the Python twin-literal guard.
  return opts.folder;
};

/** Derive `kind` at the registration edge — the single place in the codebase
 *  where a layer's kind is derived. `LayerController.surfaceFor` forwards the
 *  result to `LayerSurface`, which never re-derives it, so the registry and
 *  the surface cannot disagree about what a layer is. */
const kindFor = (opts: RegisterLayerOptions, layer: L.Layer | null): LayerKind =>
  deriveLayerKind({
    kind: opts.kind,
    color: opts.color,
    custom: opts.custom,
    hasCanvas: Boolean(opts.canvas),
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
): LayerRecord["carrier"] => ({
  layer,
  canvas,
  element: color != null ? canvas : null,
  custom,
});

/**
 * Ordered layer info list with O(1) id index.
 *
 * **Public API (read-only, safe for external callers):**
 *   `size` / `at(i)` / `get(id)` / `has(id)` / `indexOfId(id)` / `firstBaseIdx`
 *   `items` / `layers` (read-only views of the same list)
 *
 * **Internal (Manager only, not for external use):**
 *   `createLayerInfo` / `upsert` / `prepend` / `insertAt` / `remove`
 *   `moveToFront` / `replace` / `clear` / `normalizeGroups`
 *   `canReorderBetween` / `view`
 *
 * External callers must use the Manager API for mutations:
 *   `api.registerLayer({...})`   — insert/update
 *   `api.unregisterLayer(id)`    — remove
 *   `api.bringLayerToFront(id)`  — reorder
 */
class LayerRegistry {
  /** Ordered entries: the one mutable list. Its array identity is stable for
   *  the registry's life (the read-only views proxy it), so every write is an
   *  in-place splice and every derived structure is rebuilt by `commitItems`.
   *  Private on purpose: external code reads the read-only `items` / `layers`
   *  views instead of writing the index behind them.
   *
   *  TypeScript `private`, never an ES `#` field: the shared runtime is inlined
   *  into a Jinja2 template at render time, and minification drops the space in
   *  `class X { #f`, leaving a brace immediately before `#` - Jinja2's comment
   *  opener - so the render aborts with "Missing end of comment tag". Keeping
   *  the codebase Jinja-inert means nobody has to know which bundle a module
   *  ends up in. */
  private list: LayerRecord[];
  /** id → entry. Rebuilt from the list by every commit; never a second source,
   *  and private so no caller can write it behind the commit. Reads go through
   *  `get` / `has` / `markUpdated` / `indexOfId`. */
  private byId: Map<string, LayerRecord>;
  /** id → live array position. Rebuilt by every commit so the drag hot path
   *  resolves a row without an O(N) scan per event. */
  private positionById: Map<string, number>;
  private baseIndex: number;
  /** Partition state of the committed list (every entry at/after the first
   *  base is a base). Constructor input is registration order, not doc order,
   *  so the first commit records `"unknown"` instead of asserting; a write may
   *  move it to `"partitioned"` but never back, and `replace` refuses to run
   *  while it is `"unknown"` (a full replacement cannot prove the ladder). */
  private partition: PartitionState = PARTITION_STATE.UNKNOWN;
  /** Frozen id projection, dropped by every commit: one identity per
   *  revision, so a repeat read does not allocate a second array. */
  private idsView: readonly string[] | null = null;
  private view: LayerRecord[];

  constructor(records: LayerRecord[] = [], map?: L.Map) {
    this.list = records.map(l => this.createLayerInfo(l, undefined, map));
    this.byId = new Map();
    this.positionById = new Map();
    this.baseIndex = -1;
    this.view = this.createReadonlyView();
    this.commitItems(this.list);
    // The id -> layer truth lives in this registry, but `findLayer` has no way
    // back from the map; bridge it once per registry. Registration-time
    // lookups still miss (the entries are not in byId yet) and keep the
    // documented findLayer fallback.
    if (map) registerLayerLookup(map, id => this.get(id)?.layer ?? null);
  }

  /**
   * Create a layer info object with all fields populated.
   *
   * @param {RegisterLayerOptions} opts - Raw options from registerLayer().
   * @param {LayerRecord} [existingLi] - Existing layer info for re-registration.
   * @param {L.Map} [map] - Leaflet map. If provided, resolves `layer` from
   *   the map/window globals when `opts.layer` is absent.
   * @returns {LayerRecord} A complete layerInfo object.
   */
  createLayerInfo(
    opts: RegisterLayerOptions,
    existingLi?: LayerRecord,
    map?: L.Map,
  ): LayerRecord {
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
    const authorOptions = layer?.options as { opacity?: unknown } | undefined;
    const authorOpacity =
      opts.opacity ??
      existingLi?.opacity ??
      (typeof authorOptions?.opacity === "number" ? authorOptions.opacity : 1);
    // Resolve the author's declared folder with the registry's validation
    // rules (see the field comment above). Mirrors Python's normalize_folder:
    // a non-empty string passes through, an omitted value keeps the previous
    // folder on re-registration, and an illegal value (non-string or blank)
    // warns once and is treated as undeclared.
    const declaredFolder = declaredFolderOf(opts, existingLi, layer, map);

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
      // Carried, never normalized: a caller that declared nothing leaves it
      // absent, and the seed sites apply folium's `true` default. Normalizing
      // here would make every reader's `?? true` dead code — and would invent
      // a value for the callers that never spoke.
      isShown: opts.isShown ?? existingLi?.isShown,
      paneName: opts.paneName ?? existingLi?.paneName ?? null,
      paneSpecs: opts.paneSpecs ?? existingLi?.paneSpecs ?? [],
      // The only externally supplied HTML in the layer model: callers of
      // LayerApi.registerLayer / createLayers may pass arbitrary markup, and
      // it lands in an innerHTML sink on the type-icon column. Clean it once,
      // here, so all three sinks share one value and a re-registration cannot
      // re-inject a payload the first pass rejected.
      iconSvg:
        opts.iconSvg != null
          ? safeSvg(opts.iconSvg) || null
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
      styleApply: opts.styleApply ?? existingLi?.styleApply ?? null,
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
      // Carried the same way `fillAuthor` is: CONF `data[].zoomRange`
      // reaches this entry through the bulk build's `opts`, and a
      // re-registration that does not resend it keeps the declared range
      // (`existingLi.zoomRange`).
      zoomRange: opts.zoomRange ?? existingLi?.zoomRange ?? null,
      // The per-layer declared filter (CONF `data[].filter`, or a third-party
      // registerLayer call), carried the same way `zoomRange` is: it is the
      // read-only declaration the controller seeds into the filter store's
      // declaration channel at init. A re-registration that omits it keeps the
      // previous declaration (`existingLi.declaredFilter`).
      declaredFilter: opts.filter ?? existingLi?.declaredFilter,
      // Declared folder (CONF `data[].folder`, or a third-party JS
      // registerLayer call). Python's normalize_folder already validated the
      // CONF value, so this guards the direct-JS path: a non-string or blank
      // folder is an author error — warn and treat it as undeclared (the
      // layer stays at the role root) rather than hiding the layer in a
      // folder the author never saw validated. Folders are root-only
      // (mirroring Python's foliplus/control/LayerControl/_collect.py): a
      // container (group) layer, or a
      // layer already inside a container, cannot claim one — the declaration
      // is dropped and warned once per layer+declaration. A re-registration
      // that omits the folder (null/undefined) keeps the previous declared
      // folder.
      folder: declaredFolder,
      // Registration time: set once on first registration, never rewritten by a
      // provider re-registration.
      registeredAt: existingLi?.registeredAt ?? Date.now(),
    };
  }

  /** The one commit point for the list: every writer hands its next list here
   *  and nothing else rebuilds the derived state. Validates the two invariants
   *  the rest of the class reads (one entry per id, the overlay/base
   *  partition), then applies the list in place (the identity `view` proxies)
   *  and rebuilds `byId`, positions, the base boundary and the id projection
   *  together. A rejected list throws before anything is written. */
  private commitItems(next: LayerRecord[]): void {
    const byId = new Map<string, LayerRecord>();
    for (const layerInfo of next) {
      if (byId.has(layerInfo.id)) {
        throw new Error(
          log.msg(`duplicate layer id "${layerInfo.id}" in the registry list`),
        );
      }
      byId.set(layerInfo.id, layerInfo);
    }
    let baseIndex = -1;
    for (let i = 0; i < next.length; i++) {
      if (next[i].role === ROLE.BASE) {
        baseIndex = i;
        break;
      }
    }
    // The partition is this class's own invariant: from the first base down,
    // every entry is a base. Once known, it may not be lost; the constructor is
    // the one exception (registration order, not doc order).
    const partitioned =
      baseIndex === -1 ||
      next.every((layerInfo, i) => i < baseIndex || layerInfo.role === ROLE.BASE);
    if (this.partition === PARTITION_STATE.PARTITIONED && !partitioned) {
      throw new Error(
        log.msg("overlay/base partition broken: an overlay would follow a base layer"),
      );
    }
    // In place: the read-only view proxies this array, so its identity is part
    // of the contract. `next` may be this list itself (a pure rebuild).
    this.positionById.clear();
    for (let i = 0; i < next.length; i++) {
      this.list[i] = next[i];
      this.positionById.set(next[i].id, i);
    }
    this.list.length = next.length;
    this.byId = byId;
    this.baseIndex = baseIndex;
    this.partition = partitioned
      ? PARTITION_STATE.PARTITIONED
      : PARTITION_STATE.UNKNOWN;
    this.idsView = null;
  }

  /** Index of the first base layer, or -1 if none. */
  get firstBaseIdx() {
    return this.baseIndex;
  }

  /** Create a read-only proxy over the internal array. */
  createReadonlyView() {
    return new Proxy(this.list, {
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
        if (isString(prop) && MUTATING_METHODS.has(prop)) {
          throw new TypeError(log.msg(`read-only method "${String(prop)}" is blocked`));
        }
        return Reflect.get(target, prop, receiver);
      },
    });
  }

  /** The ordered layers array (read-only view; mutate via methods). */
  get layers() {
    return this.view;
  }

  /** The same read-only view as `layers`, under the historical name. A write
   *  throws instead of desynchronising the derived index behind it. */
  get items(): readonly LayerRecord[] {
    return this.view;
  }

  get size() {
    return this.list.length;
  }

  /** The ordered ids as one frozen array per revision. Callers must re-read it
   *  after a mutation; a held array is the previous revision's answer. */
  get layerIds(): readonly string[] {
    return (this.idsView ??= Object.freeze(this.list.map(l => l.id)));
  }

  at(i: number) {
    return this.list[i];
  }

  get(id: string) {
    return this.byId.get(id);
  }

  /** Stamp `updatedAt` to now — runtime mutations (heatmap field, measure
   *  edits) that do not re-register the layer still refresh the attrs panel. */
  markUpdated(id: string): boolean {
    const layerInfo = this.byId.get(id);
    if (!layerInfo) return false;
    layerInfo.updatedAt = Date.now();
    return true;
  }

  has(id: string) {
    return this.byId.has(id);
  }

  indexOf(layerInfo: LayerRecord) {
    return this.list.indexOf(layerInfo);
  }

  /** Live array position of an id, or -1. Identity still belongs to `at()`:
   *  an id that now names a replacement resolves to a position, not to the
   *  entry a gesture started with. */
  indexOfId(id: string): number {
    return this.positionById.get(id) ?? -1;
  }

  /** First position the base role may occupy. With no base yet the role is
   *  empty and starts at the end, so the only legal base insertion is an
   *  append — never in front of the overlay role. */
  private baseBlockStart(): number {
    return this.baseIndex === -1 ? this.list.length : this.baseIndex;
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

  /** Enforce the overlay-before-base partition at the write edge. `index` is
   *  the insertion position in `0..items.length`; a base may land at or after
   *  the base role's start, an overlay only before it. */
  private assertPlacement(method: string, layerInfo: LayerRecord, index: number): void {
    const firstBase = this.baseBlockStart();
    const valid =
      layerInfo.role === ROLE.BASE ? index >= firstBase : index <= firstBase;
    if (!valid) {
      throw new Error(
        log.msg(
          `${method}: cannot insert ${layerInfo.role} layer "${layerInfo.id}" at ${index} — the base role starts at ${firstBase}`,
        ),
      );
    }
  }

  /** Iterate in order (keeps `for...of` and spread working). */
  [Symbol.iterator]() {
    return this.list[Symbol.iterator]();
  }

  /** Insert or update in place — never reorders an existing layer, and
   *  refuses to change one's role: an in-place swap keeps the slot, so a
   *  role change would strand the entry in the wrong role with a stale
   *  boundary. A NEW entry enters through the same placement gate as
   *  `insertAt` (overlays before the base role, bases appended), so upsert
   *  cannot be the second structural write that bypasses the partition. The
   *  registry enforces this itself, not through its callers — the
   *  controller's friendly gate is the first line, this is the backstop. */
  upsert(layerInfo: LayerRecord): LayerRecord {
    const existing = this.byId.get(layerInfo.id);
    if (!existing) {
      // A new entry enters at its role's edge: push() would let an overlay
      // land after the base role when bases already exist. `insertAt` owns
      // the placement gate and the commit.
      this.insertAt(
        layerInfo,
        layerInfo.role === ROLE.BASE ? this.list.length : this.baseBlockStart(),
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
    const index = this.list.indexOf(existing);
    if (index === -1) {
      // The id and the list disagree (a lost delete, a bad replace). The list
      // is the truth: rebuild the derived state from it first, then re-apply
      // this upsert against the rebuilt registry, never against the ghost.
      this.commitItems(this.list);
      const owner = this.byId.get(layerInfo.id);
      if (!owner) {
        this.insertAt(
          layerInfo,
          layerInfo.role === ROLE.BASE ? this.list.length : this.baseBlockStart(),
        );
        return layerInfo;
      }
      const next = this.list.slice();
      next[this.list.indexOf(owner)] = layerInfo;
      this.commitItems(next);
      return layerInfo;
    }
    // An in-place swap keeps the slot and cannot change the role (the gate
    // above), so the commit re-derives the same order and boundary.
    const next = this.list.slice();
    next[index] = layerInfo;
    this.commitItems(next);
    return layerInfo;
  }

  /** Insert at the front (used for new overlay layers). A base layer is
   *  refused: index 0 lives inside the overlay role, and letting one land
   *  there would break the partition this class exists to keep. */
  prepend(layerInfo: LayerRecord): LayerRecord {
    this.assertNewId("prepend", layerInfo.id);
    if (layerInfo.role === ROLE.BASE) {
      throw new Error(
        log.msg(
          `prepend: "${layerInfo.id}" is a base layer — index 0 lives in the overlay role`,
        ),
      );
    }
    this.commitItems([layerInfo, ...this.list]);
    return layerInfo;
  }

  /** Insert before the given index (used for new base layers). `index` may be
   *  `items.length` (append); anything else is refused by `assertIndex`.
   *  The placement gate keeps the overlay/base partition intact, and an id
   *  already in the registry is refused — updates belong to `upsert`. */
  insertAt(layerInfo: LayerRecord, index: number): LayerRecord {
    this.assertNewId("insertAt", layerInfo.id);
    assertIndex("insertAt", index, this.list.length);
    this.assertPlacement("insertAt", layerInfo, index);
    const next = this.list.slice();
    next.splice(index, 0, layerInfo);
    this.commitItems(next);
    return layerInfo;
  }

  remove(id: string): LayerRecord | null {
    const layerInfo = this.byId.get(id);
    if (!layerInfo) return null;
    const index = this.list.indexOf(layerInfo);
    if (index === -1) {
      // Index-only entry: the list is the truth, so one commit drops it.
      this.commitItems(this.list);
      return layerInfo;
    }
    const next = this.list.slice();
    next.splice(index, 1);
    this.commitItems(next);
    return layerInfo;
  }

  /** Move an existing layer to index 0 (bring to front). Refuses a base
   *  layer: index 0 lives inside the overlay role, and the partition is
   *  the registry's own invariant, not its callers' responsibility. */
  moveToFront(id: string): LayerRecord | null {
    const layerInfo = this.byId.get(id);
    if (!layerInfo) return null;
    const index = this.list.indexOf(layerInfo);
    if (index <= 0) return layerInfo;
    if (layerInfo.role === ROLE.BASE) {
      throw new Error(
        log.msg(
          `moveToFront: "${id}" is a base layer — it cannot cross the overlay/base boundary`,
        ),
      );
    }
    const next = this.list.slice();
    const [moved] = next.splice(index, 1);
    next.unshift(moved);
    // The moved overlay may have sat after the base role (registration order),
    // so the commit must re-derive the boundary, not assume it moved by zero.
    this.commitItems(next);
    return layerInfo;
  }

  /** Rebuild both list and index from a new ordered array. Only a registry
   *  whose role ladder is already known may be replaced: a full replacement
   *  cannot prove the overlay/base partition, and `normalizeGroups` is the
   *  write that establishes it. The list is still validated by the commit
   *  (duplicate ids, partition). */
  replace(newList: LayerRecord[]) {
    if (this.partition !== PARTITION_STATE.PARTITIONED) {
      throw new Error(
        log.msg(
          "replace: the overlay/base partition is not established - normalizeGroups first",
        ),
      );
    }
    this.commitItems([...newList]);
  }

  clear() {
    this.commitItems([]);
  }

  /** Reorder so the registry's z axis is the flat role ladder (`z`, overlays
   *  before bases): each role's folder order + members + root layers in the
   *  doc's leaf order. The doc is the single order source — the grouping only
   *  reorders what is shown, never the registry's index axis. Ids absent from
   *  `z` (a dormant/tombstone layer) stay in the list, inside their role block
   *  and in their current relative order. */
  normalizeGroups(z: string[]) {
    // Dedupe: a repeated id would otherwise put one record in the list twice
    // while `byId` keeps one entry and the position map the last one.
    const ordered = [...new Set(z)];
    const orderSet = new Set(ordered);
    const display = ordered
      .map(id => this.byId.get(id))
      .filter((layerInfo): layerInfo is LayerRecord => layerInfo !== undefined)
      .concat(this.list.filter(layerInfo => !orderSet.has(layerInfo.id)));
    // `z` is the role ladder (resolve builds it role by role), so the tail may
    // only add a layer the doc does not name yet; keeping the tail inside its
    // role block keeps the partition instead of stranding an overlay after the
    // base role.
    this.commitItems(
      display
        .filter(layerInfo => layerInfo.role !== ROLE.BASE)
        .concat(display.filter(layerInfo => layerInfo.role === ROLE.BASE)),
    );
  }

  /**
   * Check whether a layer at fromIdx can be reordered to toIdx.
   * Only same-role (base ↔ base or overlay ↔ overlay) reordering is allowed. */
  canReorderBetween(fromIdx: number, toIdx: number): boolean {
    if (fromIdx == null || toIdx == null) return false;
    if (fromIdx < 0 || toIdx < 0) return false;
    if (fromIdx >= this.list.length || toIdx >= this.list.length) return false;
    const from = this.list[fromIdx];
    const to = this.list[toIdx];
    if (!from || !to) return false;
    if (from.role !== to.role) return false;

    const firstBaseIdx = this.baseIndex;
    const hasBase = firstBaseIdx !== -1;

    if (from.role !== ROLE.BASE) {
      const overlayEnd = hasBase ? firstBaseIdx - 1 : this.list.length - 1;
      return fromIdx <= overlayEnd && toIdx <= overlayEnd;
    }
    return hasBase && fromIdx >= firstBaseIdx && toIdx >= firstBaseIdx;
  }
}

export { LayerRegistry };
