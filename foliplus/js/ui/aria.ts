// ui/aria — one ARIA boolean vocabulary and the expanded-state paint.
//
// The fold-arrow CSS and the tree/folder rows all read aria-expanded, so the
// boolean spelling and the write must have one owner. This module ONLY paints
// ARIA: it never builds DOM, reads state, or decides which widget is expanded.

const ariaBool = (value: boolean): "true" | "false" => (value ? "true" : "false");

const applyExpandedA11y = (el: Element, expanded: boolean): void => {
  el.setAttribute("aria-expanded", ariaBool(expanded));
};

export { applyExpandedA11y, ariaBool };
