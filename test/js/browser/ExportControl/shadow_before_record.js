() => {
  // Record the pre-change shadow facts from the real DOM: per-marker ownership
  // (the walkLeaf + _shadow reading), pane placement and order, admission, and
  // a digest of the rendered export canvas for the after-side pixel diff.
  const probe = window.__shadowProbe || {};
  let counter = 0;
  const idOf = el => {
    if (!el.__probeId) el.__probeId = `shadow_${++counter}`;
    return el.__probeId;
  };
  const admitted = el =>
    window.getComputedStyle(el).display !== "none" &&
    !el.closest('[data-foliplus-export="exclude"]');
  const markers = Object.entries(probe).map(([name, el], index) => ({
    marker: index,
    name,
    shadow: idOf(el),
    pane: el.parentElement?.className ?? null,
    admitted: admitted(el),
  }));
  const panes = {};
  for (const el of document.querySelectorAll("img.leaflet-marker-shadow")) {
    const pane = el.parentElement?.className ?? "";
    (panes[pane] ||= []).push({ id: idOf(el), admitted: admitted(el) });
  }
  const canvas = (window._capturedCanvases || []).at(-1);
  let digest = null;
  if (canvas) {
    const data = canvas
      .getContext("2d")
      .getImageData(0, 0, canvas.width, canvas.height).data;
    let hash = 2166136261;
    let opaque = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] !== 0) opaque++;
      hash ^= data[i] + data[i + 1] * 3 + data[i + 2] * 7 + data[i + 3] * 11;
      hash = Math.imul(hash, 16777619);
    }
    digest = { hash: hash >>> 0, opaque, w: canvas.width, h: canvas.height };
  }
  return { markers, panes, digest };
};
