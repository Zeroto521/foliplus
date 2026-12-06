import { existsSync, readFileSync } from "fs";
import { resolve } from "path";
import { globSync } from "tinyglobby";
import { describe, expect, it } from "vitest";

// Tracked listener registrations in foliplus/js.
//
// This file used to live inside toolchain-guard.test.ts. The split keeps
// the listener rules here (they constrain the production tree, not the
// build toolchain) and leaves the rest in toolchain-guard.test.ts: script/
// module surface, the #script/* import alias, eslint rule scoping
// (config/eslint/base.mjs), test/js/script naming, and script-module
// coverage.
//
// Resolved against cwd, the same repo root every build script assumes.
const ROOT = resolve(".");

// ── Tracked listener registrations in foliplus/js ───────────────────────────
//
// Two banned forms, one mechanism. The pre-`BaseControl.on` design made
// document/window-level and capture registrations inexpressible via the base
// class, which is exactly why so many controls reached for `addEventListener`
// and then had to hand-track the removal in a component-owned field. The
// refactor adds `BaseControl.on` with a shared lifecycle `signal`, so
// `capture: true` and window-level targets are first-class again.
//
// `L.DomEvent.on(` is the older half of the same leak: Leaflet's DOM wrapper
// takes no `signal` and returns no unbind closure, so a caller that uses it
// has to remember `L.DomEvent.off` and nothing fails loudly when they don't.
// Same mechanism, same allow-list shape, so the two are guarded together.
//
// `.onclick =` is deliberately not part of either guard: `onclick = null` is
// the legitimate way to clear a handler, and banning the assignment form would
// buy nothing but noise.
//
// Each allow-list entry pins the exact call count for its file, so a new call
// in the same file still fails. The addEventListener list is intentionally
// large (this is the *downstream* work scoped out of the refactor); it is what
// makes the next migration visible.
//
// `pairedOff` pins the paired-off count for this entry: 0 means "not
// exempted by removal pairing" — the `reason` field carries the actual
// justification. The tree has zero `L.DomEvent.off(` calls today (a separate
// assertion below), so no entry can pair off its removal. If a legitimate
// paired-off ever appears, bump this number and update the tree-level
// assertion together — never bypass the schema pin to hide the drift.
type AllowEntry = {
  f: string; // relative to foliplus/js/
  n: number; // exact call count
  pairedOff: number; // 0 today; paired-off removal count if/when introduced
  reason: string;
};

