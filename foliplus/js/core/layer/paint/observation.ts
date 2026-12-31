// core/layer/paint/observation — the resolved opacity of one layer.
//
// This module used to compose the full paint observation (factors + verdict +
// leaf paint + style provenance). No production consumer read the whole
// record: the focus pane, the basemap attribution and the hatch ask the
// yes/no question through `paintsNow`, which is `paintProjection` over the
// gathered factors. The composition was retired with its only reader; what
// remains is the one shared opacity resolution every read path uses, so the
// precedence cannot drift between orchestration, visibility and the style
// projection.

/** The resolved opacity of one layer, from the four inputs every read path has:
 *  a live focus, the user's intent, the author's declaration, and the author
 *  default on the registry record. Focus wins (the spotlight paints at full
 *  strength); then the user's stored value; then the author's declaration; then
 *  the registry default; then 1.
 *
 *  `declared` is a thunk so a call path pays for the declaration parse only when
 *  the user has not overridden the value - the same laziness the inline `??`
 *  chain had, now with one body instead of two. */
const resolvePaintOpacity = (input: {
  isFocused: boolean;
  intent: number | undefined;
  declared: () => number | undefined;
  authorDefault: number | undefined;
}): number => {
  if (input.isFocused) return 1;
  if (typeof input.intent === "number") return input.intent;
  return input.declared() ?? input.authorDefault ?? 1;
};

export { resolvePaintOpacity };
