// core/layer/model/persistedFilter — the pure schema gate for a persisted filter AST.
//
// A stored filter crosses from JSON into the runtime here: one reader owns the
// shape and the op vocabulary, and every consumer (the intent record, the
// control's declared filter, the filter panel) asks it instead of trusting a
// cast. No DOM, no Leaflet, no evaluator: this module only rebuilds a valid
// AST or refuses the node.
import {
  FILTER_KIND,
  FILTER_OP,
  type FilterOp,
  type LayerFilter,
} from "./filterAst.js";
import { isFiniteNumber } from "#core/value/index.js";

/** The only ops a persisted filter may carry. Anything else is a record from
 *  another build (or a hand edit) and is dropped rather than re-meant. */
const FILTER_OPS: ReadonlySet<string> = new Set<string>(Object.values(FILTER_OP));

/** Read one persisted filter node through a runtime schema. An invalid node
 *  is `undefined` (= no filter), never a partially-applied condition: a
 *  filter that dropped one malformed child would silently widen a selection. */
const parsePersistedFilter = (raw: unknown): LayerFilter => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const node = raw as Record<string, unknown>;
  if (node.kind === FILTER_KIND.ENUM) {
    if (typeof node.field !== "string" || !node.field) return undefined;
    const values = node.values;
    if (
      !Array.isArray(values) ||
      values.length === 0 ||
      !values.every(v => typeof v === "string" && v.length > 0)
    ) {
      return undefined;
    }
    return { kind: FILTER_KIND.ENUM, field: node.field, values: [...new Set(values)] };
  }
  if (node.kind === FILTER_KIND.ATOM) {
    if (typeof node.field !== "string" || !node.field) return undefined;
    if (typeof node.op !== "string" || !FILTER_OPS.has(node.op)) return undefined;
    const op = node.op as FilterOp;
    if (op === FILTER_OP.BETWEEN) {
      const range = node.range;
      if (!Array.isArray(range) || range.length !== 2) return undefined;
      const [lo, hi] = range;
      if (!isFiniteNumber(lo) || !isFiniteNumber(hi) || lo > hi) {
        return undefined;
      }
      return { kind: FILTER_KIND.ATOM, field: node.field, op, range: [lo, hi] };
    }
    if (op === FILTER_OP.EQ || op === FILTER_OP.NE) {
      const value = node.value;
      if (!isFiniteNumber(value)) return undefined;
      return { kind: FILTER_KIND.ATOM, field: node.field, op, value };
    }
    const values = node.values;
    if (
      !Array.isArray(values) ||
      values.length === 0 ||
      !values.every(isFiniteNumber)
    ) {
      return undefined;
    }
    return {
      kind: FILTER_KIND.ATOM,
      field: node.field,
      op,
      values: values as number[],
    };
  }
  if (node.kind === "and" || node.kind === "or") {
    if (!Array.isArray(node.children)) return undefined;
    const children: NonNullable<LayerFilter>[] = [];
    for (const child of node.children) {
      const parsed = parsePersistedFilter(child);
      // One malformed child rejects the whole logical node: keeping the valid
      // siblings would apply half of the saved tree (an AND would silently
      // widen, an OR would narrow).
      if (parsed === undefined) return undefined;
      children.push(parsed);
    }
    // Empty logical nodes are "no filter" in this schema; a single child is
    // the child itself (no wrapper to carry).
    if (children.length === 0) return undefined;
    if (children.length === 1) return children[0];
    return { kind: node.kind, children };
  }
  return undefined;
};

export { parsePersistedFilter };
