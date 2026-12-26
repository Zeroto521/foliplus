// control/FullscreenControl/icon — FullscreenControl SVG icons
// FullscreenControl SVG icons (ES module).
// Imported by `FullscreenControl.js` and bundled by esbuild.
const ICON_MAXIMIZE = `
  <svg viewBox="0 0 24 24">
    <path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/>
  </svg>`;

const ICON_MINIMIZE = `
  <svg viewBox="0 0 24 24">
    <path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3"/>
  </svg>`;

const ICON_ZOOM_IN = `
  <svg viewBox="0 0 24 24">
    <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
  </svg>`;

const ICON_ZOOM_OUT = `
  <svg viewBox="0 0 24 24">
    <line x1="5" y1="12" x2="19" y2="12"/>
  </svg>`;

export { ICON_MAXIMIZE, ICON_MINIMIZE, ICON_ZOOM_IN, ICON_ZOOM_OUT };
