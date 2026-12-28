// core/layer/model/type — pure model-side types for the registry record's
// runtime-facing shape.
//
// LayerRecord (model/layer.ts) carries paint-carrier, pane and delegated-style
// fields. Their types used to live in runtime/type.ts, which made the model
// depend upward on the runtime tier. These are shape facts of the record, so
// they live in the model: the runtime tier imports and re-exports them, and a
// consumer never has to read a model type through the runtime barrel.
//
// Pure types only — no DOM / Leaflet value, no runtime module import. The
// carrier/pane shapes are the projection the registry builds at the
// registration edge; the delegated-style patch is the one public patch shape.
import type { PANE_ROLE } from "../const.js";
import type { LabelConfig } from "../intent.js";
import type { LayerRole } from "../role.js";
import type { PlacementSource } from "./doc.js";
import type { FILTER_KIND, FilterOp } from "./filterAst.js";
import type { FilterIntent } from "./filterIntent.js";
import type { ORDER_KIND } from "./kind.js";

/** Pane-role names — the `PaneSpec.role` vocabulary. Derived from `PANE_ROLE`
 *  (const.ts) so the runtime vocabulary and the type are one definition —
 *  changing a role name updates both or neither, same rule as `CapTier`. */
type PaneRole = (typeof PANE_ROLE)[keyof typeof PANE_ROLE];

/** One public style write through `LayerApi.setStyle`. Writes are grouped by
 *  the domain that owns them and every domain is optional: a call naming no
 *  domain writes nothing.
 *
 *  `label` is the label config patch (the same fields the panel's Label rows
 *  write). `border` is the stroke color / width patch.
 *
 *  Extension rule: a future label field (for example a label position) only
 *  extends {@link LabelConfig} - no new API method. A new style domain adds a
 *  key here plus one `publicPatch` row in the core dimension registry
 *  (`core/layer/command/dimensionRegistry.ts`), so the public surface and the
 *  owner routing stay one table. */
type LayerStylePatch = {
  label?: Partial<LabelConfig>;
  border?: Partial<{ color: string; weight: number }>;
};

/** One delegated-style write patch: the public style patch shape, reused so a
 *  component hook and the LayerApi contract cannot drift into two shapes. A
 *  group is absent when the caller wrote nothing for it, so the component
 *  keeps its current value. */
type DelegatedStylePatch = LayerStylePatch;

/** The component's single delegated-style write. LayerApi.setStyle validates
 *  the patch against the core seams and hands it here; the component owns the
 *  value, the repaint and its own persistence, and returns whether it painted
 *  anything. It does not announce: the LayerApi funnel
 *  (core/layer/runtime/styleCommit) publishes LAYER_STYLE_CHANGED once for an
 *  accepted patch, so the event cannot double when a component repaints. */
type StyleApply = (patch: DelegatedStylePatch) => boolean;

/** Where a layer's paint actually lives. `LayerRegistry.carrierFor` builds it
 *  once at the registration edge from the flat registration fields, and it is
 *  never written again — the flat `layer` / `canvas` / `color` on `LayerRecord`
 *  are read-only snapshots of this projection, kept for the many existing read
 *  sites rather than a second, driftable source of truth. */
interface LayerCarrier {
  layer?: L.Layer | null;
  canvas?: HTMLCanvasElement | null;
  /** DOM face for a solid-color basemap (its pane canvas). */
  element?: HTMLElement | null;
  /** Third-party carrier payload for `kind: "custom"`. Opaque here — the
   *  public extension door is deferred. */
  custom?: unknown;
}

/** One pane a surface declares: what it is for, where it sits in the layer's
 *  own draw stack, and the pane it paints into.
 *
 *  `role` and `order` are a **frozen contract whose readers have not landed
 *  yet — read this before deleting either as unused**:
 *    - `order` is the draw offset z arithmetic reads. It replaced the flat
 *      `subPanes: string[]` whose position was re-derived at every z write
 *      (the removed `bumpPanes` + `CHILD_PANE_STEP` pair).
 *    - `role` is what the planned z convergence (`z = f(layerIndex, role)`)
 *      and the per-role renderer defaults will read, and it is where the
 *      `label` / `preview` panes get their name once the components that
 *      declare them exist.
 *
 *  Today `LayerFactory` derives both from the entry's index, so nothing
 *  branches on them yet. That is why they look write-only. */
