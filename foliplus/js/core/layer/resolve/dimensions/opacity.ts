// core/layer/resolve/dimensions/opacity — read-only opacity seam.
//
// The view identifies the layer; the precedence (focus, intent, declaration,
// author default, 1) stays in the paint owner. This adapter forwards the four
// inputs without adding a fallback of its own.
import type { OrderView } from "../view.js";
import { resolvePaintOpacity } from "#core/layer/paintObservation.js";

type OpacityInput = {
  focused: boolean;
  intent: number | undefined;
  declared: () => number | undefined;
  authorDefault: number | undefined;
};

/** Resolve one layer's paint opacity at the supplied read point. */
const opacityOf = (_view: OrderView, _id: string, input: OpacityInput): number =>
  resolvePaintOpacity(input);

export { opacityOf };