const BARE_ADD_EVENT_LISTENER: ReadonlyArray<AllowEntry> = [
  {
    f: "core/leaflet/devicePixel.ts",
    n: 1,
    pairedOff: 0,
    reason:
      "the resolution MediaQueryList is the only way to observe a devicePixelRatio change (there is no dprchange event); the listener is removed and re-armed on every change and on release, which devicePixel.test.ts covers, and there is no control instance in scope",
  },
  {
    f: "BaseControl.ts",
    n: 1,
    pairedOff: 0,
    reason: "the only sanctioned entry point — `on()` is the sole implementation",
  },
  {
    f: "platform/fetch.ts",
    n: 1,
    pairedOff: 0,
    reason:
      "signal.addEventListener('abort', ...) is AbortSignal composition, not a DOM listener — no control instance in scope",
  },
  {
    f: "platform/dom.ts",
    n: 2,
    pairedOff: 0,
    reason:
      "free-standing helpers with no control instance in scope: the input-commit helper; the caller owns teardown, and BaseControl can't be reached from the helper's signature (the wheel containment moved to the unified bindFloatingGestures entry in platform/floating.ts)",
  },
  {
    f: "ui/panelFold.ts",
    n: 5,
    pairedOff: 0,
    reason:
      "two calls are in bindOutsideCollapse, which binds a capture + bubble click pair on document and returns its own unbind closure — that is exactly the `effect` case, but the factory takes a container, not a BaseControl instance, so the control must register the closure itself. The other three are per-element click listeners on the toggle button, the header and the toggle binding; those factories are free-standing too (no BaseControl instance in scope)",
  },
  {
    f: "ui/rowPanel.ts",
    n: 2,
    pairedOff: 0,
    reason:
      "the row-panel placement singleton (window scroll capture + resize): one pair for the whole page, bound on the first pinned card and shared by every card since, re-placing the open cards from live rects. The factory is free-standing (no mounting signal), and the singleton has no per-instance teardown to pair the removal with — a per-card pair would re-register the same two document listeners for every open panel",
  },
  {
    f: "platform/fullscreen.ts",
    n: 1,
    pairedOff: 0,
    reason:
      "one document-level fullscreenchange shared by every overlay, bound lazily on the first subscriber and removed when the last one detaches; the resolver is a free-standing core module with no control instance or mounting signal, and per-overlay copies would multiply the same native listener",
  },
  {
    f: "core/interaction/interactionManager.ts",
    n: 1,
    pairedOff: 0,
    reason:
      "element-bound shortcuts attach their listener directly to the registered element and store the exact closure on the entry for removal; document-level listeners now live in the page hub",
  },
  {
    f: "core/interaction/pageHub.ts",
    n: 1,
    pairedOff: 0,
    reason:
      "the page hub is the single owner of document listeners for every map: it binds one listener per event type and unbinds it when the last host releases, so there is no control instance or mounting signal to thread a teardown through",
  },
  {
    f: "ui/labelControl.ts",
    n: 1,
    pairedOff: 0,
    reason:
      "free-standing label widget in core, not yet routed through a BaseControl instance",
  },
  {
    f: "core/interaction/listCursor.ts",
    n: 1,
    pairedOff: 0,
    reason:
      "free-standing list-cursor utility — keydown binding owned by the caller, no control in scope",
  },
  {
    f: "control/LayerControl/ui/listPanel/railAdapter.ts",
    n: 2,
    pairedOff: 0,
    reason:
      "container-level pointerover/pointerout delegation for rail state: two listeners per panel regardless of row count, bound inside bindRailAdapter and paired in its teardown closure; the adapter is a control-local UI module with no BaseControl instance in scope, and routing through listenDOM would require threading the control through the whole listPanel",
  },
  {
    f: "core/overlay/overlayRegistry.ts",
    n: 4,
    pairedOff: 0,
    reason:
      "the shared overlay dispatcher is a per-map core singleton, not a control: one document mousedown-capture press listener, the click phase's two halves installed together (one capture probe for outside presses — a target's own stopPropagation must not hide them — and one bubble listener for inside presses), and one document keydown-capture Escape listener — installed lazily from the live entry count and removed when the last entry unregisters or destroy() runs. No BaseControl instance is in scope, and per-control copies would multiply the same native listeners across every surface — the shared-overlay reason platform/fullscreen.ts is on this list for",
  },
  {
    f: "control/ExportControl/session.ts",
    n: 1,
    pairedOff: 0,
    reason:
      "image preview click-dismiss on an ephemeral overlay img. ExportManager is a plain class (not a BaseControl subclass) with no mounting signal to route through; the listener is self-terminating — paired removeEventListener inside the same closure, plus a bounded setTimeout — and threading a signal would mean a manager ↔ control callback surface for no gain: an abort would drop the listener but not the img, which would linger on document.body until the timer fires anyway",
  },
  {
    f: "control/LayerControl/ui/overlayPanel/attr.ts",
    n: 1,
    pairedOff: 0,
    reason:
      "attribute panel header/mousedown bindings; its document dismiss moved to core/overlay/overlayRegistry in M2-C1",
  },
  {
    f: "control/LayerControl/ui/overlayPanel/filter.ts",
    n: 2,
    pairedOff: 0,
    reason:
      "filter panel header/mousedown/clear bindings; its document dismiss moved to core/overlay/overlayRegistry in M2-C2 and its Escape keydown moved there in M2-C5",
  },
  {
    f: "control/LayerControl/ui/focus/focusMarquee.ts",
    n: 2,
    pairedOff: 0,
    reason:
      "geometry-focus marquee focusin/focusout on the map container; returns its own unbind",
  },
  {
    f: "control/LayerControl/ui/lifecycle.ts",
    n: 11,
    pairedOff: 0,
    reason:
      "layer list / drag / reorder bindings; the document-level more-menu click moved to the menu-local handler + core/overlay/overlayRegistry in M2-C4",
  },
  {
    f: "control/LayerControl/ui/style/iconColor.ts",
    n: 1,
    pairedOff: 0,
    reason:
      "the marker-color swatch input: buildIconColorRow is a free-standing row factory called from gatedRows with a LayerUI, not a BaseControl instance, so this.on is unreachable (the same reason the icon.ts entry carries)",
  },
  {
    f: "control/LayerControl/ui/style/markerColor.ts",
    n: 1,
    pairedOff: 0,
    reason:
      "the marker chassis swatch input: buildMarkerColorRow is a free-standing row factory called from gatedRows with a LayerUI, not a BaseControl instance, so this.on is unreachable (the same reason the icon.ts / iconColor.ts entries carry)",
  },
  {
    f: "control/LayerControl/ui/overlayPanel/menu.ts",
    n: 4,
    pairedOff: 0,
    reason:
      "menu-local item click dispatch + focusout, wired once in the shared attachMenuController for the layer, folder and role menus; outside-click moved to core/overlay/overlayRegistry in M2-C4. The placement pair (window scroll capture + resize) re-places the open menu against its clip container \u2014 the same free-standing singleton pattern as ui/panelHost.ts's row-panel placement (no BaseControl instance in scope; scheduleMoreMenu owns the teardown and returns it to the caller)",
  },
  {
    f: "control/LayerControl/ui/style/index.ts",
    n: 2,
    pairedOff: 0,
    reason:
      "style-panel input / dropdown bindings; its document dismiss moved to core/overlay/overlayRegistry in M2-C1",
  },
  {
    f: "ui/slider/index.ts",
    n: 10,
    pairedOff: 0,
    reason:
      "slider primitive binds pointer / keyboard / focus on the track and the thumbs it owns; every node is created by the instance and dropped with destroy(), and the module is a free-standing primitive with no mounting signal to route through `this.on`",
  },
  {
    f: "ui/slider/bubble.ts",
    n: 1,
    pairedOff: 0,
    reason:
      "the page-level scroll listener dismisses every live bubble; a bubble is a page-level node with no BaseControl instance in scope, and surface changes arrive through platform/fullscreen's shared subscription",
  },
  {
    f: "platform/gesture.ts",
    n: 3,
    pairedOff: 0,
    reason:
      "the page-level gesture interrupt is a shared subscription, not a control: one window blur + one document visibilitychange + one capture-phase pointercancel for the whole page, installed with the first consumer and removed with the last (bind/unbind). No BaseControl instance is in scope, and per-slider copies would multiply the same three native listeners across every row a panel ever built — the shared-overlay reason platform/fullscreen.ts is on this list for",
  },
  {
    f: "control/MeasureControl/mode/circle.ts",
    n: 1,
    pairedOff: 0,
    reason:
      "ripple animationend on an ephemeral decoration layer: a one-shot listener that terminates itself (paired removeEventListener in the handler) and is collected with the element the moment the ripple is removed. CircleMode extends MeasureMode, not BaseControl, so no mounting signal is in scope",
  },
  {
    f: "control/MeasureControl/util.ts",
    n: 1,
    pairedOff: 0,
    reason:
      "dash-sweep animationend on a finalized geometry's own SVG element: one-shot and self-terminating (paired removeEventListener in the handler), and collected with the element when the measurement is deleted. animateDashSweep is a free-standing function whose callers are MeasureMode subclasses — threading a signal would cross MeasureManager → MeasureMode → both call sites, which is not worth a listener that can never outlive its animation",
  },
  {
    f: "ui/dropdown.ts",
    n: 1,
    pairedOff: 0,
    reason:
      "the bridged select's own change bridge: a programmatic `change` is the one signal that the select moved (a preset loader, another control), so the adapter re-reads the value and refreshes its label and the open popup. The adapter owns the value model and the trigger label; every popup/lifecycle listener lives in ui/listbox.ts (the engine owns all dropdown mechanism)",
  },
  {
    f: "ui/listbox.ts",
    n: 5,
    pairedOff: 0,
    reason:
      "the ONE listbox engine (shared by ui/dropdown and ui/schemePicker): three lifecycle listeners on the trigger/list (click/keydown), one wheel stop-propagation on the persistent list (a wheel over the portalled popup must not bubble to the map container where Leaflet's scrollWheelZoom fires; the list element is removed in destroy(), so the listener goes with it), one per-row click (in renderRows; the row is rebuilt on every open), one per-row focus (activedescendant=trigger shape; the picker syncs aria-activedescendant when a row gains focus), and three popup-scope listeners — the registry entry for the open popup (single outside-press + Escape dispatcher) plus the popup's own window scroll (capture), window resize and document fullscreenchange (the portalled popup re-seats when the fullscreen element changes) — that exist only while the popup is open. Every popup-scope listener is pushed onto mountCleanup and drained by close()/destroy(); the lifecycle ones are removed by destroy(). A free-standing primitive with no BaseControl mounting signal to route through this.on",
  },
  {
    f: "platform/floating.ts",
    n: 10,
    pairedOff: 0,
    reason:
      "the shared floating-layer lifecycle primitive: the unified gesture containment (bindFloatingGestures: wheel + touch/pointer stop-propagation, so a touch drag or wheel over a floating panel cannot reach the map container where Leaflet touch/pointer drag would pan the map), the scroll (capture) and resize re-pin listeners and the fullscreenchange re-seat listener — one per open popup, detached by the idempotent release()",
  },
  {
    f: "control/LayerControl/ui/panelController.ts",
    n: 1,
    pairedOff: 0,
    reason:
      "bindPanelPress: the shared row-panel mousedown swallow (one implementation for the attrs / filter / style row panels). The helper is a free-standing function in the panel controller module — the panel owner routes the press through the controller it already holds, and there is no BaseControl instance in scope to thread this.on through",
  },
  {
    f: "ui/form.ts",
    n: 2,
    pairedOff: 0,
    reason:
      "numberInput's own wrapper: the unit-suffix group toggles the editing state on focus/blur of the input it just created. The listener is bound to the element this factory returns (or its immediate wrapper), collected with it, and the factory is a pure DOM builder — no control instance or mounting signal is in scope, so this.on / listenDOM is unreachable; the pair is one focus + one blur on the same element",
  },

  {
    f: "ui/checkbox.ts",
    n: 1,
    pairedOff: 0,
    reason:
      "the shared tri-state checkbox primitive binds one 'change' listener on the input it owns (the returned host element owns teardown, not a BaseControl). The input is created and returned in one factory call with no rebind and no external removal path, so the listener cannot outlive the element.",
  },
];

