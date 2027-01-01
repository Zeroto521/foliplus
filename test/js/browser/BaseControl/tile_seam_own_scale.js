// Own-scaled tile fixture for the tile-snap guard: give every tile a scaled
// own transform about the requested transform-origin as soon as Leaflet adds
// it, and scale the tile positions with it so neighbours stay adjacent (a tile
// at x with own scale s covers [s*x + origin*(1-s), s*x + origin*(1-s) + s*W]).
// Reads `tileScale` and `tileOrigin` from the page URL. With `tileRotateX`
// set, every tile instead gets `rotateX(<deg>deg)` appended to its Leaflet
// translate3d, so a 3D matrix3d own transform can be checked as left native.
(() => {
  const params = new URLSearchParams(location.search);
  const hasRotateX = params.has("tileRotateX");
  const rotateX = Number(params.get("tileRotateX"));
  const scale = Number(params.get("tileScale"));
  if (!hasRotateX && (!Number.isFinite(scale) || scale <= 0)) return;
  if (hasRotateX && !Number.isFinite(rotateX)) return;
  const origin = params.get("tileOrigin") || "50% 50%";
  const apply = tile => {
    if (!tile.matches || !tile.matches("img.leaflet-tile")) return;
    const current = tile.style.transform;
    // Already transformed by this fixture: do not compound on our own write.
    if (current.includes("scale(") || current.includes("rotateX(")) return;
    const match = /^translate3d\(([-0-9.e]+)px,\s*([-0-9.e]+)px,\s*0(?:px)?\)$/.exec(
      current,
    );
    if (!match) return;
    const x = Number(match[1]);
    const y = Number(match[2]);
    tile.style.transformOrigin = origin;
    if (hasRotateX) {
      tile.style.transform = `translate3d(${x}px, ${y}px, 0) rotateX(${rotateX}deg)`;
      return;
    }
    tile.style.transform = `translate3d(${x * scale}px, ${y * scale}px, 0) scale(${scale})`;
  };
  const scan = node => {
    if (node.nodeType !== 1) return;
    if (node.matches("img.leaflet-tile")) apply(node);
    for (const tile of node.querySelectorAll("img.leaflet-tile")) apply(tile);
  };
  const observer = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === "attributes") apply(record.target);
      for (const node of record.addedNodes) scan(node);
    }
  });
  // Observe the document itself: at document_start the <html> element may not
  // exist yet, and the observer must be in place before Leaflet adds tiles.
  observer.observe(document, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["style"],
  });
})();
