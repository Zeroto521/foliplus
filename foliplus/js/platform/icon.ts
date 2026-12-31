// platform/icon — Shared SVG icons for the foliplus runtime.
// ──────────────────────────────────────────────────────────────────────────────
// Shared SVG Icons for the foliplus runtime.
// These are loaded once per map as part of the shared header. Component-specific
// icons live in each component's own `{Name}.icon.js` file instead.
// ──────────────────────────────────────────────────────────────────────────────
// Paint is set on the icon itself rather than inherited from the host button.
// ICON_LOADING is shared by four consumers; the ones in Leaflet popups (LocateControl,
// SearchControl) sit outside any `svg { fill: none }` rule, so with no local paint
// the arc — a closed path — fell back to fill: black and rendered as a solid pie
// slice with a notch instead of an open ring. Inline presentation attributes have
// the lowest CSS priority, so a component can still recolor it from CSS.
import { ICON_CLASS, type IconClass } from "./iconClassName.js";

const ICON_LOADING = `
  <svg class="${ICON_CLASS.SPIN satisfies IconClass}" viewBox="0 0 24 24">
    <path fill="none" stroke="currentColor" stroke-width="2.4"
      stroke-linecap="round" d="M21 12a9 9 0 1 1-6.2-8.6"/>
  </svg>`;

const ICON_CLOSE = `
  <svg viewBox="0 0 24 24">
    <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
  </svg>`;

const ICON_PIN = `
  <div class="${ICON_CLASS.PIN}">
    <svg width="24" height="36" viewBox="0 0 24 36">
      <path d="M12 0C5.4 0 0 5.4 0 12c0 9 12 24 12 24s12-15 12-24 C24 5.4 18.6 0 12 0z"
          fill="currentColor" stroke="#fff" stroke-width="1.5"/>
    <circle cx="12" cy="12" r="4.5" fill="#fff"/>
    </svg>
  </div>`;

const ICON_LOCATION_PIN = `
  <svg viewBox="0 0 24 24">
    <path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7z"/>
    <circle cx="12" cy="9" r="2.5"/>
  </svg>`;

const ICON_GLOBE = `
  <svg viewBox="0 0 24 24">
    <circle cx="12" cy="12" r="10"/>
    <ellipse cx="12" cy="12" rx="4" ry="10"/>
    <line x1="2" y1="12" x2="22" y2="12"/>
  </svg>`;

const ICON_EDIT = `
  <svg viewBox="0 0 24 24">
    <path d="M12 20h9"/>
    <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>
  </svg>`;

const ICON_DOWNLOAD = `
  <svg viewBox="0 0 24 24" stroke-width="2">
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
    <polyline points="7 10 12 15 17 10"/>
    <line x1="12" y1="15" x2="12" y2="3"/>
  </svg>`;

const ICON_INFO = `
  <svg viewBox="0 0 24 24">
    <circle cx="12" cy="12" r="9"/>
    <line x1="12" y1="11" x2="12" y2="16.5"/>
    <circle cx="12" cy="7.4" r="1.15" fill="currentColor" stroke="none"/>
  </svg>`;

const ICON_DELETE = `
  <svg viewBox="0 0 24 24">
    <path d="M4 7h16"/>
    <path d="M9 7V4.8a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1V7"/>
    <path d="M6.2 7l.9 12.2a1 1 0 0 0 1 .8h7.8a1 1 0 0 0 1-.8L17.8 7"/>
    <line x1="10.2" y1="11" x2="10.2" y2="16"/>
    <line x1="13.8" y1="11" x2="13.8" y2="16"/>
  </svg>`;

export {
  ICON_CLOSE,
  ICON_DELETE,
  ICON_DOWNLOAD,
  ICON_EDIT,
  ICON_GLOBE,
  ICON_INFO,
  ICON_LOADING,
  ICON_LOCATION_PIN,
  ICON_PIN,
};
