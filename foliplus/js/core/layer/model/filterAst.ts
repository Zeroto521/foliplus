// core/layer/model/filterAst — the filter AST data shape and its vocabulary.
//
// The AST is persisted data (LayerDoc.layers[id].filter[source]), so model owns the shape and
// the tables that spell it. resolve/filterEval owns the parser and the evaluator
// that read and write it; keeping the shape here means a data document never
// depends on a parser, and the dependency runs resolve -> model.

/** The three leaf/dimension kinds persisted in filters and offered to panels.
 *  Only this table spells the strings; consumers use the named constants. */
const FILTER_KIND = {
  ENUM: "enum",
  RANGE: "range",
  ATOM: "atom",
} as const;

type FilterKind = (typeof FILTER_KIND)[keyof typeof FILTER_KIND];

/** The four atom ops persisted in filters. Only this table spells the strings;
 *  the union type and the runtime validator both derive from it. Both
 *  evaluator switches assert exhaustiveness with `never`, so adding a value
 *  here is a compile error until each switch decides how it matches. */
const FILTER_OP = {
  BETWEEN: "between",
  EQ: "eq",
  NE: "ne",
  IN: "in",
} as const;

type FilterOp = (typeof FILTER_OP)[keyof typeof FILTER_OP];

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

/** Roots already deep-frozen by `deepFreezeFilter`: repeated filter/slot/model
 *  reads hit this O(1) path instead of walking the tree again. */
const deeplyFrozenFilters = new WeakSet<object>();

/** Deep-freeze a filter AST in place and return the same reference. The write
 *  and read boundaries call this once per AST: hosts hand off ownership of a
 *  normalized tree, declarations and persisted values are frozen before they
 *  escape, and repeated reads reuse the same frozen reference (no copy). Only
 *  roots this function has already frozen deeply take the cache shortcut, so a
 *  merely shallow-frozen input still has its nested nodes/arrays frozen.
 *  Overloads preserve absence: an `undefined` input stays `undefined`, a
 *  present filter stays a present filter (the write path never re-introduces a
 *  "no filter" it did not carry). */
function deepFreezeFilter(filter: LayerFilter): LayerFilter;
function deepFreezeFilter(filter: LayerFilter | undefined): LayerFilter | undefined;
function deepFreezeFilter(filter: LayerFilter | undefined): LayerFilter | undefined {
  if (filter === undefined) return undefined;
  if (deeplyFrozenFilters.has(filter)) return filter;
  const seen = new WeakSet<object>();
  const visit = (value: unknown): void => {
    if (value === null || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
    } else {
      for (const item of Object.values(value)) visit(item);
    }
    Object.freeze(value);
  };
  visit(filter);
  deeplyFrozenFilters.add(filter);
  return filter;
}

export { FILTER_KIND, FILTER_OP, deepFreezeFilter };
export type {
  FilterDimension,
  FilterEnumDimension,
  FilterExpr,
  FilterKind,
  FilterOp,
  FilterRangeDimension,
  LayerFilter,
  LayerFilterModel,
};
