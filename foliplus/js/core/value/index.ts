// core/value/index — the value-domain barrel.
//
// The six value modules (classify, field, finite, palette, ramp, valueKind)
// form a self-contained subgraph: ramp pulls classify/field/palette, finite is a
// leaf, and nothing outside core/value/ is reached. The string gate lives in
// platform/string.ts (the lowest tier) and is re-exported here directly, so the
// barrel keeps the same export surface without a forwarding module. This barrel
// forwards their public names
// unchanged so a consumer may import #core/value/index.js instead of five deep
// paths. The shared row
// builders live in ui/rampForm (chrome, not domain); the individual modules
// stay the source of truth and this file adds no names of its own.
export {
  CLASS_COUNT,
  CLASS_COUNT_VALUES,
  METHOD,
  METHOD_ORDER,
  computeBreaks,
  isClassifyMethod,
  withDependencyFallback,
} from "./classify.js";
export type { ClassifyMethod } from "./classify.js";
// `forgetInferredKind` is a control-wiring hook, re-exported here only
// because scan-registry publishes every #core name a component imports from
// the domain barrel; it is not a host-facing LayerApi method.
export {
  categoricalPropertiesKeys,
  forgetInferredKind,
  inferFieldKind,
  isCategoryValue,
  isInternalProperty,
  leafProperties,
  numericPropertiesKeys,
  resolveField,
} from "./field.js";
export { isFiniteNumber } from "./finite.js";
export { isNonBlankString, isNonEmptyString, isString } from "#platform/string.js";
export {
  CATEGORY_SCHEMES,
  DEFAULT_SCHEMES,
  SCHEME_FALLBACK_COLOR,
  getCategoryColors,
  getColorScale,
  safeColorScale,
} from "./palette.js";
export type { DefaultScheme } from "./palette.js";
export {
  buildCategoryRamp,
  buildRamp,
  categoryLabel,
  colorFor,
  leafPropertyValue,
} from "./ramp.js";
export { VALUE_KIND, isValueKind, isCategoryKind } from "./valueKind.js";
export type { ValueKind } from "./valueKind.js";
export type { FeatureCarrier } from "./field.js";
