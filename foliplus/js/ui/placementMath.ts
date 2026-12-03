// ui/placementMath — pure rectangle helpers shared by the placement kernel.
/**
 * Clamp `value` into `[min, max]`. When `min > max` it returns `min`, so a
 * caller clamping against an over-capacity bound still lands on the edge.
 */
const clamp = (value: number, min: number, max: number): number => {
  if (min > max) return min;
  return Math.min(Math.max(value, min), max);
};

export { clamp };
