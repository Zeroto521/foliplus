// ui/scheme/schemePickerColorBar — the scheme picker's swatch-bar paint.
//
// The picker adapter owns the value model and the engine wiring; this module
// owns only the bar's DOM: one div per color, full rebuild on every paint so
// no stale data-scheme or width survives a scheme / class-count change. It
// takes the color scale from the consumer, so ui/ never imports core/value.
import { dom } from "#platform/dom.js";

const renderColorBar = (
  container: HTMLElement,
  name: string,
  numClasses: number,
  blockClass: string,
  colorScale: (name: string, n: number) => string[],
): void => {
  let colors: string[];
  try {
    colors = colorScale(name, numClasses);
  } catch {
    // Same value as core/palette's SCHEME_FALLBACK_COLOR but injected by
    // the consumer; the shared component must not import core/.
    colors = Array(numClasses).fill("#999");
  }
  // Full rebuild is intentional: swatches carry no state beyond their
  // background, so reusing nodes would only preserve stale data-scheme state.
  // Clear the owned bar container before the dom.el swatch rebuild.
  container.replaceChildren();
  for (const color of colors) {
    dom.el("div", {
      class: blockClass,
      style: `background:${color};width:${(100 / colors.length).toFixed(4)}%`,
      parent: container,
    });
  }
};

export { renderColorBar };
