// Reads the current rail state without driving focus: the caller moves the
// real pointer with page.hover(), clears any keyboard cursor, lets the opacity
// transition settle and only then evaluates this probe. jsdom cannot simulate
// :hover, so every hover read is a browser computed-style read.
([selector]) => {
  const row = document.querySelector(selector);
  if (!row) return null;
  const rail = row.querySelector(".foliplus-layer-rail");
  const handle = rail ? rail.querySelector(".drag-handle") : null;
  const tree = rail ? rail.querySelector(".foliplus-fold-tree") : null;
  return {
    grip: handle ? getComputedStyle(handle).opacity : null,
    tree: tree ? getComputedStyle(tree).opacity : null,
    hasTree: tree !== null,
    hasPanel: !!row.querySelector(".foliplus-row-panel"),
    rowHovered: row.matches(":hover"),
    panelHovered: !!row.querySelector(".foliplus-row-panel:hover"),
    focusedClass: row.classList.contains("foliplus-is-focused-row"),
    activeTag: document.activeElement ? document.activeElement.tagName : null,
  };
};
