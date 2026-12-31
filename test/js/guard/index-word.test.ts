// test/js/guard/index-word.test.ts — the array-subscript index word is `index`, never `idx`.
//
// Tree guard, not a script module: registered under GUARD_TREE_SUBJECTS.
//
// The naming-convention audit (s4w5-5) converges the whole-word array-subscript
// abbreviation `\bidx\b` to `index` across the production sources and bans new
// occurrences. This guard scans the same tree the audit converged — the JS
// modules (foliplus/js/**/*.ts), the Python controls (foliplus/**/*.py) and the
// scripts (script/**/*.{mjs,js,py}) — so a new `idx` anywhere in production is
// RED. Comments are masked first (JS via the shared stripper; Python `#`
// comments blanked locally with newlines kept), so a comment naming `idx` never
// counts as code. The scan is deliberately conservative: it flags any whole-word
// `idx` in masked text, including a property/string position, because the audit
// confirmed every current occurrence is a local subscript variable — a future
// one is a naming decision that belongs on the reviewed allowlist, not a silent
// reintroduction.
//
// The convergence is complete: no production `idx` remains anywhere (the last
// two, orderCommand.ts's moveAbove/moveBelow locals, were renamed by #2669).
// The allowlist is therefore empty — a new `idx` anywhere is RED, caught by the
// exact-match test and the injected-RED proof below.
import { maskComments, productionSources, walkFiles } from "./kit/sourceScan.js";
import { readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();

/** Blank every `#` line comment in Python source, keeping every newline so a
 *  reported line number still points at real code. */
const pyCodeOnly = (src: string): string =>
  src.replace(/#[^\n]*/g, comment => comment.replace(/[^\n]/g, " "));

const idxOf = (code: string): { line: number }[] => {
  const out: { line: number }[] = [];
  for (const match of code.matchAll(/\bidx\b/g)) {
    const nl = code.lastIndexOf("\n", match.index);
    out.push({ line: nl === -1 ? 1 : code.slice(0, nl).split("\n").length });
  }
  return out;
};

/** Every whole-word `idx` occurrence in one masked source, with its 1-based
 *  line number. The language picks the comment stripper. */
const idxHits = (src: string, lang: "ts" | "js" | "py"): { line: number }[] =>
  idxOf(lang === "py" ? pyCodeOnly(src) : maskComments(src));

/** The production sources this guard covers, keyed repo-relative with forward
 *  slashes: the JS modules, the Python controls and the scripts. One combined
 *  map so the allowlist comparison sees one coherent scan. */
const scanSources = (): Map<string, string> => {
  const out = new Map<string, string>();
  for (const [file, src] of productionSources(ROOT)) out.set(file, src);
  for (const absolute of walkFiles(join(ROOT, "foliplus"), {
    extensions: [".py"],
  })) {
    out.set(
      relative(ROOT, absolute).split(sep).join("/"),
      readFileSync(absolute, "utf8"),
    );
  }
  for (const absolute of walkFiles(join(ROOT, "script"), {
    extensions: [".mjs", ".js", ".py"],
  })) {
    out.set(
      relative(ROOT, absolute).split(sep).join("/"),
      readFileSync(absolute, "utf8"),
    );
  }
  return out;
};

/** The reviewed exceptions: one row per file with the exact idx count and a
 *  reason naming the locals and the handoff. A count that grows, a file that
 *  stops violating, or a file that disappears is RED, so the table can only
 *  shrink. */
const ALLOW: Readonly<Record<string, { count: number; reason: string }>> = {};

// ── tests ─────────────────────────────────────────────────────────────────────

describe("index word guard", () => {
  const sources = scanSources();

  it("scans the real production tree, not an empty walk", () => {
    const js = [...sources.keys()].filter(file => file.endsWith(".ts"));
    const py = [...sources.keys()].filter(file => file.endsWith(".py"));
    const script = [...sources.keys()].filter(file => file.startsWith("script/"));
    expect(js.length).toBeGreaterThan(400);
    expect(py.length).toBeGreaterThan(10);
    expect(script.length).toBeGreaterThan(10);
  });

  it("keeps every production idx on the reviewed allowlist", () => {
    const hits = new Map<string, number>();
    for (const [file, src] of sources) {
      const n = idxHits(src, file.endsWith(".py") ? "py" : "js").length;
      if (n > 0) hits.set(file, n);
    }
    const expected = Object.entries(ALLOW).map(([file, row]) => `${file}:${row.count}`);
    expect(
      [...hits].map(([file, count]) => `${file}:${count}`),
      "idx occurrences must match the reviewed allowlist exactly",
    ).toEqual(expected);
  });

  it("keeps the allowlist empty now that the convergence is complete", () => {
    // The s4w5-5 convergence + #2669 cleared every production `idx`, so the
    // allowlist is intentionally empty. The exact-match test above and the
    // injected-RED test below keep the scan honest: a new `idx` is caught.
    expect(Object.keys(ALLOW).length).toBe(0);
    for (const [file, row] of Object.entries(ALLOW)) {
      const src = sources.get(file);
      expect(src, `${file}: allowlist file must still be scanned`).toBeDefined();
      expect(
        idxHits(src!, file.endsWith(".py") ? "py" : "js").length,
        `${file}: allowlist entry must still hit (renamed or removed)`,
      ).toBe(row.count);
      expect(row.reason.trim().length).toBeGreaterThanOrEqual(20);
    }
  });

  it("RED: a whole-word idx anywhere is reported", () => {
    expect(idxHits("const idx = 0;", "ts")).toHaveLength(1);
    expect(idxHits("const value = list[idx];", "js")).toHaveLength(1);
    expect(idxHits("idx = registry.index(item)", "py")).toHaveLength(1);
    expect(idxHits("items[idx].label = 1;", "js")).toHaveLength(1);
    expect(idxHits("const idx = list.indexOf(target);", "ts")[0]?.line).toBe(1);
  });

  it("RED: an injected idx in the real scan breaks the allowlist match", () => {
    // Take a clean production module and inject a new local; the full-scan path
    // that compares against the allowlist must go red, proving the scan is not
    // reading only the allowlisted file.
    const cleanFile = [...sources.keys()].find(
      file => file.endsWith(".ts") && !(file in ALLOW),
    )!;
    const clean = sources.get(cleanFile)!;
    expect(idxHits(clean, "ts")).toHaveLength(0);
    const patched = new Map(sources);
    patched.set(cleanFile, `${clean}\nconst idx = list.indexOf(target);`);
    const hits = new Map<string, number>();
    for (const [file, src] of patched) {
      const n = idxHits(src, file.endsWith(".py") ? "py" : "js").length;
      if (n > 0) hits.set(file, n);
    }
    const expected = Object.entries(ALLOW).map(([file, row]) => `${file}:${row.count}`);
    expect(
      [...hits].map(([file, count]) => `${file}:${count}`),
      "injected idx must break the allowlist match",
    ).not.toEqual(expected);
  });

  it("GREEN: index, camelCase and comment mentions are not idx", () => {
    expect(idxHits("const index = 0;", "ts")).toHaveLength(0);
    expect(idxHits("const activeIdx = 0;", "ts")).toHaveLength(0);
    expect(idxHits("const itemIdx = 0;", "ts")).toHaveLength(0);
    expect(idxHits("// idx is a local\nconst x = 1;", "ts")).toHaveLength(0);
    expect(idxHits("/* idx */\nconst x = 1;", "js")).toHaveLength(0);
    expect(idxHits("# idx is a comment\nindex = 1", "py")).toHaveLength(0);
  });
});
