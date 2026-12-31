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
      orderKey: row.getAttribute("data-order-key"),
      interaction: row.getAttribute("data-foliplus-rail-interaction"),
      fold: row.getAttribute("data-foliplus-rail-fold"),
      hiddenBy: row.getAttribute("data-foliplus-rail-hidden-by"),
      depth: row.getAttribute("data-foliplus-rail-depth"),
      panelFocus: row.getAttribute("data-foliplus-rail-panel-focus"),
      raised: row.getAttribute("data-foliplus-rail-raised"),
      drop: row.getAttribute("data-foliplus-rail-drop"),
      push: row.getAttribute("data-foliplus-rail-push"),
      dragFolded: row.getAttribute("data-foliplus-rail-drag-folded"),
      grip: row.getAttribute("data-foliplus-rail-grip"),
      tree: row.getAttribute("data-foliplus-rail-tree"),
    },
    styles: {
      display: rowStyle.display,
      background: rowStyle.backgroundColor,
      boxShadow: rowStyle.boxShadow,
      zIndex: rowStyle.zIndex,
      cursor: rowStyle.cursor,
      borderTopWidth: rowStyle.borderTopWidth,
      borderBottomWidth: rowStyle.borderBottomWidth,
      outlineStyle: rowStyle.outlineStyle,
      transform: rowStyle.transform,
    },
    grip: pick(gripEl),
    tree: pick(treeEl),
    hasTree: treeEl !== null,
    hasPanel: !!row.querySelector(".foliplus-row-panel"),
    focusedClass: row.classList.contains("foliplus-is-focused-row"),
  };
};
