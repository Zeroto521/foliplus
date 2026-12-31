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
//
// A string at a slot root is rejected as legacy source: it is indistinguishable
// from the old arrow-function config, so the config fails loudly at compile
// time instead of silently normalizing to a constant. String literals remain
// legal inside an expression tree.
import { createLogger } from "#platform/log.js";
import { asObject } from "#platform/object.js";
import { isSafeKey } from "#platform/protoSafe.js";

const log = createLogger("foliplus");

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

/** A slot root cannot be a bare string: that shape is the legacy arrow-source
 *  config and is rejected at compile time instead of read as a constant. */
type NormalizerSlot = Exclude<NormalizerExpr, string>;

/** The fixed expression `$op` set, as one single source of the operator
 *  strings. A normalizer is authored through CONFIG (a provider's persisted
 *  JSON), so these values cross the JS boundary and are compared at runtime by
 *  the evaluator's switch — the vocabulary rule for cross-boundary values. The
 *  `Op` type is derived so the operator spelling cannot drift from the table. */
const OP = {
  GET: "$get",
  INDEX: "$index",
  FIRST: "$first",
  LAST: "$last",
  MAP: "$map",
  COALESCE: "$coalesce",
  DEFAULT: "$default",
  CONCAT: "$concat",
  TO_STRING: "$toString",
  TO_NUMBER: "$toNumber",
  OBJECT: "$object",
  ARRAY: "$array",
} as const;
type Op = (typeof OP)[keyof typeof OP];

/** Runtime membership guard for a CONFIG-authored `$op` key: the evaluator
 *  compiles only known operators and rejects the rest up front, so the switch
 *  below is exhaustive over `Op`. */
const isOp = (value: string): value is Op =>
  (Object.values(OP) as readonly string[]).includes(value);

/** The three response normalizers a provider may declare. Each slot is one
 *  expression; an absent slot keeps the provider's default (no normalizer). */
interface NormalizerSpec {
  readonly suggest?: NormalizerSlot;
  readonly search?: NormalizerSlot;
  readonly reverse?: NormalizerSlot;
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
  readonly suggest?: (response: unknown) => NormalizeResult;
  readonly search?: (response: unknown) => NormalizeResult;
  readonly reverse?: (response: unknown) => NormalizeResult;
}

/** Upper bounds on a CONFIG-authored expression, so a malicious or accidental
 *  record cannot make the compiler or the per-response walk unbounded. */
const MAX_NODES = 256;
const MAX_DEPTH = 32;
const MAX_PATH_LENGTH = 512;

/** One parsed `$get` path segment: a property name or an array index. */
type Segment = string | number;

/** A compiled expression: a pure walk over one response value. */
type EvalExpr = (response: unknown) => unknown;

/** Shared state for one compile: the node counter across every slot, the
 *  depth travels on the stack, and the optional provider id names the CONFIG
 *  that failed in the message. */
interface CompileContext {
  nodes: number;
  readonly providerId: string | undefined;
}

const fail: (path: readonly string[], message: string, providerId?: string) => never = (
  path,
  message,
  providerId,
) => {
  // unreachable: every caller roots the path at "normalize", so join is never empty
  /* v8 ignore next */
  const where = path.join(".") || "normalize";
  if (providerId !== undefined) {
    throw new Error(
      log.msg(
        `invalid normalizer spec for provider "${providerId}": ${where}: ${message}`,
      ),
    );
  }
  throw new Error(log.msg(`invalid normalizer at ${where}: ${message}`));
};

const rejectSource: (path: readonly string[], providerId?: string) => never = (
  path,
  providerId,
) => {
  // unreachable: every caller roots the path at "normalize", so join is never empty
  /* v8 ignore next */
  const where = path.join(".") || "normalize";
  if (providerId !== undefined) {
    throw new Error(
      log.msg(
        `invalid normalizer spec for provider "${providerId}": ${where} must be a declarative expression, not source`,
      ),
    );
  }
  throw new Error(
    log.msg(
      `invalid normalizer at ${where}: must be a declarative expression, not source`,
    ),
  );
};

/** Parse `$.a.b[0]` into segments. Own-property reads only; the forbidden names
 *  are rejected here so the evaluator never has to re-check a key. */
