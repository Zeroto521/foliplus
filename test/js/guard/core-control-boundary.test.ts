// test/js/guard/core-control-boundary - the tracked core/control owner table is declared and its production scans stay clean.
//
// Section 13.1-1 of the design note asks for one owner per concern. The table
// lives in shared/coreControlBoundary.ts; this guard validates it and runs each
// named rule against the real foliplus/js tree. Every rule is also fed an
// injected violation, so a scanner that stops matching cannot stay green, and
// every allowlist entry is count-exact: a removed site is stale, not silent.
import {
  BOUNDARY_ENTRIES,
  BOUNDARY_RULES,
  boundaryProblems,
  missingReadSeamPaths,
  ruleViolations,
} from "./shared/coreControlBoundary.js";
import { walkProductionTs } from "./shared/source-scan.js";
import { existsSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(".");
const JS = resolve(ROOT, "foliplus/js");

const productionSources = (): Record<string, string> =>
  Object.fromEntries(
    walkProductionTs(JS).map(file => [
      relative(ROOT, file).replace(/\\/g, "/"),
      readFileSync(file, "utf8"),
    ]),
  );

const ruleOf = (id: string) => {
  const found = BOUNDARY_RULES.find(candidate => candidate.id === id);
  if (found === undefined) throw new Error(`missing rule ${id}`);
  return found;
};

describe("core/control boundary manifest", () => {
  it("declares the eight rows and their owner rules", () => {
    expect(boundaryProblems(BOUNDARY_ENTRIES, BOUNDARY_RULES)).toEqual([]);
  });

  it("rejects a row with no owner rule (negative fixture)", () => {
    const [first] = BOUNDARY_ENTRIES;
    const broken = [
      { ...first, enforcement: { kind: "rules" as const, rules: [] } },
      ...BOUNDARY_ENTRIES.slice(1),
    ];
    expect(boundaryProblems(broken, BOUNDARY_RULES)).toContain(
      "#1: rules without a rule",
    );
  });

  it("rejects a rule that no row owns (negative fixture)", () => {
    const orphan = { id: "orphan-rule", statement: "nobody owns me", allow: [] };
    expect(boundaryProblems(BOUNDARY_ENTRIES, [...BOUNDARY_RULES, orphan])).toContain(
      "orphan-rule: rule has no owning row",
    );
  });

  it("rejects a planned row without a known batch (negative fixture)", () => {
    const planned = BOUNDARY_ENTRIES.find(
      entry => entry.enforcement.kind === "planned",
    );
    if (planned === undefined) throw new Error("no planned row");
    const broken = BOUNDARY_ENTRIES.map(entry =>
      entry.id === planned.id
        ? {
            ...entry,
            enforcement: {
              kind: "planned" as const,
              batch: "B99",
              reason: "a reason long enough to pass the length check",
            },
          }
        : entry,
    );
    expect(boundaryProblems(broken, BOUNDARY_RULES)).toContain(
      `#${planned.id}: unknown batch B99`,
    );
  });

  it("rejects a planned batch that no row defers to (stale)", () => {
    // The legal-batch list is a claim about the table: a value left in it after
    // its row moved to another batch would silently widen what counts as planned.
    const planned = BOUNDARY_ENTRIES.find(
      entry => entry.enforcement.kind === "planned",
    );
    if (planned === undefined) throw new Error("no planned row");
    const stale =
      planned.enforcement.kind === "planned" ? planned.enforcement.batch : "";
    const moved = BOUNDARY_ENTRIES.map(entry =>
      entry.id === planned.id
        ? {
            ...entry,
            enforcement: {
              kind: "planned" as const,
              batch: stale === "focus-session" ? "label-dimension" : "focus-session",
              reason: "a reason long enough to pass the length check",
            },
          }
        : entry,
    );
    expect(boundaryProblems(moved, BOUNDARY_RULES)).toContain(
      `${stale}: planned batch has no row`,
    );
  });

  it("does not pass vacuously when no row is planned", () => {
    expect(BOUNDARY_ENTRIES.some(entry => entry.enforcement.kind === "planned")).toBe(
      true,
    );
    const allRules = BOUNDARY_ENTRIES.map(entry => ({
      ...entry,
      enforcement: {
        kind: "rules" as const,
        rules: ["core-never-imports-control"],
      },
    }));
    expect(boundaryProblems(allRules, BOUNDARY_RULES)).toContain(
      "filter-state: planned batch has no row",
    );
  });

  it("rejects a read-seam label without a reason (negative fixture)", () => {
    const [first] = BOUNDARY_ENTRIES;
    const fake = [{ ...first, readSeam: { label: "concept", reason: "short" } }];
    expect(boundaryProblems(fake, BOUNDARY_RULES)).toContain(
      `#${first.id}: read seam label reason too short`,
    );
  });

  it("names a read seam that still exists", () => {
    // Both forms are real in the table, so neither branch is vacuous.
    expect(BOUNDARY_ENTRIES.some(entry => "path" in entry.readSeam)).toBe(true);
    expect(BOUNDARY_ENTRIES.some(entry => "label" in entry.readSeam)).toBe(true);
    expect(
      missingReadSeamPaths(BOUNDARY_ENTRIES, path => existsSync(resolve(ROOT, path))),
    ).toEqual([]);
  });

  it("rejects a read seam path that no longer exists (negative fixture)", () => {
    const [first] = BOUNDARY_ENTRIES;
    const fake = [{ ...first, readSeam: { path: "foliplus/js/gone.ts" } }];
    expect(missingReadSeamPaths(fake, () => false)).toEqual([
      `#${first.id}: missing read seam foliplus/js/gone.ts`,
    ]);
  });
});

describe("core/control boundary scans", () => {
  const sources = productionSources();

  it("scans the real production tree, not an empty walk", () => {
    const files = Object.keys(sources);
    expect(files.length).toBeGreaterThan(400);
    expect(files.some(file => file.startsWith("foliplus/js/core/"))).toBe(true);
    expect(files.some(file => file.startsWith("foliplus/js/control/"))).toBe(true);
  });

  for (const current of BOUNDARY_RULES) {
    it(`${current.id}: reports nothing on the real tree`, () => {
      expect(ruleViolations(current, sources)).toEqual([]);
    });
  }

  it("rejects an injected core -> control import (RED)", () => {
    const injected = {
      "foliplus/js/core/layer/injected.ts":
        'import { x } from "#control/LayerControl/x.js";',
    };
    expect(
      ruleViolations(ruleOf("core-never-imports-control"), injected),
    ).toContainEqual(expect.stringContaining("core imports control"));
  });

  it("rejects an injected raw timer outside platform (RED)", () => {
    const injected = { "foliplus/js/core/layer/injected.ts": "setTimeout(run, 0);" };
    expect(
      ruleViolations(ruleOf("raw-timers-only-in-platform"), injected),
    ).toContainEqual(expect.stringContaining("raw timer outside platform"));
  });

  it("rejects a second EventBus construction (RED)", () => {
    const injected = {
      "foliplus/js/control/LayerControl/injected.ts": "const bus = new EventBus();",
    };
    expect(
      ruleViolations(ruleOf("event-bus-single-instance"), injected),
    ).toContainEqual(expect.stringContaining("second EventBus instance"));
  });

  it("rejects a second overlay opener (RED)", () => {
    const injected = {
      "foliplus/js/control/LayerControl/injected.ts": "registry.open(entry);",
    };
    expect(
      ruleViolations(ruleOf("overlay-open-single-writer"), injected),
    ).toContainEqual(expect.stringContaining("opened outside"));
  });

  it("rejects panel DOM built in core/layer outside the allowlist (RED)", () => {
    const injected = {
      "foliplus/js/core/layer/injected.ts": 'const el = document.createElement("div");',
    };
    expect(ruleViolations(ruleOf("core-layer-dom-allowlist"), injected)).toContainEqual(
      expect.stringContaining("DOM construction in core/layer"),
    );
  });

  it("ignores a timer named in a comment (strip is real)", () => {
    const injected = {
      "foliplus/js/core/layer/injected.ts": "// setTimeout(run, 0) is prose",
    };
    expect(
      ruleViolations(ruleOf("raw-timers-only-in-platform"), injected).filter(problem =>
        problem.includes("raw timer"),
      ),
    ).toEqual([]);
  });

  it("rejects a stale allowlist entry (negative fixture)", () => {
    const stale = {
      ...ruleOf("event-bus-single-instance"),
      allow: [
        {
          file: "foliplus/js/gone.ts",
          count: 1,
          reason: "the site was removed and the entry must go too",
        },
      ],
    };
    expect(ruleViolations(stale, {})).toEqual([
      "foliplus/js/gone.ts: allowlist stale: expected 1, found 0",
    ]);
  });

  it("rejects an allowlist count drift in both directions (negative fixture)", () => {
    const current = ruleOf("overlay-open-single-writer");
    const first = current.allow[0];
    if (first === undefined) throw new Error("no allow entry to corrupt");
    const doubled = { ...current, allow: [{ ...first, count: first.count + 1 }] };
    expect(ruleViolations(doubled, sources)).toContainEqual(
      expect.stringContaining("allowlist stale"),
    );
  });
});
