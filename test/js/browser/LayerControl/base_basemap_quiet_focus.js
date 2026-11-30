() => {
  const panel = document.querySelector(".foliplus-panel-content");
  if (!panel) return null;
  const base = panel.querySelector('.foliplus-layer-item[data-layer-type="base"]');
  const overlay = panel.querySelector(
    '.foliplus-layer-item:not([data-layer-type="base"])',
  );
  if (!base || !overlay) return null;

  const token = name => {
    const probe = document.createElement("div");
    probe.style.background = `var(${name})`;
    document.body.appendChild(probe);
    const c = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return c;
  };
  const white = token("--foliplus-surface");
  const wash = token("--foliplus-accent-light");

  const pick = el => {
    const cs = getComputedStyle(el);
    return {
      glow: cs.boxShadow !== "none",
      bg: cs.backgroundColor,
      cursor: cs.cursor,
      active: el.classList.contains("foliplus-active"),
    };
  };

  // Force base checked → rest wash; hover must keep wash (no white/glow)
  // and show the not-allowed cursor.
  const baseBox = base.querySelector('input[type="checkbox"]');
  if (baseBox && !baseBox.checked) {
    baseBox.checked = true;
    baseBox.dispatchEvent(new Event("change", { bubbles: true }));
  }
  base.setAttribute("data-foliplus-rail-interaction", "focus");
  const baseCheckedHover = pick(base);
  base.setAttribute("data-foliplus-rail-interaction", "rest");

  // Overlay row still gets the full cursor recipe.
  const overlayBox = overlay.querySelector('input[type="checkbox"]');
  if (overlayBox) overlayBox.click();
  const overlayAfter = pick(overlay);

  // Color picker row is quiet too.
  const color = panel.querySelector(
    '.foliplus-layer-item[data-layer-id="foliplus_color_map"]',
  );
  const colorAfter = color ? pick(color) : null;

  return { white, wash, baseCheckedHover, overlayAfter, colorAfter };
};
