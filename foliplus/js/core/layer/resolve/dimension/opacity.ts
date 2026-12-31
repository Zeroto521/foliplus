// core/layer/resolve/dimension/opacity — read-only opacity seam.
//
// The precedence (focus, intent, declaration, author default, 1) stays in the
// paint owner. This adapter forwards the four inputs without adding a fallback
// of its own.
import { resolvePaintOpacity } from "#core/layer/paint/observation.js";

type OpacityInputs = {
  isFocused: boolean;
  intent: number | undefined;
  declared: () => number | undefined;
  authorDefault: number | undefined;
};

/** Resolve paint opacity from the caller's four inputs. */
const opacityOf = (input: OpacityInputs): number => resolvePaintOpacity(input);

export { opacityOf };