interface PaneSpec {
  role: PaneRole;
  /** Draw offset above the layer's base z. Unique within one surface, 0 for
   *  the base pane. This is the value z arithmetic reads. */
  order: number;
  name: string;
  /** Marks the leaves routed here as labels (`isLabel`), which
   *  `countFeatureGeometry` / `getGeometryType` exclude from
   *  feature-geometry counts. */
  isLabel?: boolean;
}

/** The three leaf/dimension kinds persisted in filters and offered to panels.
 *  Only this table spells the strings; consumers use the named constants. */
type FilterKind = (typeof FILTER_KIND)[keyof typeof FILTER_KIND];

/** One condition. `op` selects which of `range` / `value` / `values` is
 *  the input — a well-formed atom sets exactly the field its op reads.
 *  Field naming that this point does not carry is false (a missing field
 *  is not "0"; treating absent as zero silently widens a filter). */
type FilterAtom = {
  readonly kind: typeof FILTER_KIND.ATOM;
  readonly field: string;
  readonly op: FilterOp;
  /** Point-valued: `[min, max]` for `between`, bounds inclusive. */
  readonly range?: readonly [number, number];
  /** Scalar-valued ops (`eq` / `ne`). */
  readonly value?: number;
  /** Set-valued: `in`. */
  readonly values?: ReadonlyArray<number>;
};

/** One textual condition: keep entries whose `field` carries one of
 *  `values`. It is its own member (not an `op` on the numeric atom) because
 *  the value domain is a closed set of strings — measurements report a
 *  measurement type, not a number, and coercing it into the numeric atom
 *  would require inventing a code table. An empty selection is the same
 *  state as "no filter"; see `matchesValues`. */
type FilterEnumAtom = {
  readonly kind: typeof FILTER_KIND.ENUM;
  readonly field: string;
  readonly values: ReadonlyArray<string>;
};

type FilterExpr =
  | FilterAtom
  | FilterEnumAtom
  | { readonly kind: "and"; readonly children: ReadonlyArray<FilterExpr> }
  | { readonly kind: "or"; readonly children: ReadonlyArray<FilterExpr> };

/** A filter is a tree. Absence (no filtering) is spelled `LayerFilter | undefined`
 *  at the boundary; empty `and` and empty `or` are stated below and treated as
 *  different things. */
type LayerFilter = FilterExpr;

/** One dimension a filter-capable owner exposes to the panel. The owner
 *  supplies the value domain — numeric extents for `range`, a closed option
 *  list for `enum` — while every caption stays panel chrome: every owner
 *  reads the same shared locale keys (`filter_field` / `filter_range` /
 *  `filter_enum`), so the wording cannot drift between components. The panel
 *  renders one dimension today; the array keeps a multi-dimension UI a new
 *  renderer rather than a model migration.
 *
 *  A `range` dimension renders up to two rows: the field row — a shared
 *  "Field" caption over the read-only field name — and the condition row,
 *  whose caption is the shared "Range" wording. `field` is the value cell,
 *  never the caption (#779 review). */
type FilterRangeDimension = {
  readonly kind: typeof FILTER_KIND.RANGE;
  readonly field: string;
  readonly range: readonly [number, number];
  readonly step: number;
};

/** One option of an enum dimension — `value` is what the AST stores and
 *  matches, `label` is the owner-localized display text. */
type FilterEnumOption = {
  readonly value: string;
  readonly label: string;
};

type FilterEnumDimension = {
  readonly kind: typeof FILTER_KIND.ENUM;
  readonly field: string;
  readonly options: ReadonlyArray<FilterEnumOption>;
  /** Whether more than one option may be selected. Defaults to true. */
  /** The owner truncated the option list for the panel (a large discrete
   *  domain). The truncation is a display-layer policy only — the matching
   *  semantics never change, so a value outside the shown list still
   *  matches. The body shows the shared hint when set. */
  readonly truncated?: boolean;
  readonly multi?: boolean;
};

type FilterDimension = FilterRangeDimension | FilterEnumDimension;

/** Everything a filter panel renders, computed by the filter's owner
 *  (the component that declared `filterProvider`) so exactly one reader
 *  of the filter state exists. The panel is a view over this model —
 *  it never touches the owner's internal maps or caches. The model is pure
 *  data (v7 removed the old `onField` write callback): selecting a field is a
 *  `filterReset` command through LayerApi.dispatch. */
