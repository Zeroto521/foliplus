// Focus a registered layer whose container has no members and read the
// disabled hint the focus path shows. The hint text is the live locale
// sentence read from the hint toast (`.foliplus-hint-LayerControl`), the
// browser half of the jsdom-only `no_members` coverage.
//
// The row under focus must be the empty container itself, so the probe targets
// the overlay row (the empty FeatureGroup) and double-clicks it — the same
// documented entry point as `focus_layer_draws_overlay`.
() => {
  const panel = document.querySelector(".foliplus-panel-content");
  if (!panel) return null;
  const item = [...panel.querySelectorAll(".foliplus-layer-item")].find(
    row => row.getAttribute("data-layer-type") === "overlay",
  );
  if (!item) return null;
  // Focus via double-click on the layer row (a documented entry point).
  item.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  return {
    hint: document.querySelector(".foliplus-hint-LayerControl")?.textContent || "",
    layerType: item.getAttribute("data-layer-type"),
    isChecked: item.querySelector('input[type="checkbox"]')?.checked ?? null,
  };
};
