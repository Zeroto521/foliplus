// core/value/classify — Shared value-classification breaks: the algorithms that split a set of
// numbers into N ordered class boundaries. Consumed today by HeatmapControl's
// hex-classification, and by LayerControl's value-based fill once that
// lands; the string protocol is stable so both sides stay in lockstep.
import { createLogger } from "#platform/log.js";
import { clamp } from "#platform/math.js";
import { isString } from "#platform/string.js";

const log = createLogger("classify");

/** The four classification methods this module knows how to compute. */
const METHOD = {
  JENKS: "jenks",
  QUANTILE: "quantile",
  EQUAL: "equal",
  HEADS: "heads",
} as const;

/** The closed set of method names this module implements. */
type ClassifyMethod = (typeof METHOD)[keyof typeof METHOD];

/** Every method in the order both style panels list it. The heatmap's
 *  template and LayerControl's fill row derive their option order from this
 *  one array, so the two panels cannot drift. */
const METHOD_ORDER: readonly ClassifyMethod[] = [
  METHOD.JENKS,
  METHOD.QUANTILE,
  METHOD.EQUAL,
  METHOD.HEADS,
];

/** Class-count vocabulary shared by every consumer of a classified scheme:
 *  the heatmap panel, the value-based fill row and the persistence validators.
 *  MIN/MAX bound the picker options; DEFAULT seeds a first configuration. */
const CLASS_COUNT = {
  MIN: 2,
  MAX: 9,
  DEFAULT: 6,
} as const;

/** Every legal class count, in display order. */
const CLASS_COUNT_VALUES: readonly number[] = Array.from(
  { length: CLASS_COUNT.MAX - CLASS_COUNT.MIN + 1 },
  (_, index) => CLASS_COUNT.MIN + index,
);

const CLASSIFY_METHODS: readonly string[] = METHOD_ORDER;

/** Whether `value` is one of the four method names — exact match, no trim
 *  and no case folding. A method is a protocol token, not a property key:
 *  unlike a GeoJSON field name, " equal " and "EQUAL" are different requests,
 *  and accepting either would let a record claim one algorithm while the
 *  classifier runs another. */
const isClassifyMethod = (value: unknown): value is ClassifyMethod =>
  isString(value) && CLASSIFY_METHODS.includes(value);

/** The two methods that read the `simple-statistics` CDN global. `equal` and
 *  `heads` are pure arithmetic, so a page that never loaded the script can
 *  still classify. */
const hasSimpleStatisticsDependency = (method: ClassifyMethod): boolean =>
  method === METHOD.JENKS || method === METHOD.QUANTILE;

/** Thrown when one of those methods runs on a page that never loaded
 *  `simple-statistics`. Callers can tell this apart from a recoverable
 *  failure (a palette name that degrades to the fallback color): the
 *  dependency is missing for the whole page, so re-rendering cannot fix it
 *  and the absence must be reported, not only degraded. */
class ClassifierDependencyError extends Error {}

/** Thrown when a caller asks for a method this module does not implement.
 *  A name outside the set used to fall into the equal split, so a stale or
 *  hand-edited record could claim one algorithm while the map ran another.
 *  Failing at the boundary is the only way that stays reported instead of
 *  silently re-meant. */
class ClassifyMethodError extends Error {}

/** Whether the `simple-statistics` global the classifier reads is present.
 *  `typeof` rather than a bare read: an unloaded CDN script leaves no
 *  binding at all, and reading one throws `ReferenceError` at the call site
 *  instead of returning false. */
const hasSimpleStatistics = (): boolean => typeof ss !== "undefined";

/**
 * Compute ordered class breaks for a set of values using the given method.
 *
 * Returns at least two breaks (lo, hi) for any non-empty input; empty input
 * yields an empty array. Breaks are monotonically non-decreasing so callers
 * can bisect them into class indices.
 */
