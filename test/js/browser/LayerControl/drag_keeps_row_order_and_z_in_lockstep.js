// Drag reorder keeps the panel row order and the map z-order in lockstep.
//
// A reorder writes the order doc once; applyOrder derives both the panel's entry
// projection and the registry z ladder from that single view. This probe drags
// the last overlay onto the first row — the same commit funnel ui.onDrop the
// pointer uses — and checks that DOM rows, registry, orderView entries and the
// painted pane z-values all agree. A panel that followed the z change (or a z
// that followed the rows) is the invariant; a divergence is the regression.
() => {
  const ctrl = window.__layerCtrl;
  const m = ctrl && ctrl.mgr;
  const ui = m && m.ui;
  if (!ui || !ui.uiContainer) throw new Error("__layerCtrl / manager ui missing");
  const panel = ui.uiContainer;
  const role = "overlay";
  // Leaf overlay rows carry their role in data-layer-type; the color basemap
  // and tile basemaps are base role and excluded by that same attribute.
  const rowsOf = () =>
    [...panel.querySelectorAll('.foliplus-layer-item[data-layer-type="' + role + '"]')]
      .map(e => e.getAttribute("data-layer-id"))
      .filter(id => id);
  const regOf = () => m.layers.filter(l => l.role === role).map(l => l.id);
  // orderView entries: layer entries name their layer; folder/group entries
  // contribute their members (none here, but walk them so the read is whole).
  const viewOf = () => {
    const out = [];
    for (const e of ui.c.orderView().entries[role] || []) {
      if (e.kind === "layer") out.push(e.layer.id);
      else for (const member of e.members ?? []) out.push(member.id);
    }
    return out;
  };
  // Painted z of each overlay pane — the tier that actually stacks on the map.
  const zOf = id => {
    const li = m.layerRegistry.get(id);
    const surf = li && m.surfaceFor(li);
    const el = surf && surf.panes[0] && surf.panes[0].element;
    if (!el) return null;
    const z = parseInt(getComputedStyle(el).zIndex, 10);
    return Number.isFinite(z) ? z : null;
  };
  const zsOf = ids => ids.map(id => [id, zOf(id)]);
  // Compare an id-to-z mapping, not the position-key array: a registry reorder
  // changes JSON.stringify(pairs) even when every pane keeps its z.
  const zById = pairs =>
    Object.fromEntries(
      [...pairs].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)),
    );

  const beforeRows = rowsOf();
  const beforeReg = regOf();
  const beforeZ = zsOf(beforeReg);

  // Start the drag on the last overlay and drop it on the first row.
  const draggedId = beforeReg[beforeReg.length - 1];
  const targetId = beforeReg[0];
  const targetRow = panel.querySelector(
    '.foliplus-layer-item[data-layer-id="' + targetId + '"]',
  );
  const draggedLi = m.layerRegistry.get(draggedId);
  if (!draggedLi || !targetRow) throw new Error("drag rows missing");
  ui.listPanel.dragEntry = draggedLi;
  ui.onDrop({
    target: targetRow,
    // A real drop carries a pointer position; the top edge is the reorder
    // zone. Omitting clientY reads as the middle zone, which the hover refuses
    // when both rows are groups.
    clientY: targetRow.getBoundingClientRect().top + 1,
    preventDefault: () => {},
    dataTransfer: { effectAllowed: "", dropEffect: "" },
  });

  const afterRows = rowsOf();
  const afterReg = regOf();
  const afterView = viewOf();
  const afterZ = zsOf(afterReg);
  // Descending z should list the same ids as the row order (top row = highest
  // z). Compare id sequences, never ladder numbers, so no constant is baked in.
  const zDescIds = afterZ
    .slice()
    .sort((a, b) => {
      const az = a[1] ?? -Infinity;
      const bz = b[1] ?? -Infinity;
      return bz === az ? 0 : bz > az ? 1 : -1;
    })
    .map(pair => pair[0]);

  return {
    beforeRows,
    afterRows,
    afterReg,
    afterView,
    afterZ,
    zDescIds,
    moved: afterReg.join(",") !== beforeReg.join(","),
    rowsMatchReg: afterRows.join(",") === afterReg.join(","),
    viewMatchesReg: afterView.join(",") === afterReg.join(","),
    zChanged: JSON.stringify(zById(afterZ)) !== JSON.stringify(zById(beforeZ)),
    zOrderMatchesRows: zDescIds.join(",") === afterRows.join(","),
  };
};