interface LayerFilterModel {
  /** The owner's filterable dimensions, in display order. The v2 panel
   *  renders the first one and ignores the rest; a multi-dimension UI is a
   *  new renderer, not a new model. An owner declaring more than one
   *  dimension is a wiring mistake, reported through the shared logger and
   *  never thrown — a bad declaration must not take the map down. */
  readonly dimensions: ReadonlyArray<FilterDimension>;
  /** The committed filter, or undefined = no filter. A v2 owner writes
   *  either nothing or one top-level atom that matches its dimension; the
   *  grouped-tree shape stays in the AST for a deferred multi-condition UI. */
  readonly filter?: LayerFilter;
  /** Units passing the committed filter, in the OWNER's unit — the
   *  Heatmap reports hex cells; Measure counts measurement rows. */
  readonly kept: number;
  /** Units without the filter, in the same owner unit. */
  readonly total: number;
  /** Field picker options (owner-provided). Absent = the current read-only
   *  field row, as Heatmap and Measure keep today (zero change). */
  readonly fields?: readonly { value: string; label: string; numeric: boolean }[];
}

/** A filter namespace — the slot name under which one owner's filter intent is
 *  stored. Built-in slots spell the bare name; a dynamic source is namespaced
 *  under one neutral prefix (see `filterNamespaceOf`). */
type FilterNamespace = string;

/** A filter intent value: a present filter, or an explicit `null` tombstone. */
type FilterValue = NonNullable<LayerFilter> | null;

/** One layer's stored filter intents, keyed by layer id then namespace. */
type FilterRecord = Record<string, Record<FilterNamespace, FilterIntent>>;

/** One owned slot as persisted on the layer record: the chosen value plus the
 *  user's ownership mark. `null` is the explicit clear (a tombstone), not a
 *  missing key. */
interface FilterSlot {
  readonly value: FilterValue;
  readonly owned: true;
}

/** One layer's owned filter slots, keyed by namespace. */
type LayerFilterState = Record<FilterNamespace, FilterSlot>;

/** Where a resolved filter came from: the user's stored intent or the
 *  declaration fallback. Callers that mirror a value in their own UI need the
 *  distinction; the value alone cannot tell a seeded declaration from a user
 *  choice. */
type FilterIntentSource = "intent" | "declared";

/** One resolved filter slot: the value plus the channel it came from. */
interface ResolvedFilterIntent {
  readonly value: FilterValue | undefined;
  readonly source: FilterIntentSource;
}

/** The single persistence seam. The controller owns LayerDoc.layers[id].filter[source] and
 *  hands the store a pair of closures: `read` is a pure lookup, `write`
 *  creates a new doc and funnels it through applyOrder (persist + notifyDataChanged).
 *  No other filter module may call localStorage. */
interface FilterStoreAdapter {
  read(): FilterRecord | undefined;
  write(next: FilterRecord | undefined, layerId: string): void;
}

/** The variant bits a surface supplies (the public host contract). The store
 *  owns the orchestration
 *  (normalize -> compare -> store -> apply -> publish); the surface owns its
 *  domain. None of these callbacks may read or write storage or perform a
 *  reset — that is the adapter's job alone, and letting a callback do it is
 *  how the per-surface teardown channel this module removes would grow back. */
interface FilterSourceHost {
  /** Clamp a candidate into the surface's domain. `undefined` means "no
   *  filter" — never a partially-applied condition. */
  normalize(filter: LayerFilter | undefined): LayerFilter | undefined;
  /** Write the committed filter to the surface's carrier. `undefined` = clear. */
  apply(filter: LayerFilter | undefined): void;
  /** Drop any memoised leaf-set for this surface before `apply` consumes the
   *  new filter. Called by the store inside its one commit, so a surface that
   *  keeps such a cache never needs a second invalidation path. Every surface
   *  answers: one with no cache says so with a one-line reason. */
  invalidate(): void;
  /** Kept for the host contract until its cleanup is scheduled; the store no
   *  longer invokes it. LAYER_FILTER_CHANGED is owned by the core filter
   *  runtime, so a host callback here would be a second emitter. */
  publish?(filter: LayerFilter): void;
  /** The surface's filterable dimensions, in display order. */
  dimensions?(): ReadonlyArray<FilterDimension>;
  /** kept / total in the surface's own unit — a feature leaf, a hex cell or a
   *  measurement item are all valid, so the unit is never inferred here. */
  counts?(): { kept: number; total: number };
  /** Field-picker options for the model (`LayerFilterModel.fields`). */
  fields?(): readonly {
    readonly value: string;
    readonly label: string;
    readonly numeric: boolean;
  }[];
  /** Re-validation transform owned by the surface: given the current
   *  committed-or-declared value, return the value aligned with the fresh
   *  snapshot. The store keeps the ownership/declaration commit rules;
   *  `filterRevalidate` is the public trigger. */
  revalidate?(current: LayerFilter | undefined): LayerFilter | undefined;
}