const computeBreaks = (
  values: number[],
  numClasses: number,
  method: ClassifyMethod,
): number[] => {
  // The method is validated before anything else so an invalid config fails
  // the same way whatever the values: a caller must not learn that the method
  // is unrecognised only when the layer happens to have values.
  if (!isClassifyMethod(method)) {
    throw new ClassifyMethodError(
      log.msg(`unknown classification method: ${String(method)}`),
    );
  }
  if (values.length === 0) return [];
  const sorted = values.slice().sort((a, b) => a - b);
  const n = sorted.length;
  // One value is the only case the methods cannot split. Two already reach
  // the picker's own 2-9 floor, so a two-feature layer asking for two
  // classes must get two rather than one.
  if (n === 1) return [sorted[0], sorted[0]];
  // The dependency check comes after the one-value shortcut: a single value
  // needs no classifier at all, so an unloaded CDN script must not throw for
  // it.
  if (hasSimpleStatisticsDependency(method) && !hasSimpleStatistics()) {
    throw new ClassifierDependencyError(
      log.msg(`simple-statistics is not loaded; the ${method} method needs it`),
    );
  }
  // Two is the floor, not three: the picker's own contract is 2-9 on both
  // sides (HeatmapControl/control.py's num_classes and the fill ramp's classes), so
  // asking for two classes must build two. Forcing three made the request a
  // different request, and one the caller's color scale did not match,
  // since the scale asks for exactly the class count it was handed.
  numClasses = clamp(n, 2, numClasses);

  const lo = sorted[0];
  const hi = sorted[n - 1];

  // No `default` branch: the guard above already turned away everything outside
  // the four names. Leaving it out is what makes a method added to METHOD
  // without a branch here a *typecheck* error - computeBreaks would have no
  // return on that path - instead of a runtime backstop nothing can reach.
  switch (method) {
    case METHOD.JENKS: {
      try {
        const clusters = ss.ckmeans(values, numClasses);
        const breaks: number[] = [clusters[0][0]];
        clusters.forEach(c => breaks.push(c[c.length - 1]));
        return breaks;
      } catch {
        /* fall through */
      }
      return [lo, hi];
    }
    case METHOD.QUANTILE: {
      const breaks: number[] = [lo];
      for (let i = 1; i < numClasses; i++) {
        breaks.push(ss.quantileSorted(sorted, i / numClasses));
      }
      return breaks.concat(hi);
    }
    case METHOD.HEADS: {
      const breaks: number[] = [lo];
      for (let i = 1; i < numClasses; i++) {
        breaks.push(sorted[Math.min(Math.floor((i * n) / numClasses), n - 1)]);
      }
      return breaks.concat(hi);
    }
    case METHOD.EQUAL: {
      const step = (hi - lo) / numClasses;
      const breaks: number[] = [];
      for (let i = 0; i <= numClasses; i++) breaks.push(lo + step * i);
      return breaks;
    }
  }
};

/** Run `build` with `method`; when it fails only because a classification
 *  dependency is missing (a jenks/quantile method on a page that never loaded
 *  simple-statistics), retry with the equal method — which needs no dependency
 *  — and report the degradation through `onDegrade`. Any other error re-throws
 *  untouched, so a recoverable failure (a palette name that degrades) and a
 *  missing dependency stay distinct at the call site. */
const withDependencyFallback = <T>(
  method: ClassifyMethod,
  build: (method: ClassifyMethod) => T,
  onDegrade?: (err: ClassifierDependencyError) => void,
): T => {
  try {
    return build(method);
  } catch (err) {
    if (!(err instanceof ClassifierDependencyError)) throw err;
    onDegrade?.(err);
    return build(METHOD.EQUAL);
  }
};

export {
  CLASS_COUNT,
  CLASS_COUNT_VALUES,
  METHOD,
  METHOD_ORDER,
  computeBreaks,
  isClassifyMethod,
  withDependencyFallback,
};
export type { ClassifyMethod };
