// core/geocode/normalizer — the closed declarative normalizer: one JSON schema,
// parsed and validated into pure evaluators (no eval, no Function, no import).
//
// A custom geocode provider used to declare its response normalizer as an
// arrow-function source string, eval'd once per provider construction. That is
// code authored through CONFIG: the string could call anything the page can.
// This module is the replacement: a small total expression language over the
// response value, with a fixed `$op` set. The Python side validates the same
// schema at the source, so a provider cannot ship a string where an expression
// belongs.
//
// The evaluator is total over arbitrary JSON: a missing path, a non-array
// `$map` source or a non-numeric `$toNumber` answer `undefined` instead of
// throwing. Only a hostile non-JSON value (a throwing getter) can fail, and that
// is caught per slot and reported as a NormalizeResult error.

/** One normalizer expression. JSON-serialisable by construction: literals and
 *  the fixed `$op` set below; there is deliberately no string-code form. */
type NormalizerExpr =
  | string
  | number
  | boolean
  | null
  | { readonly $get: string }
  | { readonly $index: readonly [NormalizerExpr, number] }
  | { readonly $first: NormalizerExpr }
  | { readonly $last: NormalizerExpr }
  | {
      readonly $map: {
        readonly from: NormalizerExpr;
        readonly to: NormalizerExpr;
      };
    }
  | { readonly $coalesce: readonly NormalizerExpr[] }
  | { readonly $default: readonly [NormalizerExpr, NormalizerExpr] }
  | { readonly $concat: readonly NormalizerExpr[] }
  | { readonly $toString: NormalizerExpr }
  | { readonly $toNumber: NormalizerExpr }
  | { readonly $object: Readonly<Record<string, NormalizerExpr>> }
  | { readonly $array: readonly NormalizerExpr[] };

/** The three response normalizers a provider may declare. Each slot is one
 *  expression; an absent slot keeps the provider's default (no normalizer). */
interface NormalizerSpec {
  readonly suggest?: NormalizerExpr;
  readonly search?: NormalizerExpr;
  readonly reverse?: NormalizerExpr;
}

/** A compile-time or evaluation failure, located by slot/field path. */
interface NormalizerError {
  readonly path: readonly string[];
  readonly message: string;
}

/** One evaluation answer: the value, or why the walk could not produce it. */
type NormalizeResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: NormalizerError };

/** One compiled normalizer: the three slots, each a pure response walker.
 *  Compiled once per provider config and reused for every response. */
interface CompiledNormalizer {
  readonly suggest?: (data: unknown) => NormalizeResult;
  readonly search?: (data: unknown) => NormalizeResult;
  readonly reverse?: (data: unknown) => NormalizeResult;
}

/** Upper bounds on a CONFIG-authored expression, so a malicious or accidental
 *  record cannot make the compiler or the per-response walk unbounded. */
const MAX_NODES = 256;
const MAX_DEPTH = 32;
const MAX_PATH_LENGTH = 512;

/** Names that would turn a data read into a prototype write. Rejected as path
 *  segments and as `$object` keys. */
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

/** One parsed `$get` path segment: a property name or an array index. */
type Segment = string | number;

/** A compiled expression: a pure walk over one response value. */
type EvalExpr = (data: unknown) => unknown;

/** The shared node counter for one compile; the depth travels on the stack. */
interface Budget {
  nodes: number;
}

const fail: (path: readonly string[], message: string) => never = (path, message) => {
  throw new Error(
    `[foliplus] invalid normalizer at ${path.join(".") || "normalize"}: ${message}`,
  );
};

/** Parse `$.a.b[0]` into segments. Own-property reads only; the forbidden names
 *  are rejected here so the evaluator never has to re-check a key. */
