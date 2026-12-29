// core/label — the label pair: collision geometry, field resolution. Consumers
// import one barrel instead of two sibling modules.
export { HIDE_OVERLAP, planVisible, withinRect } from "./labelCollision.js";
export type { Box } from "./labelCollision.js";
export {
  collectLabelFields,
  hasLabelField,
  isNumericField,
  resolveSelectedField,
} from "./labelField.js";
export type { LabelField } from "./labelField.js";
