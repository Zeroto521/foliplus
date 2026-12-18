// test/js/guard/module-strong-map - module-level strong maps do not key on runtime objects.
//
// A module-scope `Map`/`Set` lives as long as the module (page or control
// instance) and keeps every key strongly referenced. When the key is a runtime
// object (a LayerUI, a style owner, an L.Map, a DOM node), closing the owning
// control never frees the entry: the map is the leak. `WeakMap`/`WeakSet` is
// the reviewed pattern for those keys (they are read by key only).
//
// The object-key vocabulary is not hand-guessed: it is the set of key types the
// tree itself already uses as weak keys, plus a small seed of host objects that
// cannot appear as weak keys in this tree. A strong map keyed by one of those
// types must be allowlisted with a reason (proved bounded) or changed to a weak
// container. Strong maps with value keys (string, number, literal unions) are
// untouched.
//
// Scope limit (recorded, not silently weakened): the scan reads module-level
// `new Map<T, ...>()` / `new Set<T>()` declarations only. A map typed through a
// variable annotation, returned from a factory, held as a class static field or
// nested in another object is out of scope; those need the same review by hand.
import { walkProductionTs } from "./shared/source-scan.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const REPO = process.cwd();

/** Host object types that are never declared as weak keys in this tree but are
 *  still runtime objects; a strong map keyed by one of them is the same leak. */
const SEED_OBJECT_KEYS: readonly string[] = [
  "L.Map",
  "HTMLElement",
  "HTMLCanvasElement",
  "Element",
  "Node",
];

type Hit = { readonly file: string; readonly key: string; readonly kind: string };

/** Module-scope Map/Set/WeakMap/WeakSet declarations with their first type
 *  argument. Pure over its input, so an injected source proves the RED. */
const scanTopLevel = (file: string, src: string): Hit[] => {
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true);
  const hits: Hit[] = [];
  for (const statement of sf.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      const init = declaration.initializer;
      if (!init || !ts.isNewExpression(init)) continue;
      const kind = init.expression.getText(sf);
      if (!["Map", "Set", "WeakMap", "WeakSet"].includes(kind)) continue;
      const key = init.typeArguments?.[0];
      if (!key) continue;
      hits.push({ file, key: key.getText(sf), kind });
    }
  }
  return hits;
};

type Allowance = { file: string; key: string; reason: string };

/** Reviewed strong containers whose object key is proved bounded by emptying.
 *  Exact file + key: a stale entry is a failure, and a second file with the
 *  same key is a new review. */
const ALLOWED: readonly Allowance[] = [
  {
    file: "foliplus/js/control/LayerControl/ui/style/styleBag.ts",
    key: "StyleApplyOwner",
    reason:
      "pending style boxes are iterated by ownersToSweep (a weak map cannot enumerate); compactOwner deletes the owner entry as soon as its last box is gone, so a torn-down UI leaves no scope behind",
  },
  {
    file: "foliplus/js/ui/panel/rowPanel.ts",
    key: "HTMLElement",
    reason:
      "open row panels keyed by their anchor row and iterated for teardown; closing a row deletes its entry (:341) and the teardown loop drops the rest (:287-289), so it is bounded by open panels",
  },
  {
    file: "foliplus/js/ui/slider/bubble.ts",
    key: "HTMLElement",
    reason:
      "page-level live (bubbles) and parked (pendingHide) slider bubbles, both iterated on scroll/hide; hideAnchor deletes both (:141,:148) and a re-show clears the parked entry (:120,:209), bounding them by visible bubbles plus the 150ms fade window",
  },
];

const keyOf = (entry: { file: string; key: string }): string =>
  `${entry.file}|${entry.key}`;

const strongMapProblems = (
  hits: readonly Hit[],
  allowed: readonly Allowance[] = ALLOWED,
): string[] => {
  const objectKeys = new Set<string>(SEED_OBJECT_KEYS);
  for (const hit of hits) {
    if (hit.kind === "WeakMap" || hit.kind === "WeakSet") objectKeys.add(hit.key);
  }
  const allowedKeys = new Set(allowed.map(keyOf));
  const problems: string[] = [];
  for (const hit of hits) {
    if (hit.kind !== "Map" && hit.kind !== "Set") continue;
    if (!objectKeys.has(hit.key)) continue;
    if (allowedKeys.has(keyOf(hit))) continue;
    problems.push(
      `${hit.file}: ${hit.kind}<${hit.key}, ...> holds runtime objects strongly - use WeakMap/WeakSet or an allowlist reason`,
    );
  }
  for (const entry of allowed) {
    if (!hits.some(hit => keyOf(hit) === keyOf(entry))) {
      problems.push(
        `${entry.file}: stale allowance for ${entry.key} - no such container any more`,
      );
    }
  }
  return problems;
};

describe("module-level strong maps keyed by runtime objects", () => {
  it("scans the real production tree with no unallowed object-keyed map", () => {
    const hits = walkProductionTs(join(REPO, "foliplus/js")).flatMap(file =>
      scanTopLevel(
        file.slice(REPO.length + 1).replaceAll("\\", "/"),
        readFileSync(file, "utf8"),
      ),
    );
    // Anti-vacuous: the walk really saw the containers (and the weak ones that
    // build the object-key vocabulary).
    expect(hits.length).toBeGreaterThan(20);
    expect(hits.some(hit => hit.kind === "WeakMap" || hit.kind === "WeakSet")).toBe(
      true,
    );
    expect(strongMapProblems(hits)).toEqual([]);
  });

  it("turns RED on a strong map keyed by a runtime object", () => {
    const injected = [
      ...scanTopLevel(
        "probe.ts",
        `const weak = new WeakMap<ProbeOwner, string>();
         const strong = new Map<ProbeOwner, string>();`,
      ),
    ];
    expect(strongMapProblems(injected, [])).toHaveLength(1);
    expect(strongMapProblems(injected, [])[0]).toContain("probe.ts");
    // A value-keyed map is not this guard's subject.
    const values = scanTopLevel(
      "probe.ts",
      `const byId = new Map<string, number>();
       const weak = new WeakMap<ProbeOwner, string>();`,
    );
    expect(strongMapProblems(values, [])).toEqual([]);
  });

  it("turns RED on a stale allowance", () => {
    expect(
      strongMapProblems(
        scanTopLevel("probe.ts", `const weak = new WeakMap<ProbeOwner, string>();`),
        [{ file: "gone.ts", key: "ProbeOwner", reason: "injected stale row" }],
      ),
    ).toEqual([expect.stringContaining("stale allowance")]);
  });
});
