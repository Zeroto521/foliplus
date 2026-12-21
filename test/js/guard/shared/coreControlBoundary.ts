// test/js/guard/shared/coreControlBoundary — the tracked core/control boundary manifest.
//
// The design note asks for one table: which of eight concerns core owns,
// which control owns, and how each boundary is read and written. That table lived
// only in prose, so any row could drift silently. This module is the tracked copy:
// core-control-boundary.test.ts validates it and scans the production sources for
// violations of the rules it names.
//
// A row is either enforced by named rules or explicitly planned for a later batch
// with a reason. A planned row is not a waiver: the batch is a fixed list, so an
// unowned row cannot hide behind free text.
import { stripComments } from "./source-scan.js";

type BoundaryOwner = "core" | "control" | "split";

type BoundaryEnforcement =
  | { readonly kind: "rules"; readonly rules: readonly string[] }
  | { readonly kind: "planned"; readonly batch: string; readonly reason: string };

/** Where a boundary is read from. A real module is a repo path whose
 *  existence the guard asserts; a concept spread over several files is a
 *  label with the reason it cannot name one path. */
type ReadSeam =
  { readonly path: string } | { readonly label: string; readonly reason: string };

type BoundaryEntry = {
  readonly id: number;
  readonly topic: string;
  readonly owner: BoundaryOwner;
  readonly readSeam: ReadSeam;
  readonly writeEntry: string;
  readonly event: string;
  readonly enforcement: BoundaryEnforcement;
};

type AllowEntry = {
  readonly file: string;
  readonly count: number;
  readonly reason: string;
};

type BoundaryRule = {
  readonly id: string;
  readonly statement: string;
  /** The only files allowed to violate the raw scan, count-exact. */
  readonly allow: readonly AllowEntry[];
};

const OWNERS: readonly BoundaryOwner[] = ["core", "control", "split"];
/** This guard owns the enforced rows; planned rows are the only legal deferrals. */
const PLANNED_BATCHES = [
  "filter-state",
  "label-dimension",
  "focus-session",
  "export-timing",
] as const;

/** The eight rows, in the note's order. */
const BOUNDARY_ENTRIES: readonly BoundaryEntry[] = [
  {
    id: 1,
    topic: "panel DOM",
    owner: "control",
    readSeam: { path: "foliplus/js/control/LayerControl/ui/panelController.ts" },
    writeEntry: "control/LayerControl/ui/** DOM builders",
    event: "CONTROL_OVERLAY_CLEAR",
    enforcement: {
      kind: "rules",
      rules: ["core-never-imports-control", "core-layer-dom-allowlist"],
    },
  },
  {
    id: 2,
    topic: "overlay/surface state",
    owner: "split",
    readSeam: {
      path: "foliplus/js/control/LayerControl/ui/overlayPanel/openSurface.ts",
    },
    writeEntry: "openSurface/closeSurface/clearSurface",
    event: "CONTROL_OVERLAY_CLEAR",
    enforcement: { kind: "rules", rules: ["overlay-open-single-writer"] },
  },
  {
    id: 3,
    topic: "filter condition input",
    owner: "split",
    readSeam: { path: "foliplus/js/core/layer/model/filterAst.ts" },
    writeEntry: "filter command -> applyCommand",
    event: "LAYER_FILTER_CHANGED",
    enforcement: {
      kind: "planned",
      batch: "filter-state",
      reason:
        "the filter state-ownership work moves the remaining controller fields; a boundary guard here would duplicate filter-doc-boundary",
    },
  },
  {
    id: 4,
    topic: "label rendering",
    owner: "split",
    readSeam: {
      label: "View.layer(id).label (target)",
      reason:
        "the label read is an accessor across the priority chain (dimension registry + invariant #5), not one module",
    },
    writeEntry: "label command -> dimension registry",
    event: "LAYER_VIEW_CHANGED",
    enforcement: {
      kind: "planned",
      batch: "label-dimension",
      reason:
        "label is the last duck-typed dimension; the dimension-registry and invariant-#5 guards own the priority chain until it migrates",
    },
  },
  {
    id: 5,
    topic: "focus session",
    owner: "split",
    readSeam: {
      label: "FocusSession snapshot",
      reason:
        "the session fields are still spread across FocusController and the overlay entry; the focus-session work unifies them first",
    },
    writeEntry: "focus/cancel command",
    event: "semantic focus event",
    enforcement: {
      kind: "planned",
      batch: "focus-session",
      reason:
        "the session fields are still spread across FocusController and the overlay entry; that work unifies them before a guard can pin one accessor",
    },
  },
  {
    id: 6,
    topic: "export clipping",
    owner: "control",
    readSeam: { path: "foliplus/js/control/ExportControl/session.ts" },
    writeEntry: "ExportControl crop/session",
    event: "EXPORT_STARTED/EXPORT_FINISHED",
    enforcement: {
      kind: "planned",
      batch: "export-timing",
      reason:
        "the crop is UI-local and single-owned today; the export-timing work adds the protocol-literal guard once the export contract consumers are audited",
    },
  },
  {
    id: 7,
    topic: "timer owner",
    owner: "split",
    readSeam: { path: "foliplus/js/platform/timer.ts" },
    writeEntry: "platform timer primitive",
    event: "none",
    enforcement: { kind: "rules", rules: ["raw-timers-only-in-platform"] },
  },
  {
    id: 8,
    topic: "event bus wiring",
    owner: "split",
    readSeam: { path: "foliplus/js/core/event/eventBus.ts" },
    writeEntry: "publish()",
    event: "EVENTS.*",
    enforcement: { kind: "rules", rules: ["event-bus-single-instance"] },
  },
];

