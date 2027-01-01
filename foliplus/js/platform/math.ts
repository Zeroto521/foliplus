// platform/math — pure numeric helpers every tier shares.
//
// clamp is the one implementation of the bounded clamp: value into [min, max].
// When min > max it returns min, so a caller clamping against an over-capacity
// bound still lands on the edge. It lives in the platform tier (host-agnostic,
// no DOM, Leaflet, config or ui dependency) so core, control, ui and platform
// all import the same helper directly.
/**
 * Clamp `value` into `[min, max]`. When `min > max` it returns `min`, so a
 * caller clamping against an over-capacity bound still lands on the edge.
 */
const clamp = (value: number, min: number, max: number): number => {
  if (min > max) return min;
  return Math.min(Math.max(value, min), max);
};

export { clamp };
