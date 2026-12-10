// Reads the role row's layout geometry: divider, count, icon, more columns.
// Returns a per-row snapshot so a browser test can assert the divider stops
// before the count column and does not overlap count/icon/more. Also reports
// any leftover section-divider (the pre-folder divider that must be gone).
() => {
  const rows = Array.from(document.querySelectorAll(".foliplus-layer-role"));
  return rows.map(row => {
    const rect = row.getBoundingClientRect();
    const pick = sel => {
      const el = row.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        left: Math.round(r.left - rect.left),
        right: Math.round(r.right - rect.left),
        width: Math.round(r.width),
      };
    };
    const cs = getComputedStyle(row);
    // Resolve the padding tokens through a probe: the assertion then names the
    // recipe (tokens), not magic pixels.
    const probe = document.createElement("div");
    probe.style.cssText =
      "position:absolute;visibility:hidden;padding:" +
      "var(--foliplus-space-md) var(--foliplus-layer-item-pad-x) " +
      "var(--foliplus-space-md) var(--foliplus-space-sm)";
    document.body.appendChild(probe);
    const probeStyle = getComputedStyle(probe);
    const expectedPadding = [
      probeStyle.paddingTop,
      probeStyle.paddingRight,
      probeStyle.paddingBottom,
      probeStyle.paddingLeft,
    ];
    probe.remove();
    return {
      role: row.getAttribute("data-role"),
      style: {
        display: cs.display,
        padding: [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft],
        cursor: cs.cursor,
        background: cs.backgroundColor,
        boxShadow: cs.boxShadow,
        interaction: row.getAttribute("data-foliplus-rail-interaction"),
      },
      expectedPadding,
      divider: pick(".foliplus-role-divider"),
      count: pick(".foliplus-layer-count"),
      icon: pick(".foliplus-type-icon-col"),
      more: pick(".foliplus-layer-more-btn"),
      // The role's own divider carries .foliplus-section-divider on purpose
      // (it reuses that paint recipe), so the leftover count excludes it.
      leftoverDividerCount: row.querySelectorAll(
        ".foliplus-section-divider:not(.foliplus-role-divider)",
      ).length,
    };
  });
};
