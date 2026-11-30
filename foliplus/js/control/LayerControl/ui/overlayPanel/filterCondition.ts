// LayerControl UI — multi-condition identity, derivation and shape keys.
//
// The filter AST is the only source of truth. A condition's identity is its
// position in the TOP-LEVEL and/or children (path: [i]); a field is only a
// derived display value, never a lookup key. Same-field atoms stay distinct.
// Nested and/or subtrees are opaque rows in this slice: they are never expanded
// into deeper paths and are written back unchanged.
import {
  type FilterDimension,
  type FilterEnumOption,
  type LayerFilter,
  ORDER_KIND,
  filterKey,
} from "#core/layer/index.js";

/** A condition projected from a committed filter AST. */
type FilterConditionState = {
  /** [] = root node; [i] = top-level and/or child i. Never field-derived. */
  readonly path: readonly number[];
  /** Display-only; never used to locate a condition. */
  readonly field: string;
  /** The committed child, or undefined for an uncommitted placeholder row. */
  readonly value: LayerFilter | undefined;
  /** An opaque nested group: no body, no field editing, written back as-is. */
  readonly opaque?: boolean;
};

type DerivedConditions = {
  conditions: FilterConditionState[];
  combiner: "and" | "or" | null;
};

const isGroup = (
  filter: LayerFilter,
): filter is Extract<NonNullable<LayerFilter>, { kind: "and" | "or" }> =>
  filter?.kind === "and" || filter?.kind === "or";

const fieldOf = (filter: LayerFilter): string =>
  filter && (filter.kind === "atom" || filter.kind === "enum") ? filter.field : "";

/** Project the committed AST into display rows. Pure; never cached as state. */
const deriveConditions = (model: {
  filter?: LayerFilter;
  dimensions: readonly FilterDimension[];
}): DerivedConditions => {
  const filter = model.filter;
  if (isGroup(filter)) {
    return {
      combiner: filter.kind,
      conditions: filter.children.map((child, i) => ({
        path: [i],
        field: isGroup(child) ? "" : fieldOf(child),
        value: child,
        ...(isGroup(child) ? { opaque: true } : {}),
      })),
    };
  }
  if (filter) {
    return {
      combiner: null,
      conditions: [{ path: [], field: fieldOf(filter), value: filter }],
    };
  }
  return {
    combiner: null,
    conditions: [
      { path: [0], field: model.dimensions[0]?.field ?? "", value: undefined },
    ],
  };
};

/** Immutable set-at-path. Only top-level child paths are in scope. */
const selectCondition = (
  tree: LayerFilter | undefined,
  path: readonly number[],
  child: LayerFilter | undefined,
): LayerFilter | undefined => {
  if (path.length === 0) return child;
  if (path.length !== 1) return undefined;
  const i = path[0];
  if (isGroup(tree)) {
    if (i < 0 || i >= tree.children.length) return undefined;
    const children: LayerFilter[] = [...tree.children];
    children[i] = child as NonNullable<LayerFilter>;
    if (children.length === 1) return children[0];
    return {
      kind: tree.kind,
      children: children as NonNullable<LayerFilter>[],
    };
  }
  // Placeholder row committing its first child: default combiner is AND.
  if (i === 0 && child) return { kind: "and", children: [child] };
  return undefined;
};

/** Toggle the top-level combiner; children are kept byte-for-byte. */
const composeFilter = (
  tree: LayerFilter | undefined,
  combiner: "and" | "or",
): LayerFilter | undefined => {
  if (!isGroup(tree)) return tree;
  return { kind: combiner, children: [...tree.children] };
};

/** Cheap structural key, with a FULL enum option fingerprint (content + order). */
const fingerprint = (options: readonly FilterEnumOption[]): string =>
  options.map(o => `${o.value}=${o.label}`).join("|");

const dimensionShapeKey = (d: FilterDimension): string =>
  d.kind === "range"
    ? `range:${d.field}:${d.range[0]}:${d.range[1]}:${d.step}`
    : `enum:${d.field}:${d.options.length}:${d.truncated ? 1 : 0}:${d.multi ? 1 : 0}:${fingerprint(d.options)}`;

/** Identity + committed shape; same key => sync in place, no remount. */
/** Structural identity of the condition list — combiner + path slots only.
 *  Deliberately excludes field/value: those are display data synced in place,
 *  and remounting on every write would close popups and reset drag state. */
/** Identity + committed shape of the condition list (path, field, value). */
const conditionsShapeKey = (conditions: readonly FilterConditionState[]): string =>
  conditions
    .map(
      c =>
        `${c.path.join(".")}:${c.field}:${c.opaque ? ORDER_KIND.GROUP : filterKey(c.value)}`,
    )
    .join("|");

/** Structural projection used by reconcile: combiner + top-level slot count.
 *  Unlike conditionsShapeKey this ignores field/value writes, so typing or
 *  dragging a body syncs in place instead of remounting and losing its popup /
 *  pointer state. Adding or removing a condition or switching the combiner
 *  changes this key and forces a remount. */
const conditionStructureKey = (model: { filter?: LayerFilter }): string =>
  isGroup(model.filter)
    ? `${model.filter.kind}#${model.filter.children.length}`
    : "single";
export {
  composeFilter,
  conditionStructureKey,
  conditionsShapeKey,
  deriveConditions,
  dimensionShapeKey,
  selectCondition,
};
