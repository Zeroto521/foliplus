async values => {
  const mm = window.__measureManager;
  const trigger = document.querySelector(
    ".foliplus-filter-enum .foliplus-dropdown-trigger",
  );
  const list = document.querySelector(".foliplus-dropdown-list");
  if (!trigger || !list) return { ok: false, reason: "no-dropdown" };
  if (list.hidden) trigger.click();
  const optionEls = () =>
    Array.from(document.querySelectorAll(".foliplus-dropdown-option"));
  const isSelected = el => el.getAttribute("aria-selected") === "true";
  // Capability writes are queued. Commit each toggle before the next one so
  // the panel reconciles from the settled model, not the pre-write one —
  // otherwise a stale repaint reselects the row we just deselected.
  for (const el of optionEls()) {
    const value = el.getAttribute("data-value");
    if (values.includes(value) !== isSelected(el)) {
      el.click();
      mm.filterFrame.flushNow();
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  }
  return { ok: true };
};
