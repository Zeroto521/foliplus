name => {
  // Pick a source by hand through the panel's dropdown — the path a user takes
  // when the declaration does not name a layer. The dropdown's options are
  // portalled out of the panel, so they are read from the document.
  const ctrl = window.__heatmapCtrl;
  const info = ctrl.manager.pointLayers.find(layer => layer.name === name);
  if (!info) {
    return {
      ok: false,
      reason: "no-layer",
      layers: ctrl.manager.pointLayers.map(layer => layer.name),
    };
  }
  const select = document.querySelector(
    ".foliplus-heatmap-ctrl select[data-heatmap-layer]",
  );
  const row = select ? select.closest(".foliplus-form-row") : null;
  const trigger = row ? row.querySelector(".foliplus-dropdown-trigger") : null;
  if (!trigger) {
    return {
      ok: false,
      reason: "no-trigger",
      selector: ".foliplus-heatmap-ctrl select[data-heatmap-layer]",
      rowFound: !!row,
    };
  }
  // Read options from this trigger's own list, not the first portalled popup in
  // the document; another control's open list can otherwise win the query.
  const listId = trigger.getAttribute("aria-controls");
  const list = listId
    ? document.getElementById(listId)
    : row?.querySelector(".foliplus-dropdown-list");
  if (!list) return { ok: false, reason: "no-list", listId, id: info.id };
  if (list.hidden) trigger.click();
  const option = [...list.querySelectorAll(".foliplus-dropdown-option")].find(
    el => el.getAttribute("data-value") === info.id,
  );
  if (!option) {
    return { ok: false, reason: "no-option", id: info.id, listId };
  }
  option.click();
  return { ok: true, id: info.id, name: info.name };
};
