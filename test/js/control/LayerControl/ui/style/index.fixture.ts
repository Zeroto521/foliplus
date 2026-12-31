// test/js/control/LayerControl/ui/style/index.fixture — shared stubs for the index aspect suites.
import { repoPath } from "#test/path.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect } from "vitest";

// The carrier contract promises pane coverage only to migratable families
// (Path / Marker / GridLayer / ImageOverlay). Style-row stubs for vector
// layers declare the Path identity so the executor treats them as
// pane-capable, matching the real layers they stand in for.
export const pathify = <T extends object>(stub: T): T => {
  Object.setPrototypeOf(stub, new window.L.Path());
  return stub;
};

/** Percentage the slider fill is drawn at, read off the primitive's inline
 *  width. The fill spans the rail's travel range, so 0.35 means 35%. */
export const fillPct = (el: HTMLElement): number =>
  Number(el.style.width.match(/^([\d.]+)%$/)?.[1] ?? NaN) / 100;

/** The value bubble is a module-level singleton portaled to <body>. Clearing
 *  the body between tests would leave the primitive holding a detached node,
 *  so the node is moved aside and re-attached rather than discarded. */
export let portalBubble: HTMLElement | null = null;

export const keepBubble = (): void => {
  const bubble = document.querySelector<HTMLElement>(".foliplus-slider-bubble");
  if (bubble) portalBubble = bubble;
  portalBubble?.classList.remove("foliplus-is-on");
  if (portalBubble) portalBubble.hidden = true;
  portalBubble?.remove();
};

export const restoreBubble = (): void => {
  if (portalBubble) document.body.appendChild(portalBubble);
};

// ── Reducer-driven row-cursor stylesheet contract ──
// Hover, keyboard focus, and panel hover are separate rail states. CSS reads
// the projected attributes; it must not infer row interaction from :hover or
// panel ancestry. Behavioral pointer coverage lives in railAdapter.test.ts and
// the browser row-hover probe.

export const ROOT = repoPath();

/** Read a stylesheet with normalized line endings. */
export const css = (rel: string): string =>
  readFileSync(resolve(ROOT, rel), "utf-8").replace(/\r\n/g, "\n");

/** The selector of the rule whose selector begins with `start`, taken up to
 *  its opening brace and with whitespace collapsed. */
export const selectorOf = (source: string, start: string): string => {
  const selStart = source.indexOf(start);
  expect(selStart, `${start} is missing`).toBeGreaterThanOrEqual(0);
  const open = source.indexOf("{", selStart);
  expect(open, `${start} has no opening brace`).toBeGreaterThanOrEqual(0);
  return source.slice(selStart, open).replace(/\s+/g, " ").trim();
};

export const BASE_RULE = '.foliplus-layer-item[data-layer-type="base"]:is(';
