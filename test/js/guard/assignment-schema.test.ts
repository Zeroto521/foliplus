// test/js/guard/assignment-schema — placement provenance stays a closed, repairable persisted schema.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { PLACEMENT_SOURCE, assignmentOf, sanitizeOrderDoc } from "#core/layer/index.js";

const ROOT = process.cwd();
const DOC = resolve(ROOT, "foliplus/js/core/layer/model/doc.ts");
const VALUES = ["author", "declared", "intent"] as const;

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
  it("keeps the three-value vocabulary, intent legacy read and repair path", () => {
    expect(violations(readFileSync(DOC, "utf8"))).toEqual([]);
    expect(Object.values(PLACEMENT_SOURCE).sort()).toEqual([...VALUES].sort());
  });

  it("reads a missing assignment as intent", () => {
    const out = sanitizeOrderDoc(nodeAt())!;
    expect(out.nodes["layer:a"].assignment).toBeUndefined();
    expect(assignmentOf(out.nodes["layer:a"])).toBe(PLACEMENT_SOURCE.INTENT);
  });

  it("repairs an invalid assignment without dropping the saved layout", () => {
    const out = sanitizeOrderDoc(nodeAt("userCustom"))!;
    expect(out).not.toBeNull();
    expect(out.nodes["layer:a"].assignment).toBeUndefined();
    expect(assignmentOf(out.nodes["layer:a"])).toBe(PLACEMENT_SOURCE.INTENT);
    expect(out.nodes["layer:a"].rank).toBe("a0");
  });

  it("preserves each of the three legal values", () => {
    for (const value of VALUES) {
      const out = sanitizeOrderDoc(nodeAt(value))!;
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