/** The rules a row can name. Allowlists are burn-down: a gone site is stale. */
const BOUNDARY_RULES: readonly BoundaryRule[] = [
  {
    id: "core-never-imports-control",
    statement: "core imports nothing from #control/; the dependency runs one way",
    allow: [],
  },
  {
    id: "raw-timers-only-in-platform",
    statement:
      "setTimeout/setInterval/requestAnimationFrame are owned by platform primitives, not ad-hoc call sites",
    allow: [
      {
        file: "foliplus/js/control/ExportControl/renderer/index.ts",
        count: 1,
        reason:
          "the export renderer waits one frame for tile paint before the canvas pass; export timing is audited separately",
      },
      {
        file: "foliplus/js/control/LayerControl/ui/focus/focusMarquee.ts",
        count: 2,
        reason:
          "cancel + schedule of the one marquee rAF; the focus-session work moves it onto the platform primitive",
      },
      {
        file: "foliplus/js/core/geocode/rateLimit.ts",
        count: 1,
        reason:
          "the provider rate-limit window is domain policy in core/geocode; platform has no rate-limit owner",
      },
      {
        file: "foliplus/js/ui/slider/bubble.ts",
        count: 3,
        reason: "slider bubble fade timers; the slider owns its animation lifetime",
      },
      {
        file: "foliplus/js/ui/slider/index.ts",
        count: 5,
        reason:
          "slider drag/animation frame timers; the slider owns its animation lifetime",
      },
    ],
  },
  {
    id: "event-bus-single-instance",
    statement: "the per-map EventBus is constructed only by core/event",
    allow: [],
  },
  {
    id: "overlay-open-single-writer",
    statement: "overlay entries are opened only at the recorded writers",
    allow: [
      {
        file: "foliplus/js/control/LayerControl/ui/panelController.ts",
        count: 1,
        reason:
          "the attach point for a floating panel; openSurface owns the other writes",
      },
      {
        file: "foliplus/js/control/MeasureControl/mode/marker.ts",
        count: 1,
        reason:
          "MeasureControl's marker mode opens its own overlay entry; outside the LayerControl surface machine",
      },
      {
        file: "foliplus/js/core/leaflet/panelOverlay.ts",
        count: 1,
        reason:
          "the Leaflet panel overlay adapter opens its entry; core leaflet owns the physical overlay",
      },
      {
        file: "foliplus/js/ui/panel/fold.ts",
        count: 1,
        reason: "shared fold panel opener; it converges behind the surface machine",
      },
    ],
  },
  {
    id: "core-layer-dom-allowlist",
    statement:
      "core/layer builds DOM only in its runtime adaptation files, never panel DOM",
    allow: [
      {
        file: "foliplus/js/core/layer/runtime/layerFactory.ts",
        count: 1,
        reason:
          "mounts a canvas face into its already-created pane: physical adaptation, not panel DOM",
      },
      {
        file: "foliplus/js/core/layer/runtime/pane.ts",
        count: 9,
        reason: "creates and fills Leaflet panes: the physical map host, not panel DOM",
      },
    ],
  },
];

