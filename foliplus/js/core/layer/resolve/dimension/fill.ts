// core/layer/resolve/dimension/fill — the single read seam for a layer's fill paint.
//
// The effective fill colour/opacity/value are synthesised per key as
// intent ?? declared ?? author from pure candidates the control side
// collects (stored intent keys, the declared fill record readers, and
// the captured author base). The display MODE is deliberately not
// synthesised here: `displayFillMode` is a carrier judgement (an absent
// mode defers to whether a value config exists, gated by the explore
// record), so it stays control-side and is composed by the descriptor
// face around this seam's values. Per-feature author paint likewise
// stays a control-side projection overwrite. Provenance follows the
// shared rule (any intent key → INTENT, else any declared key →
// DECLARED, else AUTHOR), matching the control prov() walk.
import { STYLE_PROVENANCE, type StyleProvenance } from "#core/layer/const.js";
import type { ValueConfig } from "#core/layer/intent.js";

/** The pure candidates of the fill merge, lowest precedence first. The
 *  author tier carries the captured base paint; `value` has no author
 *  tier of its own (the declared value config is the lowest value tier,
 *  exactly like the control-side effectiveFillValue chain). */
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

/** The resolved fill axes plus who owns them. */
type FillResolution = {
  value: {
    color: string;
    opacity: number | null;
    value: ValueConfig | undefined;
  };
  provenance: StyleProvenance;
};

/** Resolve a layer's effective fill colour/opacity/value. Each axis
 *  merges independently (intent ?? declared ?? author); the provenance
 *  reports the highest tier that supplied any axis. */
const fillOf = ({ intent, declared, author }: FillInputs): FillResolution => {
  const hasIntent =
    intent.color !== undefined ||
    intent.opacity !== undefined ||
    intent.value !== undefined;
  const hasDeclared =
    declared.color !== undefined ||
    declared.opacity !== undefined ||
    declared.value !== undefined;
  return {
    value: {
      color: intent.color ?? declared.color ?? author.color,
      opacity: intent.opacity ?? declared.opacity ?? author.opacity,
      value: intent.value ?? declared.value,
    },
    provenance: hasIntent
      ? STYLE_PROVENANCE.INTENT
      : hasDeclared
        ? STYLE_PROVENANCE.DECLARED
        : STYLE_PROVENANCE.AUTHOR,
  };
};

export { fillOf };
