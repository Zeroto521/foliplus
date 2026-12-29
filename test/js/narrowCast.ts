// test/js/narrowCast.ts — the two one-assertion cast helpers the test tree
// uses instead of an `as`-escape at the call site. Each is a single downcast
// from `unknown`, the narrowest legal step, so no helper in the chain needs
// `as unknown as`. Re-exported from `./fixture.js` so every existing relative
// import path keeps working.
//
// Kept in its own file rather than in fixture.ts: fixture.ts sits at the
// test-size support cap (600 lines) and these helpers do not belong to the
// window.L / resetState / CLI harness surface documented in its header.

/** A deliberately invalid value crossing into a typed parameter (negative
 *  tests): callers state the target type, and production is expected to reject
 *  or ignore it. One controlled assertion; no `any`, no `as unknown as` — the
 *  only `as T` on the negative-input path. Accepts any `T`, including
 *  primitives and string-literal unions, so it also covers targets
 *  `asDouble` cannot name. */
export const asInvalidInput = <T>(value: unknown): T => value as T;

/** An incomplete stand-in for a production type: production reads only the
 *  fields the shape declares, so the double keeps the real type in position
 *  while retaining the shape the test authored. Generalizes the `asLayer`
 *  narrowing in core/fixture (which constrains the shape to a documented read
 *  face); `T & S` is a downcast, so one controlled assertion suffices and no
 *  `as unknown as` appears. With no shape (`S` left as `unknown`) it asserts
 *  a value forwarded through an untyped seam back to its production type.
 *  Requires `T extends object`, so primitive targets use `asInvalidInput`. */
export const asDouble = <T extends object, S = unknown>(shape: S): T & S =>
  shape as T & S;
