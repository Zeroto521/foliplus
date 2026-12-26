// core/layer/resolve/dimension/fill — the single read seam for a layer's fill paint.
//
// The effective fill colour/opacity/value are synthesised per key as
// intent ?? declared ?? author from pure candidates the control side
// collects: the stored intent keys, the declared fill record readers
// (each self-gating on its own intent key, exactly as the descriptor
// fallback did), and the captured author base — collected as ONE
// `styleBaseOf` output (colour + opacity together), never re-derived
// per key, because that single traversal is a stated performance
// invariant of the current readout. The `value` axis has no author
// tier: intent ?? declared is the whole chain (the declared value
// config is itself the resolved-by-field-validity candidate), matching
// the control-side effectiveFillValue chain the seam replaces.
//
// The display MODE is deliberately not synthesised here:
// `displayFillMode` is a carrier judgement (an absent mode defers to
// whether a value config exists, gated by the explore record), so it
// stays control-side and is composed by the descriptor face around
// this seam's values. Per-feature author paint likewise stays a
// control-side projection overwrite.
//
// Provenance deliberately does not live here: the snapshot provenance
// is derived by the control's prov()/valueSource walk, and a second
// derivation in the read seam would be a second source that can drift
// from it.
import type { ValueConfig } from "#core/layer/intent.js";

/** The pure candidates of the fill merge, lowest precedence first. The
 *  author tier is the captured base paint as one record (see header). */
type FillInputs = {
  intent: {
    color?: string;
    opacity?: number;
    value?: ValueConfig;
  };
  declared: {
    color?: string;
    opacity?: number;
    value?: ValueConfig;
  };
  author: {
    color: string;
    opacity: number | null;
  };
};

/** The resolved fill axes. */
type FillValue = {
  color: string;
  opacity: number | null;
  /** The merged value config BEFORE the control-side field resolution
   *  (`resolvedValue`) the descriptor applies on top — the seam's chain
   *  ends at intent ?? declared, the field-validity judgement is a
   *  data-dependent control concern. */
  value: ValueConfig | undefined;
};

/** Resolve a layer's effective fill colour/opacity/value. Each axis
 *  merges independently (intent ?? declared ?? author). */
const fillOf = ({ intent, declared, author }: FillInputs): FillValue => ({
  color: intent.color ?? declared.color ?? author.color,
  opacity: intent.opacity ?? declared.opacity ?? author.opacity,
  value: intent.value ?? declared.value,
});

export { fillOf };
