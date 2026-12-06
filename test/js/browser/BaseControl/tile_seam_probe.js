// Painted top/left edge of one tile, in device pixels, for the clip guard.
// options: { zoom?: string, devicePixel?: string }
options => {
  if (options.zoom) document.documentElement.style.zoom = options.zoom;
  if (options.devicePixel !== undefined) {
    document.documentElement.style.setProperty(
      "--foliplus-device-pixel",
      options.devicePixel,
    );
  }
  const mapRect = document.querySelector(".leaflet-container").getBoundingClientRect();
  const inside = rect =>
    rect.left >= mapRect.left - 0.5 &&
    rect.right <= mapRect.right + 0.5 &&
    rect.top >= mapRect.top - 0.5 &&
    rect.bottom <= mapRect.bottom + 0.5;
  const tiles = [...document.querySelectorAll("img.leaflet-tile")]
    .map(tile => ({ tile, rect: tile.getBoundingClientRect() }))
    .filter(({ rect }) => inside(rect));
  const cx = (mapRect.left + mapRect.right) / 2;
  const cy = (mapRect.top + mapRect.bottom) / 2;
  const distance = ({ rect }) =>
    Math.hypot(rect.left + rect.width / 2 - cx, rect.top + rect.height / 2 - cy);
  const target = tiles.reduce(
    (best, candidate) =>
      !best || distance(candidate) < distance(best) ? candidate : best,
    null,
  );
  // The target is the only red tile and paints above its neighbours, so its
  // painted edge can be located by scanning for red. Everything behind the
  // tiles is black, so the red channel is the edge pixel's coverage exactly.
  document.querySelector(".leaflet-container").style.backgroundColor = "#000";
  for (const { tile } of tiles) tile.style.backgroundColor = "#000";
  target.tile.style.backgroundColor = "#f00";
  target.tile.style.zIndex = "1";
  return {
    dpr: window.devicePixelRatio,
    devicePixel: getComputedStyle(document.documentElement)
      .getPropertyValue("--foliplus-device-pixel")
      .trim(),
    clipPath: getComputedStyle(target.tile).clipPath,
    target: {
      left: target.rect.left,
      top: target.rect.top,
      width: target.rect.width,
      height: target.rect.height,
    },
  };
};
