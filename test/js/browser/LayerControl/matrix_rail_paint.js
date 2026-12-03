// Reads one row's rail attribute snapshot and computed paint in the same evaluate call.
// Computed style cannot be trusted in jsdom, so this browser probe is the matrix's
// paint source; the attributes are the reducer projection the paint must follow.
([selector]) => {
  const row = document.querySelector(selector);
  if (!row) return null;
  const rail = row.querySelector(".foliplus-layer-rail");
  const gripEl = rail ? rail.querySelector(".drag-handle") : null;
  const treeEl = rail ? rail.querySelector(".foliplus-fold-tree") : null;
  const rowStyle = getComputedStyle(row);
  const pick = el => (el ? getComputedStyle(el).opacity : null);
  return {
    attrs: {
      interaction: row.getAttribute("data-foliplus-rail-interaction"),
      fold: row.getAttribute("data-foliplus-rail-fold"),
      hiddenBy: row.getAttribute("data-foliplus-rail-hidden-by"),
      depth: row.getAttribute("data-foliplus-rail-depth"),
      panelFocus: row.getAttribute("data-foliplus-rail-panel-focus"),
      raised: row.getAttribute("data-foliplus-rail-raised"),
    },
    styles: {
      display: rowStyle.display,
      background: rowStyle.backgroundColor,
      boxShadow: rowStyle.boxShadow,
      zIndex: rowStyle.zIndex,
      cursor: rowStyle.cursor,
    },
    grip: pick(gripEl),
    tree: pick(treeEl),
    hasTree: treeEl !== null,
    hasPanel: !!row.querySelector(".foliplus-row-panel"),
    focusedClass: row.classList.contains("foliplus-is-focused-row"),
  };
};
