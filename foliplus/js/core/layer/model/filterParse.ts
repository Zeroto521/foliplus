// core/layer/model/filterParse — the one schema gate for a filter AST.
//
// A filter crosses an untrusted boundary twice: JSON into the runtime (the
// stored intent record, a control's declared filter) and a JS caller into
// LayerApi.dispatch. Both directions used to own their own shape checks and
// disagreed, so a value the write gate accepted could vanish or change on the
// next reload. This module owns the shape, the op vocabulary and the depth
// cap once; every boundary asks the same function instead of trusting a cast.
// No DOM, no Leaflet, no evaluator: it only rebuilds a canonical AST or
// refuses the node.
import { FILTER_GROUP, FILTER_KIND, FILTER_OP, type FilterOp } from "./filterAst.js";
import type { FilterExpr, LayerFilter } from "./type.js";
import { isFiniteNumber } from "#core/value/index.js";
import { asObject } from "#platform/object.js";
import { isNonEmptyString, isString } from "#platform/string.js";

/** Deepest AST the gate accepts. A persisted document is hand-editable JSON,
 *  so the read path needs the same bound the write path always had: without
 *  it a deep chain overflows the stack while loading. One constant, both
 *  boundaries. */
const MAX_FILTER_DEPTH = 64;

/** The only ops a persisted filter may carry. Anything else is a record from
 *  another build (or a hand edit) and is dropped rather than re-meant. */
const FILTER_OPS: ReadonlySet<string> = new Set<string>(Object.values(FILTER_OP));

/** One gate answer: the canonical value, or a refusal. `value: undefined` is
 *  the legal "no filter"; a refusal stays distinct so the write boundary can
 *  answer `filter.invalidValue` instead of silently clearing. */
type FilterInput =
  | { readonly ok: true; readonly value: LayerFilter | undefined }
  | { readonly ok: false };

const INVALID: FilterInput = { ok: false };

/** Whether a node carries exactly the canonical fields for its kind/op. A
 *  canonical node is handed back by identity (the write path pins "no copy"
 *  and the freeze cache keys on the root); anything else is rebuilt. */
const hasOnlyKeys = (node: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(node).length === keys.length &&
  keys.every(key => Object.hasOwn(node, key));

/** Canonicalize one filter node through the runtime schema. The result is the
 *  value every boundary stores or reads: `and`/`or` wrappers with fewer than
 *  two children are folded (an empty one is refused), enum values are
 *  deduplicated, and an invalid node is refused whole, never partially
 *  applied: a filter that dropped one malformed child would silently widen a
 *  selection. */
const normalizeFilterInput = (raw: unknown, depth = 0): FilterInput => {
  if (raw === undefined) return { ok: true, value: undefined };
  const node = asObject(raw);
  if (depth > MAX_FILTER_DEPTH || node === null) {
    return INVALID;
  }
  if (node.kind === FILTER_KIND.ENUM) {
    if (!isNonEmptyString(node.field)) return INVALID;
    const values = node.values;
    if (
      !Array.isArray(values) ||
      values.length === 0 ||
      !values.every(isNonEmptyString)
    ) {
      return INVALID;
    }
    const unique = [...new Set(values)];
    if (
      unique.length === values.length &&
      hasOnlyKeys(node, ["kind", "field", "values"])
    ) {
      return { ok: true, value: node as FilterExpr };
    }
    return {
      ok: true,
      value: { kind: FILTER_KIND.ENUM, field: node.field, values: unique },
    };
  }
  if (node.kind === FILTER_KIND.ATOM) {
    if (!isNonEmptyString(node.field)) return INVALID;
    if (!isString(node.op) || !FILTER_OPS.has(node.op)) return INVALID;
    const op = node.op as FilterOp;
    if (op === FILTER_OP.BETWEEN) {
      const range = node.range;
      if (!Array.isArray(range) || range.length !== 2) return INVALID;
      const [lo, hi] = range;
      if (!isFiniteNumber(lo) || !isFiniteNumber(hi) || lo > hi) {
        return INVALID;
      }
      if (hasOnlyKeys(node, ["kind", "field", "op", "range"])) {
        return { ok: true, value: node as FilterExpr };
      }
      return {
        ok: true,
        value: { kind: FILTER_KIND.ATOM, field: node.field, op, range: [lo, hi] },
      };
    }
    if (op === FILTER_OP.EQ || op === FILTER_OP.NE) {
      const value = node.value;
      if (!isFiniteNumber(value)) return INVALID;
      if (hasOnlyKeys(node, ["kind", "field", "op", "value"])) {
        return { ok: true, value: node as FilterExpr };
      }
      return {
        ok: true,
        value: { kind: FILTER_KIND.ATOM, field: node.field, op, value },
      };
    }
    const values = node.values;
    if (
      !Array.isArray(values) ||
      values.length === 0 ||
      !values.every(isFiniteNumber)
    ) {
      return INVALID;
    }
    if (hasOnlyKeys(node, ["kind", "field", "op", "values"])) {
      return { ok: true, value: node as FilterExpr };
    }
    return {
      ok: true,
      value: {
        kind: FILTER_KIND.ATOM,
        field: node.field,
        op,
        values: values as number[],
      },
    };
  }
  if (node.kind === FILTER_GROUP.AND || node.kind === FILTER_GROUP.OR) {
    if (!Array.isArray(node.children)) return INVALID;
    const children: NonNullable<LayerFilter>[] = [];
    let isSame = true;
    for (const child of node.children) {
      const parsed = normalizeFilterInput(child, depth + 1);
      // One malformed child rejects the whole logical node: keeping the valid
      // siblings would apply half of the saved tree (an AND would silently
      // widen, an OR would narrow).
      if (!parsed.ok || parsed.value === undefined) return INVALID;
      if (parsed.value !== child) isSame = false;
      children.push(parsed.value);
    }
    // An empty logical node has no persisted meaning (the evaluator's empty
    // `and`/`or` identities do not survive the slot schema); a single child is
    // the child itself (no wrapper to carry).
    if (children.length === 0) return INVALID;
    if (children.length === 1) return { ok: true, value: children[0] };
    if (isSame && hasOnlyKeys(node, ["kind", "children"])) {
      return { ok: true, value: node as FilterExpr };
    }
    return { ok: true, value: { kind: node.kind, children } };
  }
  return INVALID;
};

/** The read-boundary answer: an unreadable node is `undefined` (= no filter),
 *  never a partially-applied condition. */
const parsePersistedFilter = (raw: unknown): LayerFilter | undefined => {
  const input = normalizeFilterInput(raw);
  return input.ok ? input.value : undefined;
};

export { normalizeFilterInput, parsePersistedFilter };