const parsePath = (
  path: unknown,
  at: readonly string[],
  providerId?: string,
): Segment[] => {
  if (typeof path !== "string" || !path.startsWith("$")) {
    fail(at, '$get path must be a string starting with "$"', providerId);
  }
  const source: string = path;
  if (source.length > MAX_PATH_LENGTH) {
    fail(at, `$get path is longer than ${MAX_PATH_LENGTH}`, providerId);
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
      if (key === "") fail(at, "empty path segment", providerId);
      if (!isSafeKey(key)) {
        fail(at, `forbidden path segment "${key}"`, providerId);
      }
      segments.push(key);
      i = end;
    } else if (source[i] === "[") {
      const close = source.indexOf("]", i);
      if (close < 0) fail(at, "unclosed index in path", providerId);
      const raw = source.slice(i + 1, close);
      if (!/^\d+$/.test(raw)) {
        fail(at, `index must be a non-negative integer, got "${raw}"`, providerId);
      }
      segments.push(Number(raw));
      i = close + 1;
    } else {
      fail(at, `unexpected "${source[i]}" in path`, providerId);
    }
  }
  return segments;
};

/** Read one own-property path from an arbitrary value; any non-container hop
 *  answers undefined instead of throwing. */
const readPath = (response: unknown, segments: readonly Segment[]): unknown => {
  let value: unknown = response;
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
  ctx: CompileContext,
  depth: number,
): EvalExpr => {
  const { providerId } = ctx;
  if (depth > MAX_DEPTH) {
    fail(at, `expression is deeper than ${MAX_DEPTH}`, providerId);
  }
  ctx.nodes += 1;
  if (ctx.nodes > MAX_NODES) {
    fail(at, `expression has more than ${MAX_NODES} nodes`, providerId);
  }
  if (expr === null) return () => null;
  if (typeof expr === "string") return () => expr;
  if (typeof expr === "boolean") return () => expr;
  if (typeof expr === "number") {
    if (!Number.isFinite(expr)) fail(at, "numbers must be finite", providerId);
    return () => expr;
  }
  if (typeof expr === "function") {
    fail(at, "functions are not expressions", providerId);
  }
  if (typeof expr !== "object") {
    fail(at, "unsupported expression value", providerId);
  }
  if (Array.isArray(expr)) {
    fail(at, "bare arrays are not expressions; use $array", providerId);
  }
  const record = expr as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!isSafeKey(key)) {
      fail(at, `forbidden key "${key}"`, providerId);
    }
  }
  const keys = Object.keys(record);
  if (keys.length !== 1 || !keys[0].startsWith("$")) {
    fail(at, "an expression object must have exactly one $op key", providerId);
  }
  const op = keys[0];
  if (!isOp(op)) {
    return fail(at, `unknown $op "${op}"`, providerId);
  }
  const arg = record[op];
  const child = (value: unknown, index?: number): EvalExpr =>
    compileExpr(
      value,
      index === undefined ? at : [...at, String(index)],
      ctx,
      depth + 1,
    );
  switch (op) {
    case OP.GET: {
      const segments = parsePath(arg, at, providerId);
      return response => readPath(response, segments);
    }
    case OP.INDEX: {
      if (!Array.isArray(arg) || arg.length !== 2) {
        fail(at, "$index takes [expression, index]", providerId);
      }
      const index = arg[1];
      if (!Number.isInteger(index) || index < 0) {
        fail(at, "$index index must be a non-negative integer", providerId);
      }
      const source = child(arg[0], 0);
      return response => {
        const value = source(response);
        return Array.isArray(value) && index < value.length ? value[index] : undefined;
      };
    }
    case OP.FIRST: {
      const source = child(arg);
      return response => {
        const value = source(response);
        return Array.isArray(value) && value.length > 0 ? value[0] : undefined;
      };
    }
    case OP.LAST: {
      const source = child(arg);
      return response => {
        const value = source(response);
        return Array.isArray(value) && value.length > 0
          ? value[value.length - 1]
          : undefined;
      };
    }
    case OP.MAP: {
      const entries = asObject(arg);
      if (entries === null) {
        fail(at, "$map takes { from, to }", providerId);
      }
      const mapKeys = Object.keys(entries);
      if (
        mapKeys.length !== 2 ||
        !mapKeys.includes("from") ||
        !mapKeys.includes("to")
      ) {
        fail(at, "$map takes exactly { from, to }", providerId);
      }
      const from = child(entries.from, 0);
      const to = child(entries.to, 1);
      return response => {
        const source = from(response);
        if (!Array.isArray(source)) return [];
        const out: unknown[] = [];
        for (const item of source) out.push(to(item));
        return out;
      };
    }
    case OP.COALESCE: {
      if (!Array.isArray(arg)) {
        fail(at, "$coalesce takes an array", providerId);
      }
      const parts = (arg as unknown[]).map((part, i) => child(part, i));
      return response => {
        for (const part of parts) {
          const value = part(response);
          if (value !== null && value !== undefined) return value;
        }
        return undefined;
      };
    }
    case OP.DEFAULT: {
      if (!Array.isArray(arg) || arg.length !== 2) {
        fail(at, "$default takes [expression, fallback]", providerId);
      }
      const value = child(arg[0], 0);
      const fallback = child(arg[1], 1);
      return response => value(response) ?? fallback(response);
    }
    case OP.CONCAT: {
      if (!Array.isArray(arg)) {
        fail(at, "$concat takes an array", providerId);
      }
      const parts = (arg as unknown[]).map((part, i) => child(part, i));
      return response => parts.map(part => stringOf(part(response))).join("");
    }
    case OP.TO_STRING: {
      const source = child(arg);
      return response => {
        const value = source(response);
        return typeof value === "string" ||
          typeof value === "number" ||
          typeof value === "boolean"
          ? String(value)
          : undefined;
      };
    }
    case OP.TO_NUMBER: {
      const source = child(arg);
      return response => numberOf(source(response));
    }
    case OP.OBJECT: {
      const fieldsRecord = asObject(arg);
      if (fieldsRecord === null) {
        fail(at, "$object takes an object of expressions", providerId);
      }
      const fields = Object.entries(fieldsRecord).map(([key, value]) => {
        if (!isSafeKey(key)) {
          fail(at, `forbidden key "${key}"`, providerId);
        }
        return [key, child(value, undefined)] as const;
      });
      return response => {
        const out: Record<string, unknown> = {};
        for (const [key, read] of fields) out[key] = read(response);
        return out;
      };
    }
    case OP.ARRAY: {
      if (!Array.isArray(arg)) {
        fail(at, "$array takes an array", providerId);
      }
      const parts = (arg as unknown[]).map((part, i) => child(part, i));
      return response => parts.map(part => part(response));
    }
  }
};

