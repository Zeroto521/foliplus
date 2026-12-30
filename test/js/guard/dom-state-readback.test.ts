// test/js/guard/dom-state-readback -- persisted UI intent is read from its owner,
// not from the DOM. A class on an element is a RENDERED projection: reading it
// back to decide persisted state (folded / expanded / selected) makes the
// projection a second source of truth -- it can be painted by another
// component, lag one frame, or vanish in a refactor while the state owner still
// says otherwise. Physical facts (HIDDEN = "not rendered") stay allowed with a
// reason.
//
// Two tiers, one rule set:
// - CLASS-LIST face, every file under foliplus/js: the section 8 invariant names
//   classList.contains(<state>) without a subtree limit, so the class-list
//   detectors (the dotted call with an identifier or a literal, the bracket
//   form, and getAttribute("class")) scan the whole production tree.
// - ATTRIBUTE face, the domain subtree only: dataset reads, non-class
//   getAttribute reads and className reads stay a violation in the domain
//   layer, exactly as before. Outside the domain they are identity/action/aria
//   faces (data-layer-id, data-action, opts.className), not the derived-state
//   read the invariant bans; widening them would bury the signal in an
//   allowlist of every attribute read in the tree.
import { jsRelativeSources, maskComments } from "./kit/sourceScan.js";
import { codeOnly } from "./kit/vocabularyScan.js";
import { describe, expect, it } from "vitest";

const DOMAIN = "control/LayerControl/domain/";

/** file -> the class/attribute expressions it may read and why. Exact rows:
 *  a read is allowed only when it ends with one of the listed names, and every
 *  row must still hit (stale entries fail the guard). */
const ALLOWED: Record<string, { reads: readonly string[]; reason: string }> = {
  "control/ExportControl/crop.ts": {
    reads: [
      "CONST.CLASSES.HANDLE",
      "CONST.CLASSES.EXPORT_CROP_CENTER",
      "CONST.CLASSES.EXPORT_BOX",
    ],
    reason:
      "hit-testing the event target against this control's own crop handles: the class is the clicked affordance identity",
  },
  "control/ExportControl/renderer/marker.ts": {
    reads: ["getAttribute(class)"],
    reason:
      "an asset-failure note reads back the svg class it just rendered, for the diagnostic message only",
  },
  "control/FullscreenControl/logic.ts": {
    reads: ["CLASSES.PSEUDO_FULLSCREEN"],
    reason:
      "the pseudo-fullscreen class is the platform's rendered fullscreen fact (platform/fullscreen.ts owns the write)",
  },
  "control/LayerControl/domain/visibility.ts": {
    reads: ["HIDDEN"],
    reason:
      "the container factor reads HIDDEN as the rendered face; fold state must come from the fold store",
  },
  "control/LayerControl/ui/apply.ts": {
    reads: ["HIDDEN"],
    reason:
      "canvas HIDDEN is the rendered truth for canvas-only surfaces, not a stored intent",
  },
  "control/LayerControl/ui/focus/focusMarquee.ts": {
    reads: ["leaflet-interactive"],
    reason:
      "Leaflet's own class marks interactive paths; it is a renderer fact, not foliplus state",
  },
  "control/LayerControl/ui/listPanel/cursor.ts": {
    reads: ["CONST.CLASSES.TOGGLE_ALL"],
    reason:
      "the role header's class is the row identity the cursor walks; painted by the row builder",
  },
  "control/LayerControl/ui/listPanel/keyboard.ts": {
    reads: ["CONST.CLASSES.MORE_BTN", "CONST.CLASSES.FOLD_BTN"],
    reason: "routes keys by the focused element's identity class, a DOM focus fact",
  },
  "control/LayerControl/ui/listPanel/list.ts": {
    reads: ["CONST.CLASSES.FOCUSED"],
    reason: "reads the row it painted as focused to clear that transient highlight",
  },
  "control/LayerControl/ui/listPanel/railAdapter.ts": {
    reads: [
      "CONST.CLASSES.TOGGLE_ALL",
      "CONST.CLASSES.DRAG_OVER_BLOCKED",
      "CONST.CLASSES.DRAG_OVER_TOP",
      "CONST.CLASSES.DRAG_OVER_BOTTOM",
      "CONST.CLASSES.DRAG_OVER_INTO",
    ],
    reason:
      "the drag adapter reads back its own transient drop-hint classes; they are the gesture's visual state",
  },
  "control/LayerControl/ui/listPanel/rowFrame.ts": {
    reads: ["CONST.CLASSES.TOGGLE_ALL"],
    reason: "role header identity while framing a row, painted by the row builder",
  },
  "control/LayerControl/ui/overlayPanel/menu.ts": {
    reads: ["CONST.CLASSES.MENU_DELETE_PENDING"],
    reason: "the menu's own armed delete state, written and read by the same menu",
  },
  "control/LayerControl/ui/style/index.ts": {
    reads: [
      "CONST.CLASSES.STYLE_TOGGLE_INPUT",
      "CONST.CLASSES.STYLE_COLLIDE_INPUT",
      "CONST.CLASSES.STYLE_FIELD_SELECT",
      "CONST.CLASSES.STYLE_FORMAT_SELECT",
    ],
    reason:
      "the style panel reads its own input elements by class while wiring handlers",
  },
  "core/layer/runtime/pane.ts": {
    reads: ["LAYER_PANE_CLASS"],
    reason:
      "pane class is the physical pane identity (the container node), not a state projection",
  },
  "core/leaflet/markerIcon/apply.ts": {
    reads: ["identity.glyphToken", "identity.glyphPrefix"],
    reason: "the marker icon compares against the identity classes it wrote itself",
  },
  "platform/fullscreen.ts": {
    reads: ["PSEUDO_FULLSCREEN_CLASS"],
    reason:
      "the platform module owns that class; the read is a writer idempotence check",
  },
  "ui/label/labelControl.ts": {
    reads: [
      "LABEL_CLASS.STYLE_TOGGLE_INPUT",
      "LABEL_CLASS.STYLE_COLLIDE_INPUT",
      "LABEL_CLASS.STYLE_FORMAT_SELECT",
    ],
    reason: "the label widget reads its own form inputs by class while syncing values",
  },
  "ui/panel/fold.ts": {
    reads: ["PANEL_CLASS.EXPANDED", "PANEL_CLASS.COLLAPSED"],
    reason:
      "this module is the one fold writer; reads are self-checks and the overlay entry's isOpen",
  },
  "ui/panel/host.ts": {
    reads: ["PANEL_CLASS.EXPANDED"],
    reason: "post-restore re-pricing checks the class the fold writer just set",
  },
  "ui/slider/index.ts": {
    reads: ["SLIDER_CLASS.DOT_CURRENT"],
    reason: "the slider reads its own painted current-dot marker to pick the next one",
  },
};