const parsePath = (path: unknown, at: readonly string[]): Segment[] => {
  if (typeof path !== "string" || !path.startsWith("$")) {
    fail(at, '$get path must be a string starting with "$"');
  }
  const source: string = path;
  if (source.length > MAX_PATH_LENGTH) {
    fail(at, `$get path is longer than ${MAX_PATH_LENGTH}`);
  }
  const segments: Segment[] = [];
  let i = 1;
  while (i < source.length) {
    if (source[i] === ".") {
      let end = i + 1;
      while (end < source.length && source[end] !== "." && source[end] !== "[") {
        end += 1;
      }
      const key = source.slice(i + 1, end);
      if (key === "") fail(at, "empty path segment");
      if (FORBIDDEN_KEYS.has(key)) fail(at, `forbidden path segment "${key}"`);
      segments.push(key);
      i = end;
    } else if (source[i] === "[") {
      const close = source.indexOf("]", i);
      if (close < 0) fail(at, "unclosed index in path");
      const raw = source.slice(i + 1, close);
      if (!/^\d+$/.test(raw)) {
        fail(at, `index must be a non-negative integer, got "${raw}"`);
      }
      segments.push(Number(raw));
      i = close + 1;
    } else {
      fail(at, `unexpected "${source[i]}" in path`);
    }
  }
  return segments;
};

/** Read one own-property path from an arbitrary value; any non-container hop
 *  answers undefined instead of throwing. */
const readPath = (data: unknown, segments: readonly Segment[]): unknown => {
  let value: unknown = data;
  for (const segment of segments) {
    if (value === null || typeof value !== "object") return undefined;
    if (typeof segment === "number") {
      if (!Array.isArray(value) || segment >= value.length) return undefined;
      value = value[segment];
    } else {
      if (!Object.hasOwn(value, segment)) return undefined;
      value = (value as Record<string, unknown>)[segment];
    }
  }
  return value;
};

/** String form used by `$concat`/`$toString`: primitives only, everything else
 *  is empty. */
const stringOf = (value: unknown): string =>
  typeof value === "string"
    ? value
    : typeof value === "number" || typeof value === "boolean"
      ? String(value)
      : "";

/** Number form used by `$toNumber`: finite numbers and non-empty numeric
 *  strings only. */
const numberOf = (value: unknown): number | undefined => {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isNaN(parsed) ? undefined : parsed;
  }
  return undefined;
};

