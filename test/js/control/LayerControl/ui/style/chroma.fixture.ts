// test/js/control/LayerControl/ui/style/chroma.fixture — shared chroma stub for the value/ramp suites.

/** Install a chroma stub returning a fixed color list — the same shape the
 *  engine tests use, so a ramp build is deterministic. The stub answers both
 *  palette shapes: the numeric path calls `scale().mode().colors(count)`, the
 *  categorical path calls `scale().colors(count)` directly. `opts.clamp`
 *  (default false) clamps a negative count to 0 instead of letting `slice`
 *  count back from the end — the core ramp suites pass it so the stub honours
 *  the requested count exactly. */
export const installChroma = (
  colors: string[],
  opts: { clamp?: boolean } = {},
): void => {
  const pick = (count: number): string[] =>
    opts.clamp ? colors.slice(0, Math.max(0, count)) : colors.slice(0, count);
  globalThis.chroma = {
    scale: () => ({
      mode: () => ({ colors: pick }),
      colors: pick,
    }),
  } as never;
};
