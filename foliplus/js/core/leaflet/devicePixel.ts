// core/leaflet/devicePixel — publish one device pixel as a CSS length.
//
// Tile images are laid out in CSS pixels but rasterized on the device-pixel
// grid. When the effective scale is fractional (browser zoom × display scale,
// e.g. 1.1 × 2 = 2.2), adjacent tiles share an edge that falls between device
// pixels; each tile is rasterized separately, so the shared edge pixel is only
// partially covered by each and composites toward the surface behind the
// layer. The visible result is a 1-device-pixel line on every tile boundary.
//
// The stylesheet (css/common/tile.css) removes it by clipping exactly one
// device pixel off each tile's top/left edge, but CSS cannot express "one
// device pixel" itself: a CSS length is a device length only after the
// devicePixelRatio multiplication. So this module is the single owner of that
// conversion and publishes it as --foliplus-device-pixel on the root element
// (inherited by every map on the page, including maps inside iframes' own
// documents as long as the runtime runs there).
//
// The clip is published ONLY for a fractional ratio. At an integer ratio every
// tile edge falls on a device-pixel boundary: the neighbouring tile already
// covers the edge pixel completely, so there is no seam to remove, and clipping
// would instead cut away a full pixel that nothing overlaps -- opening the very
// strip the clip exists to close. A ratio that is absent, non-finite or
// non-positive publishes 0px for the same reason: no clip is the safe default.
//
// devicePixelRatio changes when the browser zoom or the display scale changes;
// there is no dprchange event, so the standard resolution media query is
// re-armed after each change (a query's condition stops matching once it fired).

/** The custom property the stylesheet reads. */
const DEVICE_PIXEL_PROPERTY = "--foliplus-device-pixel";

/** One device pixel as a CSS length for the given ratio, or 0px when the
 *  ratio is integer (no seam) or unusable (a stub environment). */
const devicePixelValue = (ratio: number): string =>
  Number.isFinite(ratio) && ratio > 0 && !Number.isInteger(ratio)
    ? `${1 / ratio}px`
    : "0px";

/**
 * Publish --foliplus-device-pixel for the current devicePixelRatio and keep it
 * in sync across ratio changes.
 * @returns A release function (idempotent) for teardown.
 */
const publishDevicePixel = (
  root: HTMLElement = document.documentElement,
): (() => void) => {
  const write = (): void => {
    root.style.setProperty(
      DEVICE_PIXEL_PROPERTY,
      devicePixelValue(window.devicePixelRatio),
    );
  };
  write();
  let query: MediaQueryList | null = null;
  const onChange = (): void => {
    write();
    arm();
  };
  // Re-arm after every change: a MediaQueryList's condition is evaluated once
  // it fired, so the old list no longer matches the new ratio.
  const arm = (): void => {
    // listener-exempt: the re-arm pair below, released by release(); the
    // query list is replaced on every ratio change, so the old one is dropped.
    query?.removeEventListener("change", onChange);
    query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    // listener-exempt: paired with the remove above (re-arm) and release().
    query.addEventListener("change", onChange);
  };
  arm();
  return () => {
    // listener-exempt: the release side of the pair armed above.
    query?.removeEventListener("change", onChange);
    query = null;
    root.style.removeProperty(DEVICE_PIXEL_PROPERTY);
  };
};

// The custom property name and the conversion stay module-private: the only
// live consumer is publishDevicePixel, and the stylesheet contract is pinned
// by the browser guard, which reads the property from the document.
export { publishDevicePixel };
