import { walkFiles } from "./shared/source-scan.js";
import { codeOnly } from "./shared/vocabulary-scan.js";
// test/js/script/check/listener-guard — static scanner that requires every
// raw addEventListener / removeEventListener / map.on / map.once call AND
// every property-assignment listener (`.on<event> = <handler>`) in
// foliplus/js/{control,core,ui} to carry an adjacent `// listener-exempt:`
// comment or live in an explicitly whitelisted file.
//
// BaseControl provides on / onMap / effect as the sanctioned listener
// lifecycle (auto-unbind on onRemove). A raw addEventListener outside
// BaseControl bypasses that contract and leaks on control teardown. This
// guard makes the leak visible at CI time rather than at runtime.
//
// Property-assignment listeners: the assignment `.on<event> = <handler>`
// (onclick/onchange/oninput/onload/onerror/onblur/...) is the same raw
// wiring as addEventListener and is scanned the same way. The rule:
//   - <event> is a LOWERCASE DOM event handler name. A non-event property
//     that happens to be written `.on<lowercase> =` (a data field, not a
//     handler) must carry a listener-exempt comment naming it as a data
//     field, not a listener.
//   - A detach (`.on<event> = null` / `= undefined`) is NOT a listener add
//     (it removes a handler) and is never flagged.
//
// Whitelist policy:
//   - BaseControl.ts (repo root) is the implementation itself (on / onMap /
//     effect); it IS scanned, and its two sanctioned raw calls are pinned in
//     FILE_WHITELIST so any new raw site there fails the guard.
//   - platform/** — DOM primitives (dom.ts, floating.ts, etc.); these are
//     the layer that listenDOM itself is built on.
//   - Any file may opt out per-line with `// listener-exempt: <reason>` on
//     the line immediately above the raw call.
//   - The FILE_WHITELIST below is the minimal set of files that are wholly
//     exempt (infrastructure / core event system). Each entry pins one raw
//     listener line and carries a reason; stale entries fail the guard.
import { existsSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = resolve(".");
const JS_ROOT = resolve(REPO_ROOT, "foliplus/js");
const SCOPED_DIRS = ["control", "core", "ui"].map(d => resolve(JS_ROOT, d));
// BaseControl.ts sits at the js root, not in a scoped dir, but it is where the
// sanctioned listener lifecycle lives: scan it too so a new raw call there fails.
const SCOPED_FILES = [resolve(JS_ROOT, "BaseControl.ts")];

// A raw DOM listener is any of:
//   - .addEventListener( / .removeEventListener(  — the Node methods
//   - map.on( / map.once(                          — Leaflet map events
//   - .on<event> = <handler>                       — property-assignment
//     listener (onclick/onchange/oninput/onload/...). The trailing [^=]
//     excludes a comparison (===); the space-aware negative lookahead
//     excludes a detach (= null / = undefined), which removes a handler
//     rather than adding one.
const LISTENER_RE =
  /\.(?:addEventListener|removeEventListener)\(|\bmap\.(?:on|once)\(|\.on[a-z]+\s*=\s*(?!(?:\s*(?:null|undefined)\b))[^=]/;
const EXEMPT_RE = /\/\/\s*listener-exempt:\s*\S+/;

const FILE_WHITELIST: readonly {
  file: string;
  line: number;
  lines: number[];
  reason: string;
}[] = [
  // Core infrastructure: these modules implement the listener lifecycle the
  // guard enforces; exempting them is self-referential.
  {
    file: "foliplus/js/ui/listCursor.ts",
    line: 290,
    lines: [290, 292, 296],
    reason: "option-row keydown binding is paired with destroy() cleanup",
  },
  {
    file: "foliplus/js/core/leaflet/mapEvent.ts",
    line: 15,
    lines: [15],
    reason: "this helper is the sanctioned map.on/off adapter",
  },
  {
    file: "foliplus/js/core/leaflet/mapSync.ts",
    line: 24,
    lines: [24, 35],
    reason: "this helper is the sanctioned map.on/off sync adapter",
  },
  {
    file: "foliplus/js/core/overlay/overlayRegistry.ts",
    line: 380,
    lines: [380, 381, 385, 400, 401, 407, 478, 483, 548],
    reason: "global dismiss/keydown dispatch is the overlay registry itself",
  },
  {
    file: "foliplus/js/core/overlay/hint.ts",
    line: 355,
    lines: [355],
    reason: "hint Escape listener is removed through the map unload lifecycle",
  },
  {
    file: "foliplus/js/core/lifecycle/mode.ts",
    line: 184,
    lines: [184],
    reason: "mode manager owns map unload cleanup for its shortcuts",
  },
  {
    file: "foliplus/js/core/leaflet/zoomRange.ts",
    line: 141,
    lines: [141],
    reason: "range visibility is driven by map zoom events with cleanup",
  },
  {
    file: "foliplus/js/core/layer/runtime/layerFactory.ts",
    line: 738,
    lines: [738, 741, 879, 882],
    reason: "runtime layer binding is torn down with the map runtime",
  },

  {
    file: "foliplus/js/ui/labelControl.ts",
    line: 258,
    lines: [258],
    reason: "label control refresh listener is bound to its own element",
  },
  {
    file: "foliplus/js/ui/listbox/dropdown.ts",
    line: 350,
    lines: [350, 408],
    reason: "native change listener belongs to the dropdown trigger",
  },
  {
    file: "foliplus/js/ui/form/form.ts",
    line: 92,
    lines: [92, 93, 183, 187, 202],
    reason: "input focus/blur listeners belong to shared form fields",
  },
  {
    file: "foliplus/js/ui/listbox/listbox.ts",
    line: 343,
    lines: [343, 362, 749, 750, 751, 780, 781, 782],
    reason: "row focus/click listeners are unbound with the listbox",
  },
  {
    file: "foliplus/js/ui/slider/bubble.ts",
    line: 98,
    lines: [98],
    reason: "the page-level scroll listener dismisses every live bubble",
  },
  {
    file: "foliplus/js/ui/slider/index.ts",
    line: 612,
    lines: [612, 613, 614, 615, 616, 621, 623, 624, 625, 626],
    reason: "pointer/key listeners are bound to the slider's own track",
  },
  // Controls: each entry names the listener that the component owns.
  {
    file: "foliplus/js/control/LayerControl/ui/panelController.ts",
    line: 253,
    lines: [253],
    reason: "press dismissal is owned by this panel controller",
  },
  {
    file: "foliplus/js/control/ExportControl/session.ts",
    line: 359,
    lines: [359, 364],
    reason: "export preview click is owned by the export session",
  },
  {
    file: "foliplus/js/control/HeatmapControl/render/lifecycle.ts",
    line: 54,
    lines: [54],
    reason: "heatmap render lifecycle owns its map event subscription",
  },
  {
    file: "foliplus/js/control/LayerControl/ui/focus/focusMarquee.ts",
    line: 106,
    lines: [106, 107, 109, 112, 114],
    reason: "focusin/focusout and map moveend belong to the marquee",
  },
  {
    file: "foliplus/js/control/LayerControl/ui/focus/index.ts",
    line: 353,
    lines: [353, 354],
    reason: "focus controller owns map moveend/zoomend teardown",
  },
  {
    file: "foliplus/js/control/LayerControl/ui/lifecycle.ts",
    line: 385,
    lines: [
      385, 386, 387, 388, 389, 390, 391, 392, 393, 396, 409, 410, 426, 724, 969, 974,
    ],
    reason: "container/map listeners are unbound through this lifecycle",
  },
  {
    file: "foliplus/js/control/LayerControl/ui/overlayPanel/attr.ts",
    line: 265,
    lines: [265],
    reason: "attribute panel owns its events.on subscription",
  },
  {
    file: "foliplus/js/control/LayerControl/ui/overlayPanel/filter.ts",
    line: 238,
    lines: [238, 547],
    reason: "filter panel owns its events.on subscription",
  },
  {
    file: "foliplus/js/control/LayerControl/ui/overlayPanel/menu.ts",
    line: 148,
    lines: [148, 149, 170, 171, 226, 233],
    reason: "menu owns window scroll/resize plus events.on subscriptions",
  },
  {
    file: "foliplus/js/control/LayerControl/ui/style/iconColor.ts",
    line: 297,
    lines: [297],
    reason: "icon-color input listener is owned by its style row",
  },
  {
    file: "foliplus/js/control/LayerControl/ui/style/index.ts",
    line: 180,
    lines: [180, 259],
    reason: "style panel owns its events.on subscription",
  },
  {
    file: "foliplus/js/control/LayerControl/ui/style/markerColor.ts",
    line: 311,
    lines: [311],
    reason: "marker-color input listener is owned by its style row",
  },
  {
    file: "foliplus/js/control/MeasureControl/edit.ts",
    line: 63,
    lines: [63, 214, 215],
    reason: "measure edit owns map click/mousemove/mouseup until teardown",
  },
  {
    file: "foliplus/js/control/MeasureControl/manager/index.ts",
    line: 469,
    lines: [469, 500],
    reason: "measure manager owns map events and events.on subscriptions",
  },
  {
    file: "foliplus/js/control/MeasureControl/mode/circle.ts",
    line: 268,
    lines: [268, 271],
    reason: "circle mode owns its ripple animationend listener",
  },
  {
    file: "foliplus/js/control/MeasureControl/mode/marker.ts",
    line: 234,
    lines: [234],
    reason: "marker mode owns marker click/popupopen listeners",
  },
  {
    file: "foliplus/js/control/MeasureControl/util.ts",
    line: 167,
    lines: [167, 171],
    reason: "measure util owns the animationend cleanup helper",
  },
  {
    file: "foliplus/js/BaseControl.ts",
    line: 214,
    lines: [214, 219],
    reason: "BaseControl implements the sanctioned on/onMap/effect listener lifecycle",
  },
];

/** Collect raw listener call sites in one file. Returns { line, text } for
 *  each site that does NOT have an adjacent listener-exempt comment. */
function collectViolations(file: string): { line: number; text: string }[] {
  const lines = readFileSync(file, "utf-8").split(/\r?\n/);
  const codeLines = codeOnly(lines.join("\n")).split(/\r?\n/);
  const violations: { line: number; text: string }[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!LISTENER_RE.test(codeLines[i] ?? "")) continue;
    // Check the 2 lines above for a listener-exempt comment.
    const window = lines.slice(Math.max(0, i - 2), i);
    const exempt = window.some(l => EXEMPT_RE.test(l));
    if (!exempt) violations.push({ line: i + 1, text: lines[i].trim() });
  }
  return violations;
}

function isWhitelisted(
  relFile: string,
  line: number,
  entries = FILE_WHITELIST,
): boolean {
  return entries.some(
    w => relFile === w.file && (w.line === line || w.lines.includes(line)),
  );
}

function staleWhitelistEntries(
  entries: readonly { file: string; line: number; lines: number[]; reason: string }[],
): string[] {
  const stale: string[] = [];
  for (const w of entries) {
    const full = resolve(REPO_ROOT, w.file);
    if (!existsSync(full)) {
      stale.push(`${w.file} — file missing`);
      continue;
    }
    const source = readFileSync(full, "utf8").split(/\r?\n/);
    const code = codeOnly(source.join("\n")).split(/\r?\n/);
    for (const n of [w.line, ...w.lines]) {
      const line = code[n - 1] ?? "";
      if (!LISTENER_RE.test(line)) {
        stale.push(`${w.file}:${n} — no raw listener`);
      }
    }
  }
  return stale;
}

describe("listener-guard: raw listeners must carry listener-exempt", () => {
  const files = SCOPED_DIRS.flatMap(d => [
    ...walkFiles(d, {
      skip: new Set(["node_modules", "dist"]),
      extensions: [".ts"],
    }),
  ]).map(p => relative(REPO_ROOT, p).replace(/\\/g, "/"));
  files.push(...SCOPED_FILES.map(p => relative(REPO_ROOT, p).replace(/\\/g, "/")));

  it("every raw listener has an adjacent listener-exempt comment", () => {
    const violations: string[] = [];
    for (const file of files) {
      const full = resolve(REPO_ROOT, file);
      for (const v of collectViolations(full)) {
        if (isWhitelisted(file, v.line)) continue;
        violations.push(`${file}:${v.line} — ${v.text}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("whitelist files are minimal and annotated", () => {
    // The whitelist documents existing raw-listener debt. It should not grow:
    //     new files must use on/onMap/effect (or a listener-exempt comment).
    //     Existing entries are grandfathered and should shrink over time.
    expect(FILE_WHITELIST.length).toBeLessThanOrEqual(34);
    for (const w of FILE_WHITELIST) {
      expect(w.reason.length).toBeGreaterThan(5);
    }
  });

  it("deliberate violation triggers the guard (self-test)", () => {
    // Self-test: a snippet with a raw addEventListener and no exemption
    // must produce a violation.
    const snippet = [
      'const el = document.createElement("div");',
      'el.addEventListener("click", () => {});',
    ].join("\n");
    const lines = snippet.split("\n");
    const violations: number[] = [];
    for (let i = 0; i < lines.length; i++) {
      if (!LISTENER_RE.test(lines[i])) continue;
      const window = lines.slice(Math.max(0, i - 2), i);
      if (!window.some(l => EXEMPT_RE.test(l))) violations.push(i + 1);
    }
    expect(violations).toEqual([2]);
  });

  it("exempt comment suppresses the violation (self-test)", () => {
    const snippet = [
      "// listener-exempt: teardown cleanup",
      'el.addEventListener("click", () => {});',
    ].join("\n");
    const slines = snippet.split("\n");
    const violations: number[] = [];
    for (let i = 0; i < slines.length; i++) {
      if (!LISTENER_RE.test(slines[i])) continue;
      const window = slines.slice(Math.max(0, i - 2), i);
      if (!window.some(l => EXEMPT_RE.test(l))) violations.push(i + 1);
    }
    expect(violations).toEqual([]);
  });

  it("property-assignment listener triggers the guard (self-test)", () => {
    // 判死: a .onclick = handler with no exemption must be a violation.
    const snippet = [
      'const el = document.createElement("button");',
      "el.onclick = () => {};",
    ].join("\n");
    const lines = snippet.split("\n");
    const violations: number[] = [];
    for (let i = 0; i < lines.length; i++) {
      if (!LISTENER_RE.test(lines[i])) continue;
      const window = lines.slice(Math.max(0, i - 2), i);
      if (!window.some(l => EXEMPT_RE.test(l))) violations.push(i + 1);
    }
    expect(violations).toEqual([2]);
  });

  it("detach (onX = null / undefined) is not a listener add (self-test)", () => {
    const snippet = ["el.onclick = null;", "el.onchange = undefined;"].join("\n");
    const lines = snippet.split("\n");
    const violations: number[] = [];
    for (let i = 0; i < lines.length; i++) {
      if (!LISTENER_RE.test(lines[i])) continue;
      const window = lines.slice(Math.max(0, i - 2), i);
      if (!window.some(l => EXEMPT_RE.test(l))) violations.push(i + 1);
    }
    expect(violations).toEqual([]);
  });

  it("exempt comment suppresses a property-assignment listener (self-test)", () => {
    const snippet = [
      "// listener-exempt: control-DOM button, removed with the control",
      "el.onclick = () => {};",
    ].join("\n");
    const slines = snippet.split("\n");
    const violations: number[] = [];
    for (let i = 0; i < slines.length; i++) {
      if (!LISTENER_RE.test(slines[i])) continue;
      const window = slines.slice(Math.max(0, i - 2), i);
      if (!window.some(l => EXEMPT_RE.test(l))) violations.push(i + 1);
    }
    expect(violations).toEqual([]);
  });
  it("whitelist entries point at real files and listener lines", () => {
    expect(staleWhitelistEntries(FILE_WHITELIST)).toEqual([]);
  });

  it("a whitelisted file is exempt only at its pinned line (self-test)", () => {
    const file = "foliplus/js/core/lifecycle/mode.ts";
    const full = resolve(REPO_ROOT, file);
    const shifted = FILE_WHITELIST.map(w =>
      w.file === file ? { ...w, line: w.line + 1, lines: w.lines.map(n => n + 1) } : w,
    );
    const violations = collectViolations(full)
      .filter(v => !isWhitelisted(file, v.line, shifted))
      .map(v => `${file}:${v.line}`);
    // Pin the expectation to the whitelist row instead of a literal line: the
    // +1 shift above is what makes the pin stale, so any real line move shows
    // up here as a follow-the-file failure rather than a silent pass.
    const pinned = FILE_WHITELIST.find(entry => entry.file === file)!.line;
    expect(violations).toContain(`${file}:${pinned}`);
  });

  it("stale whitelist entry is detected (self-test)", () => {
    const probe = [
      { file: "foliplus/js/core/geo/coord.ts", line: 1, lines: [1], reason: "probe" },
    ];
    expect(staleWhitelistEntries(probe)).toEqual([
      "foliplus/js/core/geo/coord.ts:1 — no raw listener",
      "foliplus/js/core/geo/coord.ts:1 — no raw listener",
    ]);
  });
});
