// Opens the Heatmap layer dropdown (the panel's layer row) if it is closed.
() => {
  const select = document.querySelector(
    ".foliplus-heatmap-ctrl select[data-heatmap-layer]",
  );
  if (!select) return { ok: false, reason: "no-select" };
  const row = select.closest(".foliplus-form-row");
  const trigger = row ? row.querySelector(".foliplus-dropdown-trigger") : null;
  if (!trigger) {
    return {
      ok: false,
      reason: "no-trigger",
      selector: ".foliplus-heatmap-ctrl select[data-heatmap-layer]",
      rowFound: !!row,
    };
  }
  // Scope the open check to THIS trigger's list. A global first-list query can
  // see another control's popup and skip the click we actually need.
  const listId = trigger.getAttribute("aria-controls");
  const list = listId
    ? document.getElementById(listId)
    : row?.querySelector(".foliplus-dropdown-list");
  if (!list) return { ok: false, reason: "no-list", listId };
  const opened = list.hidden;
  if (opened) trigger.click();
  return { ok: true, listId, opened, wasOpen: !opened };
};
