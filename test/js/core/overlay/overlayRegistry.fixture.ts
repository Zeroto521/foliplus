// test/js/core/overlay/overlayRegistry.fixture — overlay helpers and the shared registry lifecycle for its aspects.
import { repoPath } from "#test/path.js";
import { makeUnloadMap } from "../fixture.js";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { vi } from "vitest";
import {
  ESC_PRIORITY,
  OVERLAY_IDS,
  type OverlayEntry,
  ensureOverlayRegistry,
} from "#core/overlay/index.js";

/** The types the overlay barrel no longer re-exports: derived from the one
 *  public face instead of restored as test-only exports. */
type OverlayRegistry = ReturnType<typeof ensureOverlayRegistry>;
type EscapeHandled = Parameters<Parameters<OverlayRegistry["onEscapeHandled"]>[0]>[0];
type OverlayPhase = OverlayEntry["dismissOn"];
type OverlayPress = Parameters<NonNullable<OverlayEntry["dismissOnOutside"]>>[0];

/** Ids in the Escape table that no registered overlay owns, with the reason.
 *  Test-local by design: the production table would have no consumer. */
const ESCAPE_EXEMPTIONS: Readonly<Partial<Record<string, string>>> = {
  [OVERLAY_IDS.LAYER_RENAME]:
    "inline editor in the row, not a floating surface; the rename input's own Escape handler cancels it (and inputOwnership lets the native editor keep the key), so it never registers a registry entry",
  [OVERLAY_IDS.LAYER_FOCUS]:
    "Leaflet map chrome (inverse-mask spotlight), not a DOM surface; LayerControl's container-bound handler cancels it when the panel holds focus",
  [OVERLAY_IDS.EXPORT_CROP]:
    "modal crop box handled by ExportControl's own document-level Escape handler; the crop layer lives outside the component container, so it never registers as a floating surface (reserved at M4 per escScope)",
};

/** Local mirror of the registry's ESC order: it ranks by ESC_PRIORITY and
 *  unknown ids sort last. One copy shared by every overlay aspect test
 *  (press / topmost / panelRank) so the mirror cannot drift between them. */
const orderOf = (id: string): number =>
  Object.hasOwn(ESC_PRIORITY, id)
    ? (ESC_PRIORITY as Record<string, number>)[id]
    : Number.NEGATIVE_INFINITY;

/** The id value every register call site produces, across the source tree.
 *  Two shapes exist:
 *
 *  1. `id: OVERLAY_IDS.<NAME>` — the literal M1 registerer (still used by the
 *     pickers and the heatmap dropdown).
 *  2. `createPanel({ owner, localId })` + `attachPanel` — the M2 PanelController
 *     form (#867); the registry id is `${owner}.${localId}` (e.g. `layer.attrs`),
 *     see panelController.ts `attachPanel`.
 *
 *  Returns id VALUES (not constant names), so the result compares directly
 *  against `ESC_PRIORITY` keys and the exemption table. The Escape table itself
 *  uses computed keys (`[OVERLAY_IDS.X]:`), so neither pattern can match it.
 */
const registeredEscapeIds = (): Set<string> => {
  // Anchor at the repo root via the test file, not cwd: vitest runs from the
  // repo root today, but a caller that changes cwd (or a packaged run) must not
  // silently scan nothing and report "all registered".
  const root = repoPath("foliplus/js");
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".ts")) files.push(path);
    }
  };
  walk(root);
  const source = files.map(file => readFileSync(file, "utf8")).join("\n");
  const registered = new Set<string>();

  // Shape 1: `id: OVERLAY_IDS.<NAME>`.
  const literal = /id:\s*OVERLAY_IDS\.([A-Z_]+)/g;
  for (const match of source.matchAll(literal)) {
    const name = match[1] as keyof typeof OVERLAY_IDS;
    registered.add(OVERLAY_IDS[name]);
  }

  // Shape 2: `createPanel({ owner: "<owner>", localId: "<localId>" ... })`.
  // The object literal spans multiple lines, so find the call, then read to
  // the matching close paren tracking brace/paren depth (well-formed TS keeps
  // them balanced; a nested method body still returns to the outer scope).
  const panelCall = /createPanel\s*\(/g;
  for (const match of source.matchAll(panelCall)) {
    const start = (match.index ?? 0) + match[0].length;
    let depth = 0;
    let end = start;
    for (; end < source.length; end++) {
      const ch = source[end];
      if (ch === "(" || ch === "{") depth++;
      else if (ch === ")" || ch === "}") {
        depth--;
        if (depth === 0) break;
      }
    }
    const block = source.slice(start, end);
    const owner = /owner:\s*"([^"]+)"/.exec(block)?.[1];
    const localId = /localId:\s*"([^"]+)"/.exec(block)?.[1];
    if (owner && localId) registered.add(`${owner}.${localId}`);
  }

  return registered;
};