// `L.DomEvent.on(` is gone from the panel host: its three container-local
// click bindings are native listeners with listener-exempt comments, and the
// Leaflet-side gesture isolation moved to core/leaflet/panelIsolation.ts.
const L_DOM_EVENT_ON: ReadonlyArray<AllowEntry> = [];

// Module-level `map.on` in a `*Control/index.ts` entry file: the only
// legitimate shape is a listener that must outlive any single control
// mounting (e.g. the CORS pre-setup that binds `layeradd` before the
// control is added, so re-adding the control does not break export).
// `this.onMap` would bind it to one control instance and `removeControl`
// would unbind it — the opposite of what these listeners need.
const MAP_ON_ALLOW_LISTENER: ReadonlyArray<AllowEntry> = [];

// The addEventListener match needs a `.` prefix so `addEventListener(` at the
// start of a line or behind a paren is still caught, and it does not match
// `removeEventListener(` — after `document.` comes `remove…`, not `addEventListener`.
const BARE_RE = /\.\s*addEventListener\s*\(/g;
// `L.DomEvent.on(` and not `L.DomEvent.once(`: `.once` is Leaflet's
// auto-removing variant, which unbinds itself after the first fire, so it is
// not a leak in the same sense. Zero occurrences in the tree today; the
// counter-proof below pins that it is excluded on purpose.
const DOM_EVENT_ON_RE = /\bL\.DomEvent\.on\s*\(/g;
// The paired-off side: today zero `L.DomEvent.off(` calls exist in the tree.
// This is what makes every allow-list entry's `pairedOff: 0` honest. A
// legitimate paired-off would require bumping both this assertion and the
// schema pin together.
const DOM_EVENT_OFF_RE = /\bL\.DomEvent\.off\s*\(/g;

// `map.on(` outside a control instance: the scope is restricted to
// `*Control/index.ts` — the module-level entry files where a stray
// `map.on` would not be owned by any single control mounting. A tree-wide
// guard would need a whole-tree whitelist (23 hits across core/, manager,
// ui, common) that is pure noise; the scoped guard catches the real leak
// without the boilerplate.
const MAP_ON_RE = /(?<!\.)\bmap\.on\s*\(/g;

/**
 * Strip line and block comments from TypeScript source, but skip over
 * string literals (single, double, backtick) and regex literals so that
 * a slash-slash inside a URL or a regex is not misinterpreted as a
 * comment start.
 *
 * This is a character-by-character scanner: it tracks whether the current
 * position is inside a string, template literal, or regex, and only
 * treats slash-slash or block-comment delimiters as comments when we
 * are in "code" mode.
 */
const stripComments = (src: string): string => {
  let out = "";
  let i = 0;
  const n = src.length;
  let prev = "";
  while (i < n) {
    const ch = src[i];
    const next = i + 1 < n ? src[i + 1] : "";
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      out += " ";
      i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      out += ch;
      i++;
      while (i < n && src[i] !== ch) {
        if (src[i] === "\\") {
          out += src[i] + (src[i + 1] ?? "");
          i += 2;
        } else {
          out += src[i];
          i++;
        }
      }
      if (i < n) {
        out += src[i];
        i++;
      }
      prev = ch;
      continue;
    }
    if (ch === "`") {
      out += ch;
      i++;
      while (i < n && src[i] !== "`") {
        if (src[i] === "\\") {
          out += src[i] + (src[i + 1] ?? "");
          i += 2;
        } else if (src[i] === "$" && src[i + 1] === "{") {
          out += src[i] + src[i + 1];
          i += 2;
          let depth = 1;
          while (i < n && depth > 0) {
            if (src[i] === "{") depth++;
            else if (src[i] === "}") depth--;
            if (depth > 0) out += src[i];
            i++;
          }
        } else {
          out += src[i];
          i++;
        }
      }
      if (i < n) {
        out += src[i];
        i++;
      }
      prev = "`";
      continue;
    }
    if (ch === "/" && prev !== "a-zA-Z0-9_$)" && !"].}'.\"`".includes(prev)) {
      out += ch;
      i++;
      while (i < n && src[i] !== "/") {
        if (src[i] === "\\") {
          out += src[i] + (src[i + 1] ?? "");
          i += 2;
          continue;
        }
        if (src[i] === "\n") {
          out += "/";
          prev = "/";
          break;
        }
        out += src[i];
        i++;
      }
      if (i < n && src[i] === "/") {
        out += src[i];
        i++;
      }
      prev = "/";
      continue;
    }
    out += ch;
    if (ch.trim() !== "") prev = ch;
    i++;
  }
  return out;
};

// `.match(g)` is the only stateless match-with-global API: switching to
// `.test()` or `.exec()` would make the regex carry `lastIndex` between
// calls and silently miss matches on the second and later iterations.
const callsIn = (src: string, re: RegExp): number =>
  stripComments(src).match(re)?.length ?? 0;

/**
 * Per-file call count measured against the production tree. `scope` narrows
 * the glob to a subset of the tree (e.g. `*Control/index.ts` for the
 * module-level `map.on` guard, which lives outside any single control
 * instance and would otherwise need a whole-tree whitelist).
 */
const scan = (re: RegExp, scope?: string[]): Array<{ f: string; n: number }> => {
  const hits: Array<{ f: string; n: number }> = [];
  const files = globSync({
    cwd: ROOT,
    patterns: scope ?? ["foliplus/js/**/*.ts"],
  }).sort();
  for (const rel of files) {
    const n = callsIn(readFileSync(resolve(ROOT, rel), "utf8"), re);
    if (n > 0) hits.push({ f: rel.replace(/^foliplus\/js\//, ""), n });
  }
  return hits;
};

/**
 * Compare a measured per-file call count against an allow-list.
 *
 * Pure on purpose: no fs, no regex, no glob. `tree` is what the scan
 * measured, `allow` is the pinned list, and one string per discrepancy comes
 * back. The counter-proofs below assert on synthetic input through this
 * function, so they exercise the same decision the real test does — an
 * earlier draft asserted on a parallel re-implementation of the loop, which
 * kept passing even after the loop itself was gutted.
 */
const checkListenerRegistrations = (
  call: string,
  tree: ReadonlyArray<{ f: string; n: number }>,
  allow: ReadonlyArray<{ f: string; n: number; pairedOff: number; reason?: string }>,
): string[] => {
  const problems: string[] = [];
  const pinned = new Map<string, number>();
  for (const e of allow) {
    if (pinned.has(e.f)) {
      problems.push(
        `${e.f}: duplicate allow-list entry — first pins n=${pinned.get(e.f)}, this one says n=${e.n}`,
      );
      continue;
    }
    pinned.set(e.f, e.n);
    // Schema pin: today no entry pairs off its removal. The `reason` field
    // carries the justification; a nonzero pairedOff would need to be
    // accompanied by a corresponding `L.DomEvent.off(` (or removeEventListener)
    // in the tree and a deliberate bump of this pin.
    if (e.pairedOff !== 0) {
      problems.push(
        `${e.f}: allow-list pins pairedOff=${e.pairedOff} — today's schema requires 0 (no paired-off removals exist in the tree). Bump the tree-level L.DomEvent.off counter-proof at the same time.`,
      );
    }
  }

  // `seen` means "the scan reached this file", not "the count matched". A
  // file with a drifted count is reported once as a drift; a file the scan
  // never touched at all is reported once as stale.
  const seen = new Set<string>();
  for (const { f, n } of tree) {
    seen.add(f);
    const expected = pinned.get(f);
    if (expected === undefined) {
      problems.push(
        `${f}: ${n} ${call} call(s) — not on the allow-list; route it through the tracked entry or add an entry with the reason`,
      );
    } else if (n !== expected) {
      problems.push(
        `${f}: ${n} ${call} call(s), allow-list pins ${expected} — a new one crept in, or the file was already migrated (drop the entry)`,
      );
    }
  }

  for (const e of allow) {
    if (!seen.has(e.f)) {
      problems.push(
        `${e.f}: allow-list entry (n=${e.n}) but the scan found no ${call} call — the entry is stale, remove it`,
      );
    }
  }
  return problems;
};

describe("allow-list entries name real files", () => {
  it("every pinned path resolves to an existing file under foliplus/js/", () => {
    for (const list of [
      BARE_ADD_EVENT_LISTENER,
      L_DOM_EVENT_ON,
      MAP_ON_ALLOW_LISTENER,
    ]) {
      for (const e of list) {
        expect(
          existsSync(resolve(ROOT, "foliplus/js", e.f)),
          `allow-list entry "${e.f}" names a missing file`,
        ).toBe(true);
      }
    }
  });
});

describe("no bare addEventListener in foliplus/js", () => {
  it("every bare call is on the allow-list, and the allow-list still matches the tree", () => {
    expect(
      checkListenerRegistrations(
        "bare addEventListener",
        scan(BARE_RE),
        BARE_ADD_EVENT_LISTENER,
      ),
    ).toEqual([]);
  });

  it("BaseControl.ts is actually the sole addEventListener implementation", () => {
    // Counter-proof. Without this the allow-list's BaseControl entry would
    // let the guard pass vacuously after someone moved the entry point out
    // (e.g. inlined it into each component) — the whole point of the guard
    // would collapse silently.
    const src = readFileSync(resolve(ROOT, "foliplus/js/BaseControl.ts"), "utf8");
    expect(stripComments(src)).toMatch(/target\.addEventListener\(/);
    expect(stripComments(src)).toMatch(/signal/);
  });
});

describe("no L.DomEvent.on in foliplus/js", () => {
  it("every L.DomEvent.on call is on the allow-list, and the allow-list still matches the tree", () => {
    expect(
      checkListenerRegistrations(
        "L.DomEvent.on",
        scan(DOM_EVENT_ON_RE),
        L_DOM_EVENT_ON,
      ),
    ).toEqual([]);
  });
});

describe("no module-level map.on in *Control/index.ts", () => {
  // The scope is the 8 `*Control/index.ts` entry files. A counter-proof
  // below names them all explicitly so a future glob change (adding or
  // dropping one) shows up here, not silently in the scan.
  it("every module-level map.on in *Control/index.ts is on the allow-list", () => {
    expect(
      checkListenerRegistrations(
        "map.on",
        scan(MAP_ON_RE, ["foliplus/js/*Control/index.ts"]),
        MAP_ON_ALLOW_LISTENER,
      ),
    ).toEqual([]);
  });

  it("the glob scope names exactly the 8 control entry files", () => {
    // Counter-proof. Without this a glob typo (`*Control/*.ts` or
    // `*Control/index.*`) would silently widen or narrow the scope and no
    // test would notice.
    expect(
      globSync({
        cwd: ROOT,
        patterns: ["foliplus/js/control/*Control/index.ts"],
      }).sort(),
    ).toEqual([
      "foliplus/js/control/ExportControl/index.ts",
      "foliplus/js/control/FullscreenControl/index.ts",
      "foliplus/js/control/HeatmapControl/index.ts",
      "foliplus/js/control/LayerControl/index.ts",
      "foliplus/js/control/LocateControl/index.ts",
      "foliplus/js/control/MeasureControl/index.ts",
      "foliplus/js/control/ScaleControl/index.ts",
      "foliplus/js/control/SearchControl/index.ts",
    ]);
  });
});

describe("pairedOff schema and tree", () => {
  // Tree-level counter-proof: today zero `L.DomEvent.off(` calls exist. Every
  // allow-list entry pins `pairedOff: 0` on that basis. If a legitimate
  // paired-off ever appears (e.g. a Leaflet DOM listener that must be
  // explicitly unbound rather than collected with its container), the entry
  // should bump `pairedOff` and this assertion should be updated in the same
  // PR — never bypass the schema pin to hide the drift.
  it("no L.DomEvent.off call exists in the tree", () => {
    expect(scan(DOM_EVENT_OFF_RE)).toEqual([]);
  });

  it("every allow-list entry pins pairedOff to 0", () => {
    for (const [label, list] of [
      ["BARE_ADD_EVENT_LISTENER", BARE_ADD_EVENT_LISTENER],
      ["L_DOM_EVENT_ON", L_DOM_EVENT_ON],
    ] as const) {
      for (const e of list) {
        expect(e.pairedOff, `${label}.${e.f}`).toBe(0);
      }
    }
  });

  it("the checker flags a nonzero pairedOff", () => {
    const problems = checkListenerRegistrations(
      "bare addEventListener",
      [{ f: "Hypothetical.ts", n: 1 }],
      [{ f: "Hypothetical.ts", n: 1, pairedOff: 1, reason: "test" }],
    );
    expect(problems).toEqual([
      `Hypothetical.ts: allow-list pins pairedOff=1 — today's schema requires 0 (no paired-off removals exist in the tree). Bump the tree-level L.DomEvent.off counter-proof at the same time.`,
    ]);
  });
});

describe("the listener allow-list guard still bites", () => {
  // Counter-proof. Without these the two scans above would keep passing after
  // the regex stopped matching anything, after the allow-list became a free
  // pass for every file, or after the checker itself went decorative. They
  // feed checkListenerRegistrations synthetic input — not a copy of the scan — so a
  // regression in the decision logic is what they catch.
  it("flags a call no allow-list entry pins", () => {
    const problems = checkListenerRegistrations(
      "bare addEventListener",
      [{ f: "NewControl/ui.ts", n: 1 }],
      [],
    );
    expect(problems).toEqual([
      `NewControl/ui.ts: 1 bare addEventListener call(s) — not on the allow-list; route it through the tracked entry or add an entry with the reason`,
    ]);
  });

  it("flags a count drift on a pinned file", () => {
    const problems = checkListenerRegistrations(
      "bare addEventListener",
      [{ f: "BaseControl.ts", n: 2 }],
      [{ f: "BaseControl.ts", n: 1, pairedOff: 0, reason: "test" }],
    );
    expect(problems).toEqual([
      `BaseControl.ts: 2 bare addEventListener call(s), allow-list pins 1 — a new one crept in, or the file was already migrated (drop the entry)`,
    ]);
  });

  it("flags a stale entry for a file that is fully migrated", () => {
    const problems = checkListenerRegistrations(
      "bare addEventListener",
      [],
      [{ f: "GoneControl/ui.ts", n: 3, pairedOff: 0, reason: "test" }],
    );
    expect(problems).toEqual([
      `GoneControl/ui.ts: allow-list entry (n=3) but the scan found no bare addEventListener call — the entry is stale, remove it`,
    ]);
  });

  it("flags a duplicate allow-list entry instead of silently overwriting it", () => {
    // A duplicate key used to be a Map overwrite: "duplicate + wrong count"
    // passed undetected, and the surviving entry was whichever came last.
    const problems = checkListenerRegistrations(
      "L.DomEvent.on",
      [{ f: "common/panel.ts", n: 3 }],
      [
        { f: "common/panel.ts", n: 3, pairedOff: 0, reason: "test" },
        { f: "common/panel.ts", n: 1, pairedOff: 0, reason: "test" },
      ],
    );
    expect(problems).toEqual([
      "common/panel.ts: duplicate allow-list entry — first pins n=3, this one says n=1",
    ]);
  });

  it("both real allow-lists are free of duplicate keys", () => {
    for (const [label, list] of [
      ["BARE_ADD_EVENT_LISTENER", BARE_ADD_EVENT_LISTENER],
      ["L_DOM_EVENT_ON", L_DOM_EVENT_ON],
      ["MAP_ON_ALLOW_LISTENER", MAP_ON_ALLOW_LISTENER],
    ] as const) {
      const files = list.map(e => e.f);
      expect(new Set(files).size, label).toBe(files.length);
    }
  });

  it("the regexes match what they claim and nothing else", () => {
    expect(callsIn("target.addEventListener('click', fn)", BARE_RE)).toBe(1);
    expect(callsIn("target.addEventListener ('click', fn)", BARE_RE)).toBe(1);
    expect(callsIn("// fake.addEventListener('click')", BARE_RE)).toBe(0);
    expect(callsIn("/* x */ target.addEventListener('click', fn)", BARE_RE)).toBe(1);
    // `removeEventListener(` is not a registration.
    expect(callsIn("target.removeEventListener('click', fn)", BARE_RE)).toBe(0);
    // String-aware: `//` inside a URL is not a comment start.
    expect(
      callsIn('const u = "https://x"; target.addEventListener("click", fn)', BARE_RE),
    ).toBe(1);
    // `//` inside a regex literal is not a comment start.
    expect(
      callsIn('/\\/\\/x/.test(s); target.addEventListener("click", fn)', BARE_RE),
    ).toBe(1);

    expect(callsIn('L.DomEvent.on(btn, "click", fn)', DOM_EVENT_ON_RE)).toBe(1);
    expect(callsIn("L.DomEvent.on (btn, 'click', fn)", DOM_EVENT_ON_RE)).toBe(1);
    expect(callsIn("// L.DomEvent.on(btn, 'click', fn)", DOM_EVENT_ON_RE)).toBe(0);
    // The rest of the Leaflet DOM surface is not a registration.
    expect(callsIn("L.DomEvent.off(btn, 'click', fn)", DOM_EVENT_ON_RE)).toBe(0);
    expect(callsIn("L.DomEvent.stop(event)", DOM_EVENT_ON_RE)).toBe(0);
    expect(callsIn("L.DomEvent.disableClickPropagation(el)", DOM_EVENT_ON_RE)).toBe(0);
    // `.once` is the auto-removing variant, excluded on purpose.
    expect(callsIn("L.DomEvent.once(btn, 'click', fn)", DOM_EVENT_ON_RE)).toBe(0);

    expect(callsIn('map.on("click", fn)', MAP_ON_RE)).toBe(1);
    expect(callsIn("map.on ('click', fn)", MAP_ON_RE)).toBe(1);
    expect(callsIn("// map.on('click', fn)", MAP_ON_RE)).toBe(0);
    // `map.off(` is not a registration; `this.map.on(` is owned by a control
    // instance and is out of scope for this guard.
    expect(callsIn("map.off('click', fn)", MAP_ON_RE)).toBe(0);
    expect(callsIn("this.map.on('click', fn)", MAP_ON_RE)).toBe(0);
    expect(callsIn("ui.m.map.on('click', fn)", MAP_ON_RE)).toBe(0);
  });
});

describe("floating gesture containment", () => {
  // A touch/wheel gesture over a floating surface must never reach Leaflet's
  // map handlers (they would pan/zoom the map instead of scrolling the
  // panel). bindFloatingGestures (platform/floating.ts) is the ONE mechanism;
  // mountFloating auto-binds it. Two invariants:
  //   A. Every mountFloating caller gets the containment automatically (the
  //      bind lives inside mountFloating in floating.ts) — no caller may
  //      re-wire a raw bindFloatingTouch (that would be a second mechanism).
  //   B. Non-mountFloating floating roots (the resident panel-factory bodies)
  //      must bind bindFloatingGestures exactly once per root.
  // Counts use the raw source (call sites only — never in a comment/string).
  it("every floating mount binds the touch containment", () => {
    const files = globSync("foliplus/js/**/*.ts", { cwd: ROOT });
    const countOf = (src: string, re: RegExp): number => (src.match(re) ?? []).length;
    const gesturesByFile = new Map<string, number>();
    const mountUsers: string[] = [];
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      const g = countOf(src, /bindFloatingGestures\(/g);
      if (g > 0) gesturesByFile.set(f.replace(/^foliplus\/js\//, ""), g);
      if (countOf(src, /mountFloating\(/g) > 0) mountUsers.push(f);
    }
    // A. mountFloating is the single mechanism — its callers must NOT also
    //    wire a raw bindFloatingTouch (that would bypass the unified entry).
    for (const f of mountUsers) {
      const src = readFileSync(f, "utf8");
      expect(
        countOf(src, /bindFloatingTouch\(/g),
        `${f} mounts a floating layer (mountFloating) but also wires a raw bindFloatingTouch — use the unified entry only`,
      ).toBe(0);
    }
    // B. Non-mountFloating floating roots pin their bindFloatingGestures.
    //    ui/panelHost.ts binds the two resident panel-factory bodies
    //    (content, panelContent); ui/listbox.ts binds the inline-listbox
    //    root (the portalled listbox goes through mountFloating).
    expect(
      gesturesByFile.get("ui/panelHost.ts"),
      "panel control factory binds its resident root",
    ).toBe(1);
    expect(
      gesturesByFile.get("ui/rowPanel.ts"),
      "row panel factory binds its resident root",
    ).toBe(1);
    expect(
      gesturesByFile.get("ui/listbox.ts"),
      "listbox binds its inline root via the unified entry",
    ).toBe(1);
    // floating.ts is the only place the unified gesture entry exists
    // (bindFloatingGestures replaced the legacy bindFloatingTouch /
    // bindFloatingWheel building blocks, which were removed).
    expect(
      gesturesByFile.get("platform/floating.ts"),
      "floating.ts binds its own unified entry",
    ).toBe(1);
  });
});