/** Validate and compile one operand expression. */
const compileExpr = (
  expr: unknown,
  at: readonly string[],
  budget: Budget,
  depth: number,
): EvalExpr => {
  if (depth > MAX_DEPTH) fail(at, `expression is deeper than ${MAX_DEPTH}`);
  budget.nodes += 1;
  if (budget.nodes > MAX_NODES) {
    fail(at, `expression has more than ${MAX_NODES} nodes`);
  }
  if (expr === null) return () => null;
  if (typeof expr === "string") return () => expr;
  if (typeof expr === "boolean") return () => expr;
  if (typeof expr === "number") {
    if (!Number.isFinite(expr)) fail(at, "numbers must be finite");
    return () => expr;
  }
  if (typeof expr === "function") fail(at, "functions are not expressions");
  if (typeof expr !== "object") fail(at, "unsupported expression value");
  if (Array.isArray(expr)) fail(at, "bare arrays are not expressions; use $array");
  const record = expr as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (FORBIDDEN_KEYS.has(key)) fail(at, `forbidden key "${key}"`);
  }
  const keys = Object.keys(record);
  if (keys.length !== 1 || !keys[0].startsWith("$")) {
    fail(at, "an expression object must have exactly one $op key");
  }
  const op = keys[0];
  const arg = record[op];
  const child = (value: unknown, index?: number): EvalExpr =>
    compileExpr(
      value,
      index === undefined ? at : [...at, String(index)],
      budget,
      depth + 1,
    );
  switch (op) {
    case "$get": {
      const segments = parsePath(arg, at);
      return data => readPath(data, segments);
    }
    case "$index": {
      if (!Array.isArray(arg) || arg.length !== 2) {
        fail(at, "$index takes [expression, index]");
      }
      const index = arg[1];
      if (!Number.isInteger(index) || index < 0) {
        fail(at, "$index index must be a non-negative integer");
      }
      const source = child(arg[0], 0);
      return data => {
        const value = source(data);
        return Array.isArray(value) && index < value.length ? value[index] : undefined;
      };
    }
    case "$first": {
      const source = child(arg);
      return data => {
        const value = source(data);
        return Array.isArray(value) && value.length > 0 ? value[0] : undefined;
      };
    }
    case "$last": {
      const source = child(arg);
      return data => {
        const value = source(data);
        return Array.isArray(value) && value.length > 0
          ? value[value.length - 1]
          : undefined;
      };
    }
    case "$map": {
      if (arg === null || typeof arg !== "object" || Array.isArray(arg)) {
        fail(at, "$map takes { from, to }");
      }
      const entries = arg as Record<string, unknown>;
      const mapKeys = Object.keys(entries);
      if (
        mapKeys.length !== 2 ||
        !mapKeys.includes("from") ||
        !mapKeys.includes("to")
      ) {
        fail(at, "$map takes exactly { from, to }");
      }
      const from = child(entries.from, 0);
      const to = child(entries.to, 1);
      return data => {
        const source = from(data);
        if (!Array.isArray(source)) return [];
        const out: unknown[] = [];
        for (const item of source) out.push(to(item));
        return out;
      };
    }
    case "$coalesce": {
      if (!Array.isArray(arg)) fail(at, "$coalesce takes an array");
      const parts = (arg as unknown[]).map((part, i) => child(part, i));
      return data => {
        for (const part of parts) {
          const value = part(data);
          if (value !== null && value !== undefined) return value;
        }
        return undefined;
      };
    }
    case "$default": {
      if (!Array.isArray(arg) || arg.length !== 2) {
        fail(at, "$default takes [expression, fallback]");
      }
      const value = child(arg[0], 0);
      const fallback = child(arg[1], 1);
      return data => value(data) ?? fallback(data);
    }
    case "$concat": {
      if (!Array.isArray(arg)) fail(at, "$concat takes an array");
      const parts = (arg as unknown[]).map((part, i) => child(part, i));
      return data => parts.map(part => stringOf(part(data))).join("");
    }
    case "$toString": {
      const source = child(arg);
      return data => {
        const value = source(data);
        return typeof value === "string" ||
          typeof value === "number" ||
          typeof value === "boolean"
          ? String(value)
          : undefined;
      };
    }
    case "$toNumber": {
      const source = child(arg);
      return data => numberOf(source(data));
    }
    case "$object": {
      if (arg === null || typeof arg !== "object" || Array.isArray(arg)) {
        fail(at, "$object takes an object of expressions");
      }
      const fields = Object.entries(arg as Record<string, unknown>).map(
        ([key, value]) => {
          if (FORBIDDEN_KEYS.has(key)) fail(at, `forbidden key "${key}"`);
          return [key, child(value, undefined)] as const;
        },
      );
      return data => {
        const out: Record<string, unknown> = {};
        for (const [key, read] of fields) out[key] = read(data);
        return out;
      };
    }
    case "$array": {
      if (!Array.isArray(arg)) fail(at, "$array takes an array");
      const parts = (arg as unknown[]).map((part, i) => child(part, i));
      return data => parts.map(part => part(data));
    }
    default:
      return fail(at, `unknown $op "${op}"`);
  }
};

/** Run one compiled slot over a response, turning a hostile value's throw into
 *  a reported error instead of escaping the render. */
const runner =
  (expr: EvalExpr, slot: string) =>
  (data: unknown): NormalizeResult => {
    try {
      return { ok: true, value: expr(data) };
    } catch (error) {
      return {
        ok: false,
        error: {
          path: [slot],
          message: error instanceof Error ? error.message : String(error),
        },
      };
    }
  };

/** Validate one spec and compile its slots. Throws on any malformed slot: an
 *  invalid CONFIG is the map author's error and must fail at initialization,
 *  not silently at the first suggestion. */
const compileNormalizer = (spec: NormalizerSpec): CompiledNormalizer => {
  if (spec === null || typeof spec !== "object" || Array.isArray(spec)) {
    throw new Error("[foliplus] invalid normalizer: expected an object");
  }
  const record = spec as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (FORBIDDEN_KEYS.has(key)) fail(["normalize", key], `forbidden key "${key}"`);
    if (key !== "suggest" && key !== "search" && key !== "reverse") {
      fail(["normalize", key], `unknown normalizer slot "${key}"`);
    }
  }
  const budget: Budget = { nodes: 0 };
  const slot = (name: "suggest" | "search" | "reverse") => {
    const value = record[name];
    if (value === undefined) return undefined;
    return runner(compileExpr(value, ["normalize", name], budget, 0), name);
  };
  return Object.freeze({
    suggest: slot("suggest"),
    search: slot("search"),
    reverse: slot("reverse"),
  });
};

export { compileNormalizer };
export type { CompiledNormalizer, NormalizerSpec };
