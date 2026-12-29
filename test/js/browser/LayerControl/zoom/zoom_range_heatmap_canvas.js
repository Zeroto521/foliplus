() => {
  // HeatmapControl registers through createCanvas: canvas-only (pane carrier),
  // so its zoom-range write lands on the canvas HIDDEN class rather than on
  // map membership. This probe drives the row through the same two clicks a
  // user makes, then reads the canvas back to prove the write reached it.
  const map = window.map;
  const api = map && map.foliplus && map.foliplus.layerApi;
  const layerList = () => api.layerIds.map(id => api.getLayer(id)).filter(Boolean);
  const factsOf = id => api.getExportFacts(id);
  const li = api ? layerList().find(l => l.id.startsWith("foliplus_heatmap")) : null;
  if (!li) {
    return {
      error: "heatmap layer not registered",
      ids: api ? layerList().map(l => l.id) : null,
    };
  }

  // Read before touching the panel: an untouched visit writes no zoom-range
  // record at all, so the row's absence is storage-clean rather than a
  // storage entry holding an author default.
  const key = Object.keys(localStorage).find(k => k.startsWith("foliplus_layer_doc_"));
  const record = key ? JSON.parse(localStorage.getItem(key) || "null") : null;
  const entry = record?.intent?.layers ? record.intent.layers[li.id] : null;

  const pane = map.getPane(`foliplus-canvas-${li.id}`);
  const canvas = pane ? pane.querySelector("canvas.foliplus-canvas-layer") : null;
  if (!canvas) return { error: "heatmap canvas not found", id: li.id };

  // ⋮ → Style, the same two clicks a user makes.
  const row = document.querySelector(`.foliplus-layer-item[data-layer-id="${li.id}"]`);
  if (!row) return { error: "heatmap row not found", id: li.id };
  row.querySelector(".foliplus-layer-more-btn").click();
  const menuItem = document.querySelector(
    `.foliplus-layer-item[data-layer-id="${li.id}"] button[data-action="style-layer"]`,
  );
  if (!menuItem) return { error: "Style menu item not enabled", id: li.id };
  menuItem.click();
  const panel = document.querySelector(".foliplus-layer-style-panel");
  if (!panel) return { error: "style panel not opened", id: li.id };

  const zoomRow = panel.querySelector(".foliplus-style-zoom-range-row");
  if (!zoomRow) return { error: "zoom range row not rendered", id: li.id };

  // Drawer shape: the rows LayerControl adds read before the rows the
  // component delegated, and among themselves they run border, opacity,
  // zoom range. No heading marks that split any more — document order does.
  const all = [...panel.querySelectorAll("*")];
  const pos = node => (node ? all.indexOf(node) : -1);
  // The zoom-range row node carries both classes (FORM_ROW + STYLE_ZOOM_RANGE_ROW),
  // so both shapes are collected to reach it alongside the other rows;
  // querySelectorAll returns a node only once regardless of how many of the
  // shapes match it.
  const sels = [".foliplus-form-row", ".foliplus-style-zoom-range-row"];
  const sel = sels.join(", ");
  const kindOf = n =>
    n.classList.contains("foliplus-style-zoom-range-row")
      ? "zoomRange"
      : n.querySelector(".foliplus-style-zoom-range-row")
        ? "zoomRange"
        : n.querySelector(".foliplus-style-opacity-track")
          ? "opacity"
          : n.querySelector('input[type="color"]')
            ? "border"
            : "other";

  // Drawer shape: the rows LayerControl adds read before the rows the
  // component delegated, and among themselves they run border, opacity,
  // zoom range. No heading marks that split any more — the delegated Labels
  // toggle does: everything before it is LayerControl's, everything after is
  // the component's. Note the delegated border row carries no border class of
  // its own (only the vector row gets one), so class signatures cannot draw
  // this line — position against the toggle can.
  const rows = [...panel.querySelectorAll(".foliplus-form-row")];
  const labelRow = rows.find(r => r.querySelector(".foliplus-style-toggle-input"));
  const controls = labelRow ? rows.slice(0, rows.indexOf(labelRow)) : rows;
  const layerBeforeLabel = !!labelRow && rows.indexOf(labelRow) > 0;

  // Document-order skeleton, so a mismatch names the shape that produced it.
  const struct = [...panel.querySelectorAll(sel)].map(
    n =>
      `${pos(n)}:${kindOf(n)}:${(n.textContent || "").replace(/\s+/g, " ").trim().slice(0, 16)}`,
  );

  const host = zoomRow.querySelector(".foliplus-style-zoom-range-control");
  if (!host) return { error: "zoom range slider not found", id: li.id };
  const thumbs = host.querySelectorAll(".foliplus-slider-thumb");
  const mapMin = Number(map.getMinZoom());
  const mapMax = Number(map.getMaxZoom());
  const current = Number(map.getZoom());
  // Push the lower bound past the current zoom: the canvas is now out of range.
  const outMin = Math.min(mapMax, current + 1);

  // Drag one range thumb to `target` through the primitive's real pointer
  // path. The pointerup release is the commit.
  const driveThumb = target => {
    const track = host.querySelector(".foliplus-slider-track");
    const lo = Number(thumbs[0].getAttribute("aria-valuemin"));
    const hi = Number(thumbs[thumbs.length - 1].getAttribute("aria-valuemax"));
    const fraction = hi === lo ? 0 : (target - lo) / (hi - lo);
    const rect = track.getBoundingClientRect();
    const x = rect.left + rect.width * Math.max(0, Math.min(1, fraction));
    const y = rect.top + rect.height / 2;
    const base = {
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: y,
      pointerId: 19,
      pointerType: "mouse",
      button: 0,
    };
    thumbs[0].dispatchEvent(new PointerEvent("pointerdown", { ...base, buttons: 1 }));
    return track.dispatchEvent(new PointerEvent("pointerup", { ...base, buttons: 0 }));
  };

  // Live pass — the HIDDEN class is what hides the canvas, not a map
  // write, since a canvas has no Leaflet layer to add or remove.
  const visibleBefore = !canvas.classList.contains("hidden");
  const dispatched = driveThumb(outMin);
  const hiddenOut = canvas.classList.contains("hidden");
  const rowOutOfRange = zoomRow.classList.contains("foliplus-zoom-range-out-of-range");
  const storedRange = JSON.parse(
    localStorage.getItem(
      Object.keys(localStorage).find(k => k.startsWith("foliplus_layer_doc_")) || "",
    ) || "{}",
  );
  const rangeAfterInput = storedRange?.intent?.layers?.[li.id]?.zoomRange ?? null;

  // Dragging the bound back is reversible.
  driveThumb(mapMin);
  const visibleBack = !canvas.classList.contains("hidden");

  // Commit pass — the out-of-range range is persisted on the real path too
  // (markOverride + saveState), behind the write debounce.
  driveThumb(outMin);

  return {
    id: li.id,
    hasCanvas: Boolean(factsOf(li.id)?.canvasPane),
    canvasMatches: factsOf(li.id)?.canvasPane
      ? window.map.getPane(factsOf(li.id).canvasPane) === pane
      : false,
    factsPure: (() => {
      const facts = factsOf(li.id);
      if (!facts) return null;
      const strings = [
        facts.id,
        facts.kind,
        ...facts.panes,
        ...(facts.shadowPanes ?? []),
        facts.canvasPane ?? "",
      ];
      // getExportFacts returns the keys the probe reads (id/kind/panes/
      // canvasPane plus optional shadowPanes/tile). The allow-set is a subset
      // test: a new facts key would go unread here and silently drop out of
      // the purity check, so an unexpected key is rejected, while an optional
      // key may be absent (a marker-less canvas layer has no shadowPanes).
      const allowed = new Set(["canvasPane", "id", "kind", "panes", "shadowPanes"]);
      const keysOk = Object.keys(facts).every(k => allowed.has(k));
      return keysOk && strings.every(v => typeof v === "string");
    })(),
    dispatched,
    rowOutOfRange,
    rangeAfterInput,
    freshZoomRange: entry ? entry.zoomRange : null,
    freshOverrides: entry ? entry.overrides : null,
    layerControls: controls.map(kindOf),
    layerBeforeLabel,
    struct,
    visibleBefore,
    hiddenOut,
    visibleBack,
    committed: [outMin, mapMax],
  };
};
