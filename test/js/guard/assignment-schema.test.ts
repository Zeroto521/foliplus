// test/js/guard/assignment-schema — placement provenance stays a closed, repairable persisted schema.
//
// Division of labour (word face vs value face): PR #1661 adds the placement word-face
// guard (bans bare `user*` / `restored*` / `declaration` in placement context);
// this file checks the VALUE face — every `assignment:` literal in foliplus/js must
// use PLACEMENT_SOURCE.* and only eight pinned write sites may emit one.
// order-write-funnel owns the doc-write funnel, not this value vocabulary.
// These guards are complementary and are not merged.
//
// The shared walker intentionally skips the `runtime/` and `type/` trees
// (test/js/guard/shared/source-scan.ts): they carry physical/derived runtime
// state and declaration shapes, not placement writes. Keeping them out of this
// value scan avoids pinning generated barrels without leaving a write face
// unguarded.
import { walkProductionTs } from "./shared/source-scan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  PLACEMENT_SOURCE,
  assignmentOf,
  parsePersistedFilter,
  sanitizeOrderDoc,
} from "#core/layer/index.js";

const ROOT = process.cwd();
const DOC = resolve(ROOT, "foliplus/js/core/layer/model/doc.ts");
const VALUES = ["declared", "intent"] as const;

const nodeAt = (assignment?: string) => ({
  nodes: {
    "layer:a": {
      kind: "layer",
      parent: null,
      rank: "a0",
      ...(assignment === undefined ? {} : { assignment }),
    },
  },
});

const violations = (src: string): string[] => {
  const out: string[] = [];
  const block =
    src.match(/const PLACEMENT_SOURCE = \{([\s\S]*?)\} as const/)?.[1] ?? "";
  const found = [...block.matchAll(/"([a-z]+)"/g)].map(m => m[1]).sort();
  if (JSON.stringify(found) !== JSON.stringify([...VALUES].sort())) {
    out.push("PLACEMENT_SOURCE vocabulary drift");
  }
  if (!/node\.assignment\s*\?\?\s*PLACEMENT_SOURCE\.INTENT/.test(src)) {
    out.push("assignmentOf no longer defaults to intent");
  }
  if (!/delete repaired\.assignment/.test(src)) {
    out.push("invalid assignment is no longer sanitized");
  }
  return out;
};

describe("assignment schema", () => {
  it("keeps the two-value vocabulary, intent legacy read and intent repair", () => {
    // invariant-red: test:keeps the two-value vocabulary, intent legacy read and intent repair
    expect(violations(readFileSync(DOC, "utf8"))).toEqual([]);
    expect(Object.values(PLACEMENT_SOURCE).sort()).toEqual([...VALUES].sort());
  });

  it("reads a missing assignment as intent", () => {
    const out = sanitizeOrderDoc(nodeAt(), parsePersistedFilter)!;
    expect(out.nodes["layer:a"].assignment).toBeUndefined();
    expect(assignmentOf(out.nodes["layer:a"])).toBe(PLACEMENT_SOURCE.INTENT);
  });

  it("repairs an invalid assignment without dropping the saved layout", () => {
    const out = sanitizeOrderDoc(nodeAt("userCustom"), parsePersistedFilter)!;
    expect(out).not.toBeNull();
    expect(out.nodes["layer:a"].assignment).toBeUndefined();
    expect(assignmentOf(out.nodes["layer:a"])).toBe(PLACEMENT_SOURCE.INTENT);
    expect(out.nodes["layer:a"].rank).toBe("a0");
  });

  it("preserves each legal value", () => {
    for (const value of VALUES) {
      const out = sanitizeOrderDoc(nodeAt(value), parsePersistedFilter)!;
      expect(out.nodes["layer:a"].assignment).toBe(value);
    }
  });

  it("a fourth vocabulary value is RED (negative control)", () => {
    const src = readFileSync(DOC, "utf8");
    const probe = src.replace(
      '  INTENT: "intent",',
      '  INTENT: "intent",\n  BAD: "bad",',
    );
    expect(probe).not.toBe(src);
    expect(violations(probe)).toContain("PLACEMENT_SOURCE vocabulary drift");
  });
});

const JS = resolve(ROOT, "foliplus/js");
const ASSIGN = /assignment:\s*([^,\n};]+)/g;
const ASSIGN_SITES: Record<string, readonly number[]> = {
  "foliplus/js/core/layer/command/present.ts": [109, 185, 194, 204, 226],
  "foliplus/js/core/layer/model/default.ts": [80, 86, 92],
};

/** Strip comments but keep line numbers, so a hit names the real source line. */
const noComments = (src: string): string =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\r\n]*/g, "");

const assignmentFindings = (overrides: Record<string, string> = {}): string[] => {
  const out: string[] = [];
  const files = Object.keys(overrides).length
    ? Object.keys(overrides)
    : walkProductionTs(JS).map(p => relative(ROOT, p).replace(/\\/g, "/"));
  const hits = new Set<string>();
  for (const file of files) {
    const src = overrides[file] ?? readFileSync(resolve(ROOT, file), "utf8");
    noComments(src)
      .split(/\r?\n/)
      .forEach((line, i) => {
        for (const m of line.matchAll(ASSIGN)) {
          const n = i + 1;
          const key = `${file}:${n}`;
          hits.add(key);
          if (!(ASSIGN_SITES[file] ?? []).includes(n)) {
            out.push(`${key}: assignment literal outside the eight pinned write sites`);
            continue;
          }
          if (!/^PLACEMENT_SOURCE\.(DECLARED|INTENT)$/.test(m[1].trim())) {
            out.push(`${key}: assignment must use PLACEMENT_SOURCE.*`);
          }
        }
      });
  }
  for (const [file, nums] of Object.entries(ASSIGN_SITES)) {
    const src = overrides[file] ?? readFileSync(resolve(ROOT, file), "utf8");
    const present = new Set(
      noComments(src)
        .split(/\r?\n/)
        .flatMap((line, i) => (/assignment:/.test(line) ? [i + 1] : [])),
    );
    for (const n of nums) {
      if (!hits.has(`${file}:${n}`) || !present.has(n)) {
        out.push(`${file}:${n}: stale pin — no assignment literal`);
      }
    }
  }
  return out;
};

describe("assignment literal write sites (value face)", () => {
  it("pins exactly eight assignment literals, all from PLACEMENT_SOURCE", () => {
    expect(Object.values(ASSIGN_SITES).flat()).toHaveLength(8);
    expect(assignmentFindings()).toEqual([]);
  });

  it("a bare user value injected into the controller is RED", () => {
    const file = "foliplus/js/control/LayerControl/controller.ts";
    const src = readFileSync(resolve(ROOT, file), "utf8");
    const rogue = `${src}\nconst rogue = { assignment: "user" };\n`;
    expect(rogue).not.toBe(src);
    expect(
      assignmentFindings({ [file]: rogue }).some(f =>
        f.includes("outside the eight pinned write sites"),
      ),
    ).toBe(true);
  });

  it("a bare restored value at a pinned present.ts site is RED", () => {
    const file = "foliplus/js/core/layer/command/present.ts";
    const src = readFileSync(resolve(ROOT, file), "utf8");
    const changed = src.replace(
      "assignment: PLACEMENT_SOURCE.DECLARED,",
      'assignment: "restored",',
    );
    expect(changed).not.toBe(src);
    expect(
      assignmentFindings({ [file]: changed }).some(f =>
        f.includes("must use PLACEMENT_SOURCE"),
      ),
    ).toBe(true);
  });
});
