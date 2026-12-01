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
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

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

const WRITE_RE = /\b([A-Za-z_$][\w$]*(?:select|Select)[\w$]*)\s*\.\s*value\s*=/g;
const CAST_RE =
  /\(\s*([A-Za-z_$][\w$]*)\s+as\s+HTMLSelectElement\s*\)\s*\.\s*value\s*=/g;
const DISPATCH_RE =
  /\b([A-Za-z_$][\w$]*(?:select|Select)[\w$]*)\s*\.\s*dispatchEvent\(\s*new Event\(\s*["']change["']/g;

const violations = (): string[] => {
  const hits: string[] = [];
  for (const root of ROOTS) {
    for (const file of sources(root)) {
      const rel = REL(file);
      const text = readFileSync(file, "utf8");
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
});