/** Internal per-map filter store. Not exported from the tier barrel and never
 *  mounted on `map.foliplus`: LayerApi is its only public face. */
interface FilterStore {
  /** Whether this layer has any host, declaration or persisted record. The
   *  lightweight LayerApi uses it as the layer-existence predicate for filter
   *  commands when no LayerController registry is mounted. */
  hasLayerState(layerId: string): boolean;
  /** Drop each host's memo and replay the committed filter for one layer.
   *  Content changes invalidate the feature snapshot behind every source;
   *  the store owns the host callbacks, so the caller does not need to know
   *  which surfaces are registered. */
  invalidateLayer(layerId: string): void;
  /** The registered source names for one layer, in registration order,
   *  followed by record-only names (a restored intent before host setup). */
  sources(layerId: string): readonly string[];
  /** The committed filter for one source (`undefined` = none). */
  getFilter(layerId: string, name: string): LayerFilter | undefined;
  /** Whether the user owns the slot (the declaration may not re-seed). */
  isOwned(layerId: string, name: string): boolean;
  /** Whether a host is registered for the slot. */
  hasHost(layerId: string, name: string): boolean;
  /** The author declaration captured for the slot (`undefined` = none). */
  getDeclaration(layerId: string, name: string): LayerFilter | undefined;
  /** Read one source: the user's committed value when they took the slot,
   *  else `declared`. Read-only — never writes, never touches the record. */
  resolve(
    layerId: string,
    name: string,
    declared: LayerFilter | undefined,
  ): LayerFilter | undefined;
  /** The model a filter panel renders for one source. */
  filterModel(layerId: string, name: string): LayerFilterModel;
  /** Swap the persistence adapter. A re-mounted controller on the same map
   *  gets the cached store but owns a different order doc — rebinding keeps a
   *  remount from reading the previous controller's doc. */
  setAdapter(adapter: FilterStoreAdapter): void;
  /** Release an adapter bound by `setAdapter`: when it is still the current
   *  one, the store falls back to its in-memory seam (no persistence). A later
   *  mount that has since rebound the store keeps its own adapter, so tearing
   *  down the previous control cannot cut the new one off. Control teardown
   *  calls this; the store itself has no lifecycle. */
  releaseAdapter(adapter: FilterStoreAdapter): void;
  /** Register a surface's variant bits for one layer. Keyed by (layerId,
   *  name), so two surfaces sharing a name on different layers never collide.
   *  A name is one layer-level channel: a second, different host for the same
   *  (layerId, name) is refused and the first stays active. Re-registering the
   *  exact same host is idempotent and returns the existing teardown. The
   *  returned disposer is the registration's own teardown, owned by the store:
   *  a whole-layer reset runs it so the registration's resources (and its map
   *  entry) cannot outlive the layer. `undefined` means refused. */
  registerHost(
    layerId: string,
    name: string,
    host: FilterSourceHost,
    dispose?: () => void,
  ): (() => void) | undefined;
  /** Remove a control's host entry without touching the stored value or
   *  declaration. The map-level store outlives a control; leaving the host in
   *  place would retain the destroyed manager (and its scan caches) and let a
   *  stale closure answer probes for a reused layer id. Pairs with
   *  `registerHost` on control teardown; a later re-register sees the same
   *  saved filter. No-op when the host is absent (idempotent teardown). */
  unregisterHost(layerId: string, name: string, host?: FilterSourceHost): void;
  /** Panel write path: normalize -> compare -> store -> apply. Returns
   *  whether the write was applied (false = a no-op the caller may skip its
   *  own side effects for). The change notification is the caller's
   *  (filterRuntime), never the store's. */
  setFilter(layerId: string, name: string, filter: LayerFilter | undefined): boolean;
  /** Recover a persisted filter without normalizing or applying it — the draw
   *  is the render path's job. Distinct from `setFilter` (a user operation:
   *  normalize + apply + ownership); `restore` writes value + owned and
   *  nothing else. */
  restore(layerId: string, name: string, filter: LayerFilter | undefined): void;
  /** Capture a surface's Python-declared starting filter. Not persisted — a
   *  declaration is a construction-time constant, and persisting it would let
   *  a stale one win over a newer control config. `reset(layerId, name)`
   *  returns the surface to this value. */
  setDeclaration(
    layerId: string,
    name: string,
    declared: LayerFilter | undefined,
  ): void;
  /** Factory reset. With `source`: drop that one namespace (an explicit
   *  Reset), leaving every other surface on the layer intact. Without
   *  `source`: drop the whole layer's intents (a layer delete, not a panel
   *  Reset — never call this from a Reset button). Repaint-free for a whole
   *  layer; the caller owns carrier teardown via its own `apply`. */
  reset(layerId: string, source?: string): boolean;
  /** Drop one source's persisted value AND its declaration without applying
   *  or publishing — the source (a data layer) is gone, and the caller owns
   *  the repaint (it clears the canvas itself). Distinct from `reset(layerId,
   *  source)`, which repaints the declaration; a departed source must not
   *  re-render the heatmap. No-op when the source has no record. */
  drop(layerId: string, source: string): boolean;
  /** Re-validate a source's filter against a snapshot-derived transform.
   *  Reads the current committed-or-declared value, applies `transform`, and
   *  if the result differs, updates the source (an owned slot keeps its
   *  ownership — a cleared-owned slot stays owned; a declaration-only slot
   *  follows the declaration, and a transform that empties it drops the
   *  declaration so the next seed re-establishes it). Returns whether the
   *  value changed. Never applies or publishes — the render path owns the
   *  repaint and the notification. */
  revalidate(
    layerId: string,
    name: string,
    transform?: (current: LayerFilter | undefined) => LayerFilter | undefined,
  ): boolean;
}