type Hit = { readonly file: string; readonly line: number; readonly message: string };

const codeLines = (src: string): string[] => stripComments(src).split(/\r?\n/);

const scanLines = (
  sources: Record<string, string>,
  include: (file: string) => boolean,
  pattern: RegExp,
  message: string,
): Hit[] =>
  Object.entries(sources)
    .filter(([file]) => include(file))
    .flatMap(([file, src]) =>
      codeLines(src).flatMap((line, index) =>
        pattern.test(line) ? [{ file, line: index + 1, message }] : [],
      ),
    );

/** One scanner per rule. They take injected sources so RED is provable. */
const SCANNERS: Record<string, (sources: Record<string, string>) => Hit[]> = {
  "core-never-imports-control": sources =>
    scanLines(
      sources,
      file => file.startsWith("foliplus/js/core/"),
      /(?:from|import)\s*\(?\s*["']#control\//,
      "core imports control",
    ),
  "raw-timers-only-in-platform": sources =>
    scanLines(
      sources,
      file => !file.startsWith("foliplus/js/platform/"),
      /\b(?:setTimeout|setInterval|requestAnimationFrame|clearTimeout|clearInterval|cancelAnimationFrame)\s*\(/,
      "raw timer outside platform",
    ),
  "event-bus-single-instance": sources =>
    scanLines(
      sources,
      file => !file.startsWith("foliplus/js/core/event/"),
      /\bnew EventBus\b/,
      "second EventBus instance",
    ),
  "overlay-open-single-writer": sources =>
    scanLines(
      sources,
      () => true,
      /\b(?:overlay|registry|overlayRegistry)\.open\(/,
      "overlay entry opened outside the recorded writers",
    ),
  "core-layer-dom-allowlist": sources =>
    scanLines(
      sources,
      file => file.startsWith("foliplus/js/core/layer/"),
      /document\.createElement|createDocumentFragment|\.appendChild\(|\.insertBefore\(|replaceChildren\(/,
      "DOM construction in core/layer outside the runtime adaptation files",
    ),
};

/** Apply a rule's count-exact allowlist to its scanner. Returns problems. */
const ruleViolations = (
  rule: BoundaryRule,
  sources: Record<string, string>,
): string[] => {
  const scanner = SCANNERS[rule.id];
  if (scanner === undefined) return [`${rule.id}: no scanner registered`];
  const byFile = new Map<string, Hit[]>();
  for (const hit of scanner(sources)) {
    const found = byFile.get(hit.file) ?? [];
    found.push(hit);
    byFile.set(hit.file, found);
  }
  const problems: string[] = [];
  for (const allow of rule.allow) {
    const found = byFile.get(allow.file) ?? [];
    if (found.length !== allow.count) {
      problems.push(
        `${allow.file}: allowlist stale: expected ${allow.count}, found ${found.length}`,
      );
    }
    byFile.delete(allow.file);
  }
  for (const [file, hits] of byFile) {
    for (const hit of hits) problems.push(`${file}:${hit.line}: ${hit.message}`);
  }
  return problems;
};

/** Validate the manifest itself. Empty is green. */
const boundaryProblems = (
  entries: readonly BoundaryEntry[],
  rules: readonly BoundaryRule[],
): string[] => {
  const problems: string[] = [];
  if (entries.length !== 8) problems.push(`expected 8 rows, found ${entries.length}`);
  for (let id = 1; id <= 8; id += 1) {
    const seen = entries.filter(entry => entry.id === id).length;
    if (seen !== 1) problems.push(`#${id}: expected exactly one row, found ${seen}`);
  }
  const ruleIds = new Set(rules.map(rule => rule.id));
  if (ruleIds.size !== rules.length) problems.push("duplicate rule id");
  const referenced = new Set<string>();
  for (const entry of entries) {
    const fields: [string, string][] = [
      ["topic", entry.topic],
      ["writeEntry", entry.writeEntry],
      ["event", entry.event],
    ];
    for (const [label, value] of fields) {
      if (value.trim().length === 0) problems.push(`#${entry.id}: empty ${label}`);
    }
    const seam = entry.readSeam;
    if ("path" in seam) {
      if (!seam.path.startsWith("foliplus/js/")) {
        problems.push(`#${entry.id}: read seam path must live under foliplus/js`);
      }
    } else {
      if (seam.label.trim().length === 0) {
        problems.push(`#${entry.id}: empty read seam label`);
      }
      if (seam.reason.trim().length < 20) {
        problems.push(`#${entry.id}: read seam label reason too short`);
      }
    }
    if (!OWNERS.includes(entry.owner)) {
      problems.push(`#${entry.id}: unknown owner ${entry.owner}`);
    }
    if (entry.enforcement.kind === "rules") {
      const named = entry.enforcement.rules;
      if (named.length === 0) problems.push(`#${entry.id}: rules without a rule`);
      if (new Set(named).size !== named.length) {
        problems.push(`#${entry.id}: duplicate rule`);
      }
      for (const rule of named) {
        if (!ruleIds.has(rule)) problems.push(`#${entry.id}: unknown rule ${rule}`);
        referenced.add(rule);
      }
    } else {
      if (!(PLANNED_BATCHES as readonly string[]).includes(entry.enforcement.batch)) {
        problems.push(`#${entry.id}: unknown batch ${entry.enforcement.batch}`);
      }
      if (entry.enforcement.reason.trim().length < 20) {
        problems.push(`#${entry.id}: planned reason too short`);
      }
    }
  }
  const usedBatches = new Set(
    entries.flatMap(entry =>
      entry.enforcement.kind === "planned" ? [entry.enforcement.batch] : [],
    ),
  );
  for (const batch of PLANNED_BATCHES) {
    if (!usedBatches.has(batch)) problems.push(`${batch}: planned batch has no row`);
  }
  for (const rule of rules) {
    if (!referenced.has(rule.id)) problems.push(`${rule.id}: rule has no owning row`);
    if (rule.statement.trim().length === 0) {
      problems.push(`${rule.id}: empty statement`);
    }
    const files = rule.allow.map(allow => allow.file);
    if (new Set(files).size !== files.length) {
      problems.push(`${rule.id}: duplicate allow entry`);
    }
    for (const allow of rule.allow) {
      if (allow.count < 1) {
        problems.push(`${rule.id}: ${allow.file} count must be positive`);
      }
      if (allow.reason.trim().length < 20) {
        problems.push(`${rule.id}: ${allow.file} reason too short`);
      }
    }
  }
  return problems;
};

/** Read-seam paths the tree no longer has. `exists` is injected so the guard
 *  can prove the check with a fake path instead of trusting the real tree. */
const missingReadSeamPaths = (
  entries: readonly BoundaryEntry[],
  exists: (path: string) => boolean,
): string[] =>
  entries.flatMap(entry => {
    const seam = entry.readSeam;
    return "path" in seam && !exists(seam.path)
      ? [`#${entry.id}: missing read seam ${seam.path}`]
      : [];
  });

export {
  BOUNDARY_ENTRIES,
  BOUNDARY_RULES,
  boundaryProblems,
  missingReadSeamPaths,
  ruleViolations,
};
export type { BoundaryEntry, BoundaryRule, ReadSeam };
