// Tile device-pixel geometry, for the device-grid snap guard.
// options: { clear?: boolean }
options => {
  if (options.clear) {
    // RED control: drop the snap's inline adjustment.
    for (const tile of document.querySelectorAll("img.leaflet-tile")) {
      tile.style.marginLeft = "";
      tile.style.marginTop = "";
      tile.style.width = "";
      tile.style.height = "";
      tile.style.clipPath = "";
    }
  }
  const dpr = window.devicePixelRatio;
  // The snap grows each tile box one source pixel past every edge and clips
  // it back to the snapped box; getBoundingClientRect returns the grown box,
  // so apply the clip inset to read the visible box. A composited clip
  // rectangle is snapped outward to the device grid (floor on the leading
  // edge, ceil on the trailing one), which is what the renderer paints.
  const insetOf = value => {
    const match = /^inset\((.+)\)$/.exec(value);
    if (!match) return [0, 0, 0, 0];
    const parts = match[1].trim().split(/\s+/).map(parseFloat);
    if (parts.length === 1) return [parts[0], parts[0], parts[0], parts[0]];
    if (parts.length === 2) return [parts[0], parts[1], parts[0], parts[1]];
    if (parts.length === 3) return [parts[0], parts[1], parts[2], parts[1]];
    return parts;
  };
  const tiles = [...document.querySelectorAll("img.leaflet-tile")].map(tile => {
    const rect = tile.getBoundingClientRect();
    const clipPath = getComputedStyle(tile).clipPath;
    const hasClip = Boolean(clipPath) && clipPath !== "none";
    const [top, right, bottom, left] = insetOf(clipPath);
    const layoutWidth = parseFloat(tile.style.width) || rect.width;
    const layoutHeight = parseFloat(tile.style.height) || rect.height;
    const scaleX = rect.width / layoutWidth;
    const scaleY = rect.height / layoutHeight;
    const edgeLeft = rect.left + left * scaleX;
    const edgeTop = rect.top + top * scaleY;
    const edgeRight = rect.left + rect.width - right * scaleX;
    const edgeBottom = rect.top + rect.height - bottom * scaleY;
    const snap = (value, round) => (hasClip ? round(value * dpr) / dpr : value);
    const visibleLeft = snap(edgeLeft, Math.floor);
    const visibleTop = snap(edgeTop, Math.floor);
    const visibleRight = snap(edgeRight, Math.ceil);
    const visibleBottom = snap(edgeBottom, Math.ceil);
    return {
      left: visibleLeft * dpr,
      top: visibleTop * dpr,
      right: visibleRight * dpr,
      bottom: visibleBottom * dpr,
      marginLeft: tile.style.marginLeft,
      width: tile.style.width,
      transform: getComputedStyle(tile).transform,
      clipPath,
      opacity: getComputedStyle(tile).opacity,
    };
  });
  // Gaps between neighbours, in device pixels: positive means uncovered
  // surface between two tiles, negative means overlap. After the snap both
  // edges of a shared boundary round to the same device pixel, so a pair is
  // matched by near-alignment (the LayoutUnit residual) rather than exact
  // adjacency.
  const gaps = [];
  for (const a of tiles) {
    for (const b of tiles) {
      if (a === b) continue;
      // The grown boxes of the RED control overlap by 2 * ceil(scale) device
      // px (6 at 2.2); a real neighbour pair is one tile apart (~563 px), so a
      // wider band still cannot match a non-neighbour.
      if (Math.abs(a.top - b.top) < 1 && Math.abs(b.left - a.right) < 8) {
        gaps.push(b.left - a.right);
      }
      if (Math.abs(a.left - b.left) < 1 && Math.abs(b.top - a.bottom) < 8) {
        gaps.push(b.top - a.bottom);
      }
    }
  }
  return { dpr, tiles, gaps };
};
