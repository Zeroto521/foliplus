// Records the layout read/write order of one PINNED ROW-PANEL FIRST placement.
//
// Canonical order (lead decision, 2026-12-09): reads go height before width
// (rowPanel.ts reads cardRect.height, then the content box, then
// cardRect.width - the width read is cached after the first pass, so the probe
// deliberately closes and reopens the panel to observe a first pass), and
// writes go max-width before the height cap. getBoundingClientRect is wrapped
// in a Proxy because one call serves both dimensions; style writes are read
// back from inline-style mutation records (oldValue chains), because Chromium's
// declaration accessors are exotic properties that must not be wrapped.
() => {
  const ui = window.__layerCtrl?.mgr?.ui;
  const anchor = document.querySelector(
    ".foliplus-layer-item[data-layer-type=overlay]",
  );
  const layerId = anchor?.getAttribute("data-layer-id");
  if (!ui || !layerId) return { error: "no ui or overlay row" };
  if (!document.querySelector(".foliplus-layer-style-panel")) {
    return { error: "style panel was never opened" };
  }

  const events = [];
  const restores = [];
  const isPanel = el =>
    el instanceof Element && el.classList.contains("foliplus-layer-style-panel");
  const isContent = el =>
    el instanceof Element &&
    el.classList.contains("foliplus-panel-content") &&
    isPanel(el.parentElement);
  const tagOf = el => (isPanel(el) ? "panel" : isContent(el) ? "content" : null);

  // 1) getBoundingClientRect: proxy the DOMRect so .width/.height reads are
  // distinguishable; accessors are bound to the real DOMRect because invoking
  // them with the Proxy as receiver throws Illegal invocation.
  const origRect = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function () {
    const rect = origRect.call(this);
    const tag = tagOf(this);
    if (!tag) return rect;
    return new Proxy(rect, {
      get(target, key) {
        if (key === "width" || key === "height") {
          events.push(tag + ":rect." + key);
        }
        return Reflect.get(target, key, target);
      },
    });
  };
  restores.push(() => {
    Element.prototype.getBoundingClientRect = origRect;
  });

  // 2) Element layout getters.
  for (const prop of ["clientHeight", "clientWidth", "scrollHeight"]) {
    const desc = Object.getOwnPropertyDescriptor(Element.prototype, prop);
    Object.defineProperty(Element.prototype, prop, {
      configurable: true,
      get() {
        const tag = tagOf(this);
        if (tag) events.push(tag + ":" + prop);
        return desc.get.call(this);
      },
    });
    restores.push(() => Object.defineProperty(Element.prototype, prop, desc));
  }

  // 3) Style writes: inline-style mutation records carry the old value, so the
  // max-width / height-cap write sequence is reconstructable per target.
  const parseStyle = value => ({
    maxWidth: (value || "").match(/max-width:\s*([^;]+)/)?.[1] ?? "",
    cap: (value || "").match(/--foliplus-row-panel-max-height:\s*([^;]+)/)?.[1] ?? "",
  });
  const processRecords = records => {
    const byTarget = new Map();
    for (const record of records) {
      const target = record.target;
      if (!isPanel(target)) continue;
      if (!byTarget.has(target)) byTarget.set(target, []);
      byTarget.get(target).push(record.oldValue);
    }
    for (const [target, olds] of byTarget) {
      const values = olds.concat([target.getAttribute("style")]);
      for (let i = 1; i < values.length; i += 1) {
        const before = parseStyle(values[i - 1]);
        const after = parseStyle(values[i]);
        if (before.maxWidth !== after.maxWidth) {
          events.push(after.maxWidth ? "write:maxWidth" : "write:clearMaxWidth");
        }
        if (before.cap !== after.cap) events.push("write:maxHeight");
      }
    }
  };
  const observer = new MutationObserver(processRecords);
  observer.observe(document.body, {
    attributes: true,
    attributeFilter: ["style"],
    attributeOldValue: true,
    subtree: true,
  });
  restores.push(() => observer.disconnect());

  // Force a FIRST placement pass: the width read only happens before the
  // panel's natural width is cached. Closing and reopening yields a fresh
  // panel element and a fresh cache entry.
  ui.closeStylePanel(false);
  events.length = 0;
  observer.takeRecords();
  ui.openStylePanel(layerId);
  processRecords(observer.takeRecords());

  const panel = document.querySelector(".foliplus-layer-style-panel");
  const content = panel?.querySelector(":scope > .foliplus-panel-content");
  const mapEl = document.querySelector(".leaflet-container");
  // Line boxes of the row label: the wrapped-label half of the probe.
  const rowLabel = panel
    ?.closest(".foliplus-layer-item")
    ?.querySelector(".foliplus-layer-label");
  let labelLines = null;
  if (rowLabel) {
    const labelRange = document.createRange();
    labelRange.selectNodeContents(rowLabel);
    labelLines = labelRange.getClientRects().length;
  }
  // Restore before reading the payload back, so these measurements are not
  // appended to the recorded pass.
  for (const restore of restores.reverse()) restore();
  const payload =
    panel && content
      ? {
          events,
          maxWidth: panel.style.maxWidth,
          cap: panel.style.getPropertyValue("--foliplus-row-panel-max-height"),
          contentHeight: content.scrollHeight,
          contentClient: content.clientHeight,
          panelWidth: origRect.call(panel).width,
          panelHeight: origRect.call(panel).height,
          mapWidth: mapEl ? origRect.call(mapEl).width : null,
          labelText: rowLabel ? rowLabel.textContent : null,
          labelLines,
          labelHeight: rowLabel ? rowLabel.getBoundingClientRect().height : null,
        }
      : { error: "panel missing after reopen", events };
  return payload;
};