/** file -> the class expressions read back from the DOM.
 *  Every spelling a future author could reach for is a read: the dotted call
 *  with an identifier or a string literal, the bracket form, and className.
 *  The attribute face is only collected in the domain subtree (see header). */
const readbackSites = (sources: ReadonlyMap<string, string>): Map<string, string[]> => {
  const out = new Map<string, string[]>();
  for (const [file, src] of sources) {
    const code = codeOnly(src);
    const raw = maskComments(src);
    const hits = [
      ...[...code.matchAll(/classList\.contains\(\s*([A-Za-z0-9_.$]+)/g)].map(
        match => match[1],
      ),
      ...[...raw.matchAll(/classList\.contains\(\s*["'`]([^"'`]+)["'`]/g)].map(
        match => match[1],
      ),
      ...[...raw.matchAll(/classList\[\s*["']contains["']\s*\]\(/g)].map(
        () => "classList[contains]",
      ),
      ...[...raw.matchAll(/getAttribute\(\s*["']class["']/g)].map(
        () => "getAttribute(class)",
      ),
      ...(file.startsWith(DOMAIN)
        ? [
            ...[...raw.matchAll(/\.dataset\.([A-Za-z0-9_]+)/g)].map(
              match => `dataset.${match[1]}`,
            ),
            ...[...raw.matchAll(/\.getAttribute\(\s*["']([^"']+)["']/g)].map(
              match => `getAttribute(${match[1]})`,
            ),
            // A className READ is a property access. The object-literal key, the
            // assignment and the shorthand `{ className }` are not DOM reads.
            ...[...raw.matchAll(/\.className\b(?!\s*=)/g)].map(() => "className"),
          ]
        : []),
    ];
    if (hits.length > 0) out.set(file, [...new Set(hits)]);
  }
  return out;
};

/** Reads outside their allowlisted class set. */
const unallowedReads = (
  sites: Map<string, string[]>,
  allowed: Record<string, { reads: readonly string[]; reason: string }>,
): string[] => {
  const out: string[] = [];
  for (const [file, reads] of sites) {
    const row = allowed[file];
    for (const read of reads) {
      if (!row || !row.reads.some(name => read.endsWith(name))) {
        out.push(`${file}: reads ${read} back from the DOM`);
      }
    }
  }
  return out;
};

/** Allowlist entries that no longer hit (stale exemption). Per-read, not
 *  per-file: an allowed read name that no read expression ends with is stale
 *  even when the file still has other allowed reads. A file-level check lets
 *  one surviving read hide the rest — e.g. an allowlisted read whose source
 *  site was renamed would pass while the admission quietly rotted. */
const staleEntries = (
  sites: Map<string, string[]>,
  allowed: Record<string, { reads: readonly string[]; reason: string }>,
): string[] =>
  Object.entries(allowed).flatMap(([file, { reads }]) =>
    reads
      .filter(name => !(sites.get(file) ?? []).some(read => read.endsWith(name)))
      .map(name => `${file}: ${name}`),
  );

describe("DOM state readback stays at physical facts", () => {
  const sources = jsRelativeSources(process.cwd());
  const sites = readbackSites(sources);

  it("scans the real JS tree, both faces", () => {
    expect(sources.size).toBeGreaterThan(300);
    // The class face is not vacuous outside the domain: a known non-domain
    // class read is found (the old domain-only scope missed it), and the
    // attribute face still has the domain subtree it started with.
    expect(sites.get("ui/panel/fold.ts")?.length ?? 0).toBeGreaterThan(0);
    expect([...sources.keys()].some(file => file.startsWith(DOMAIN))).toBe(true);
  });

  it("reads no persisted intent back from the DOM", () => {
    expect(unallowedReads(sites, ALLOWED)).toEqual([]);
  });

  it("keeps no stale allowlist entry", () => {
    expect(staleEntries(sites, ALLOWED)).toEqual([]);
    for (const row of Object.values(ALLOWED)) {
      expect(row.reason.length).toBeGreaterThan(20);
    }
  });

  it("turns RED on a per-read stale allowlist entry the file-level check hides", () => {
    // One surviving read keeps the file non-empty, so the old file-level check
    // returned [] here; the per-read check must still report the dead name.
    const injected = new Map([["control/LayerControl/ui/apply.ts", ["HIDDEN"]]]);
    const allowed = {
      "control/LayerControl/ui/apply.ts": {
        reads: ["HIDDEN", "EXPANDED"],
        reason: "reason",
      },
    };
    expect(staleEntries(injected, allowed)).toEqual([
      "control/LayerControl/ui/apply.ts: EXPANDED",
    ]);
    // A fully-dropped file is still stale, and a fully-matching file is not.
    expect(
      staleEntries(
        new Map([["control/LayerControl/ui/apply.ts", ["HIDDEN"]]]),
        {
          "control/LayerControl/ui/apply.ts": {
            reads: ["HIDDEN"],
            reason: "reason",
          },
        },
      ),
    ).toEqual([]);
  });

  /** One synthetic file through the real scanner: the RED control does not
   *  need the production tree, and rescanning it per spelling would only make
   *  the guard slower and time-out prone. */
  const injectedSites = (file: string, source: string): Map<string, string[]> =>
    readbackSites(new Map([[file, source]]));

  it("turns RED on every other readback spelling", () => {
    const file = "control/LayerControl/domain/fake.ts";
    for (const source of [
      'const folded = el.classList.contains("folded");',
      'const folded = el.classList["contains"](FOLDED);',
      "const folded = el.className.includes('folded');",
      "const folded = el.dataset.folded;",
      'const folded = el.getAttribute("class");',
      'const folded = el.getAttribute("data-folded");',
    ]) {
      expect(
        unallowedReads(injectedSites(file, source), ALLOWED).length,
      ).toBeGreaterThan(0);
    }
  });

  it("turns RED on a class-state read outside the domain", () => {
    const file = "control/ExportControl/fake.ts";
    expect(
      unallowedReads(
        injectedSites(
          file,
          "if (el.classList.contains(PANEL_CLASS.EXPANDED)) close();",
        ),
        ALLOWED,
      ),
    ).toEqual([`${file}: reads PANEL_CLASS.EXPANDED back from the DOM`]);
  });

  it("turns RED on a fold-state readback", () => {
    const file = "control/LayerControl/domain/fake.ts";
    expect(
      unallowedReads(
        injectedSites(
          file,
          "const folded = el.classList.contains(CONST.CLASSES.FOLDED);",
        ),
        ALLOWED,
      ),
    ).toEqual([`${file}: reads CONST.CLASSES.FOLDED back from the DOM`]);
  });
});