/** Run one compiled slot over a response, turning a hostile value's throw into
 *  a reported error instead of escaping the render. */
const runner =
  (expr: EvalExpr, slot: string) =>
  (response: unknown): NormalizeResult => {
    try {
      return { ok: true, value: expr(response) };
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
const compileNormalizer = (
  spec: NormalizerSpec,
  providerId?: string,
): CompiledNormalizer => {
  const record = asObject(spec);
  if (record === null) {
    return fail(["normalize"], "expected an object", providerId);
  }
  for (const key of Object.keys(record)) {
    if (!isSafeKey(key)) {
      fail(["normalize", key], `forbidden key "${key}"`, providerId);
    }
    if (key !== "suggest" && key !== "search" && key !== "reverse") {
      fail(["normalize", key], `unknown normalizer slot "${key}"`, providerId);
    }
  }
  const ctx: CompileContext = { nodes: 0, providerId };
  const slot = (name: "suggest" | "search" | "reverse") => {
    const value = record[name];
    if (value === undefined) return undefined;
    const at = ["normalize", name];
    // Old configs wrote an arrow-function source string per slot. Such a value
    // is rejected at config time, never coerced to a constant string result.
    if (typeof value === "string") rejectSource(at, providerId);
    return runner(compileExpr(value, at, ctx, 0), name);
  };
  return Object.freeze({
    suggest: slot("suggest"),
    search: slot("search"),
    reverse: slot("reverse"),
  });
};

export { compileNormalizer };
export type { NormalizerSpec };