/** The node kinds of the order document. Derived from `ORDER_KIND` (kind.ts) so
 *  the vocabulary and the type are one definition — same rule as
 *  `LayerKind`/`LAYER_KIND`. */
type OrderKind = (typeof ORDER_KIND)[keyof typeof ORDER_KIND];

/** A branch kind: any order kind that opens a branch (folder/group). */
type BranchKind = Exclude<OrderKind, typeof ORDER_KIND.LAYER>;

/** One node of the order document. `name` is only set on folder/group nodes. */
interface OrderNode {
  kind: OrderKind;
  /** Parent node key; null means the role root level. */
  parent: string | null;
  /** Fractional sibling rank (lexicographic order within the same parent). */
  rank: string;
  /** Display name (folder/group only; a folder key is stable under rename). */
  name?: string;
  /** The user-deleted layer marker (tombstone); reversible by clearing it. */
  tombstone?: true;
  /** The role a folder branch belongs to. Required on folder nodes (an empty
   *  folder must still render in a role segment and do role-aware duplicate
   *  checks); forbidden on layer/group nodes, whose role is the registry's. */
  role?: LayerRole;
  /** Why this node sits at its current parent/rank. Two sources: declared =
   *  a foliplus read-time declaration, intent = a user panel action. Optional:
   *  a legacy saved node without it is read as intent (never moved by a late
   *  declaration), and an unrecognized value is dropped by `sanitizeOrderDoc`
   *  and read as intent too. Restoring the original layout is not a value here —
   *  it is derived from the doc matching the declaration layout. */
  assignment?: PlacementSource;
}

/** The persisted layer-order document: layout nodes only. User filter intent
 *  lives in the layer record (layers[id].filter), never here. */
interface OrderDoc {
  nodes: Record<string, OrderNode>;
}

/** One layer declaration as the panel receives it (CONF.data row, folded). */
interface LayerDeclaration {
  id: string;
  role: LayerRole;
  /** Author-declared folder display spelling (null = root). */
  folder?: string | null;
}

export type {
  PaneRole,
  LayerStylePatch,
  DelegatedStylePatch,
  StyleApply,
  LayerCarrier,
  PaneSpec,
  FilterKind,
  FilterExpr,
  LayerFilter,
  FilterRangeDimension,
  FilterEnumDimension,
  FilterDimension,
  LayerFilterModel,
  FilterNamespace,
  FilterRecord,
  FilterValue,
  LayerFilterState,
  ResolvedFilterIntent,
  FilterStoreAdapter,
  FilterSourceHost,
  FilterStore,
  OrderKind,
  BranchKind,
  OrderNode,
  OrderDoc,
  LayerDeclaration,
};
