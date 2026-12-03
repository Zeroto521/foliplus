// test/js/guard/select-write-single-source — one home for programmatic select writes.
//
// A programmatic select write fires no change event, so ui/selectSync owns the
// value write, the optional placeholder class and the one bridged-dropdown
// refresh. This guard fails when a control hand-rolls that sequence again.
//
// The match is deliberately precise: only receivers whose identifier contains
// "select" (or an HTMLSelectElement cast) count. input.value (search prompts,
// colour/size inputs), option.value (fresh <option> nodes) and the helper's own
// generic `el.value` are not select writes and must stay untouched.
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT0 = resolve(".");
const ROOTS = [resolve("foliplus/js/ui"), resolve("foliplus/js/control")];

/** Exact site + reason exceptions. None today; a new one must name both. */
const ALLOWED: Record<string, string> = {};

const sources = (dir: string): string[] => {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sources(full));
    else if (entry.name.endsWith(".ts")) out.push(full);
  }
  return out;
};

const REL = (file: string): string =>
  file.replace(/\\/g, "/").replace(/^.*foliplus\/js\//, "");

// The receiver may be exactly "select" or start with it ("selectInput"), so
// the prefix before "select" is optional. The assignment lookahead keeps
// equality checks (value === x) from being read as writes.
const RECEIVER = String.raw`(?:[A-Za-z_$][\w$]*)?[Ss]elect[\w$]*`;
const WRITE_RE = new RegExp(String.raw`\b(${RECEIVER})\s*\.\s*value\s*=(?!=)`, "g");
const CAST_RE =
  /\(\s*([A-Za-z_$][\w$]*)\s+as\s+HTMLSelectElement\s*\)\s*\.\s*value\s*=(?!=)/g;
const DISPATCH_RE = new RegExp(
  String.raw`\b(${RECEIVER})\s*\.\s*dispatchEvent\(\s*new Event\(\s*["']change["']`,
  "g",
);

const violationsIn = (text: string, rel: string): string[] => {
  const hits: string[] = [];
  for (const [label, re] of [
    ["direct value write", WRITE_RE],
    ["cast value write", CAST_RE],
    ["hand-rolled change dispatch", DISPATCH_RE],
  ] as const) {
    for (const match of text.matchAll(re)) {
      const line = text.slice(0, match.index ?? 0).split("\n").length;
      const site = `${rel}:${line}: ${match[0].trim()}`;
      if (ALLOWED[site] === undefined) hits.push(`${label} — ${site}`);
    }
  }
  return hits;
};

const violations = (): string[] => {
  const hits: string[] = [];
  for (const root of ROOTS) {
    for (const file of sources(root)) {
      hits.push(...violationsIn(readFileSync(file, "utf8"), REL(file)));
    }
  }
  return hits;
};

describe("programmatic select writes have one home", () => {
  it("names only real exception sites", () => {
    const files = new Set(ROOTS.flatMap(sources).map(REL));
    const stale = Object.keys(ALLOWED)
      .map(site => site.split(":")[0])
      .filter(file => !files.has(file));
    expect(stale, stale.join("; ")).toEqual([]);
  });

  it("has no direct select value write or hand-rolled change dispatch", () => {
    expect(violations(), violations().join("\n")).toEqual([]);
  });

  it("matches bare and prefix select receivers but not comparisons", () => {
    const src = [
      'select.value = "a";',
      'selectInput.value = "b";',
      'xSelect.value = "c";',
      'fieldSelect.value === "a";',
      "x.value === y;",
      'input.value = "prompt";',
      'option.value = "new";',
      'select.dispatchEvent(new Event("change"));',
      'selectInput.dispatchEvent(new Event("change"));',
    ].join("\n");
    const hits = violationsIn(src, "probe.ts");
    const joined = hits.join("\n");
    expect(joined).toContain("select.value =");
    expect(joined).toContain("selectInput.value =");
    expect(joined).toContain("xSelect.value =");
    expect(joined).toContain('select.dispatchEvent(new Event("change"');
    expect(joined).toContain('selectInput.dispatchEvent(new Event("change"');
    expect(hits.some(hit => hit.includes("==="))).toBe(false);
    expect(hits.some(hit => hit.includes("input.value"))).toBe(false);
    expect(hits.some(hit => hit.includes("option.value"))).toBe(false);

    const castHits = violationsIn(
      [
        "(x as HTMLSelectElement).value = y;",
        "(x as HTMLSelectElement).value === y;",
      ].join("\n"),
      "probe.ts",
    );
    expect(castHits.join("\n")).toContain("(x as HTMLSelectElement).value =");
    expect(castHits.some(hit => hit.includes("==="))).toBe(false);
  });
  it("the shared write helper has no test-only emit branch", () => {
    const src = readFileSync(join(ROOT0, "foliplus/js/ui/selectSync.ts"), "utf8");
    expect(
      src,
      "emit had no production consumer; user-like events belong to the owning control",
    ).not.toMatch(/\bemit\s*\??\s*:/);
    expect(src).not.toMatch(/dispatchEvent\(/);
  });
});