const panel = (className = "panel"): HTMLElement => {
  const element = document.createElement("div");
  element.className = className;
  document.body.appendChild(element);
  return element;
};

const child = (parent: Element): HTMLElement => {
  const element = document.createElement("span");
  parent.appendChild(element);
  return element;
};

interface EntryOptions {
  id: string;
  dismissOn?: OverlayPhase;
  pressPriority?: number;
  exclusiveGroup?: string;
  isOpen?: boolean;
  closable?: () => boolean;
  panels?: () => Element[];
  dismissOnOutside?: (press: OverlayPress) => boolean;
  dismissOnInside?: (press: OverlayPress) => boolean;
  consumePress?: (target: Element, press: OverlayPress) => boolean;
  clearsCursorOnClose?: boolean;
  isEscPassthroughOnEditable?: boolean;
  escapeRank?: number;
}

interface FakeEntry {
  entry: OverlayEntry;
  /** The restoreFocus argument of every close call. */
  closeCalls: boolean[];
  isOpen: () => boolean;
}

const makeEntry = (options: EntryOptions): FakeEntry => {
  const state = {
    isOpen: options.isOpen ?? true,
    panels: options.panels ?? ((): Element[] => []),
  };
  const closeCalls: boolean[] = [];
  const entry: OverlayEntry = {
    id: options.id,
    exclusiveGroup: options.exclusiveGroup,
    dismissOn: options.dismissOn ?? "mousedown",
    pressPriority: options.pressPriority ?? 0,
    clearsCursorOnClose: options.clearsCursorOnClose,
    isEscPassthroughOnEditable: options.isEscPassthroughOnEditable,
    escapeRank: options.escapeRank,
    dismissOnOutside: options.dismissOnOutside,
    dismissOnInside: options.dismissOnInside,
    consumePress: options.consumePress,
    panels: () => state.panels(),
    isOpen: () => state.isOpen,
    close: opts => {
      if (options.closable && !options.closable()) return false;
      closeCalls.push(opts.restoreFocus);
      state.isOpen = false;
    },
  };
  return { entry, closeCalls, isOpen: () => state.isOpen };
};

const press = (target: EventTarget, type: "mousedown" | "click"): MouseEvent => {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
};

const escape = (target: EventTarget = document.body): KeyboardEvent => {
  const event = new KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
};

export let registry: OverlayRegistry;
/** Portal registrations a test made, released after it. */
export const portalReleases: (() => void)[] = [];
export let addSpy: ReturnType<typeof vi.spyOn>;
export let removeSpy: ReturnType<typeof vi.spyOn>;

export const installed = (type: string): number =>
  addSpy.mock.calls.filter((call: unknown[]) => call[0] === type).length;
export const removed = (type: string): number =>
  removeSpy.mock.calls.filter((call: unknown[]) => call[0] === type).length;

export const installRegistry = (): void => {
  registry = ensureOverlayRegistry(makeUnloadMap().map);
  addSpy = vi.spyOn(document, "addEventListener");
  removeSpy = vi.spyOn(document, "removeEventListener");
};

export const restoreRegistry = (): void => {
  registry.destroy();
  vi.restoreAllMocks();
  for (const release of portalReleases.splice(0)) release();
  document.body.innerHTML = "";
};

export {
  ESCAPE_EXEMPTIONS,
  type EscapeHandled,
  type EntryOptions,
  type FakeEntry,
  child,
  escape,
  makeEntry,
  orderOf,
  panel,
  press,
  registeredEscapeIds,
};
