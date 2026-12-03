// Real-mouse press on the first dropdown trigger (Layer select) inside the
// heatmap panel, returning its centre. Used to prove opening a portalled
// dropdown does not collapse the host fold panel.
() => {
  const row = document.querySelector(
    ".foliplus-heatmap-ctrl select[data-heatmap-layer]",
  );
  const selector = ".foliplus-heatmap-ctrl select[data-heatmap-layer]";
  if (!row) return { ok: false, reason: "no-select", selector };
  const formRow = row.closest(".foliplus-form-row");
  const trg = formRow?.querySelector(".foliplus-dropdown-trigger");
  if (!trg) {
    return { ok: false, reason: "no-trigger", selector, formRowFound: !!formRow };
  }
  const r = trg.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) {
    return {
      ok: false,
      reason: "zero-rect",
      selector,
      rect: { x: r.x, y: r.y, width: r.width, height: r.height },
    };
  }
  return {
    ok: true,
    x: Math.round(r.left + r.width / 2),
    y: Math.round(r.top + r.height / 2),
    width: r.width,
    height: r.height,
  };
};
