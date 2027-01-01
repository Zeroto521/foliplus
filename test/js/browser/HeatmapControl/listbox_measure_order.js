// The HeatmapControl aggregation dropdown is a real auto-mode listbox
// (ui/listbox). Verify the engine's measurement contract at listbox.ts: after
// setting width=max-content, it reads the list height BEFORE the width, both
// from one layout snapshot, and the rendered width is a resolved number (never
// the literal max-content) that reaches the content width.
//
// The list element is parked in the trigger's wrapper before open, so it can be
// instrumented first: wrap getBoundingClientRect to record the order of the
// height/width reads the engine performs during its single read pass. The
// engine's reads happen synchronously inside trigger.click(); they are
// snapshotted before the probe reads the same rects for its own report.
() => {
  const select = document.querySelector(
    ".foliplus-heatmap-ctrl select[data-heatmap-agg]",
  );
  if (!select) return { ok: false, reason: "no-select" };
  const row = select.closest(".foliplus-form-row");
  const trigger = row ? row.querySelector(".foliplus-dropdown-trigger") : null;
  const list = row ? row.querySelector(".foliplus-dropdown-list") : null;
  if (!trigger || !list) {
    return { ok: false, reason: "no-trigger-or-list", rowFound: !!row };
  }

  // Record the property-access order of the measured rect. The engine reads
  // .height then .width in one pass; a regression that swaps the order (or
  // reads the width before the max-content write) shows up here.
  const order = [];
  const original = list.getBoundingClientRect.bind(list);
  list.getBoundingClientRect = function () {
    const rect = original();
    return new Proxy(rect, {
      get(target, prop) {
        if (prop === "height" || prop === "width") order.push(String(prop));
        return target[prop];
      },
    });
  };

  const wasOpen = !list.hidden;
  if (!wasOpen) trigger.click();
  // Snapshot the engine's read order before this probe reads the same rects.
  const engineReads = order.slice();

  const listStyle = getComputedStyle(list);
  const listRect = list.getBoundingClientRect();
  const options = [...list.querySelectorAll(".foliplus-dropdown-option")];
  const optionRects = options.map(o => o.getBoundingClientRect());
  const naturalContentWidth = optionRects.length
    ? Math.max(...optionRects.map(r => r.right)) -
      Math.min(...optionRects.map(r => r.left))
    : 0;
  const naturalContentHeight = optionRects.length
    ? optionRects[optionRects.length - 1].bottom - optionRects[0].top
    : 0;
  return {
    ok: true,
    engineReads: engineReads.slice(0, 4),
    inlineWidth: list.style.width,
    computedWidth: listStyle.width,
    width: listRect.width,
    height: listRect.height,
    naturalContentWidth,
    naturalContentHeight,
    rowCount: options.length,
    triggerWidth: trigger.getBoundingClientRect().width,
    wasOpen,
  };
};
