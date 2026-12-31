// ui/aria — one ARIA boolean vocabulary and the expanded-state paint.
//
// The fold-arrow CSS and the tree/folder rows all read aria-expanded, so the
// boolean spelling and the write must have one owner. This module ONLY paints
// ARIA: it never builds DOM, reads state, or decides which widget is expanded.

const ariaBool = (value: boolean): "true" | "false" => (value ? "true" : "false");

const applyExpandedA11y = (el: Element, isExpanded: boolean): void => {
  el.setAttribute("aria-expanded", ariaBool(isExpanded));
};

export { applyExpandedA11y, ariaBool };
