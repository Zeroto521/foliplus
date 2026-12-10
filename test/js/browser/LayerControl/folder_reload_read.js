// Post-reload probe for a declared folder: the folder row and its member rows
// must both survive a reload, in the same order and in the same block.
//
// A member row carries no folder attribute of its own, so the block is read from
// document order: a folder row plus every member row after it until the next
// folder row. Comparing the whole shape before/after proves the row did not just
// exist somewhere, but stayed inside its folder.
() => {
  const panel = document.querySelector(".foliplus-layer-ctrl");
  if (!panel) return null;
  const rows = [...panel.querySelectorAll(".foliplus-layer-item")].map(el => ({
    folder: el.getAttribute("data-folder-key"),
    name: el.getAttribute("data-folder-name"),
    layer: el.getAttribute("data-layer-id"),
  }));
  const blocks = [];
  let current = null;
  for (const row of rows) {
    if (row.folder) {
      current = { folder: row.folder, name: row.name, members: [] };
      blocks.push(current);
    } else if (current && row.layer) {
      current.members.push(row.layer);
    }
  }
  return { rows, blocks };
};
