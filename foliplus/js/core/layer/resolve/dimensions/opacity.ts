// core/layer/resolve/dimensions/opacity — read-only opacity seam.
//
// The precedence (focus, intent, declaration, author default, 1) stays in the
// paint owner. This adapter forwards the four inputs without adding a fallback
// of its own.
import { resolvePaintOpacity } from "#core/layer/paintObservation.js";

type OpacityInput = {
  focused: boolean;
  intent: number | undefined;
  declared: () => number | undefined;
  authorDefault: number | undefined;
};

/** Resolve paint opacity from the caller's four inputs. */
const opacityOf = (input: OpacityInput): number => resolvePaintOpacity(input);

export { opacityOf };
