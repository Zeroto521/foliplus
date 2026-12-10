// test/js/guard/geocode-no-dynamic-code — the geocode extension surface never executes strings as code.
//
// The contract (extensions-contract §8) says extension declarations are data:
// no eval, no new Function, no string timers, no dynamic import of declared
// content. A structural arrow-function check is not a security boundary, so
// this guard scans core/geocode for the spellings and keeps exactly one
// reviewed legacy exception. A new site and a vanished exception both fail.
import { walkFiles } from "./shared/source-scan.js";
import { readFileSync } from "fs";
import { resolve } from "path";
import { describe, expect, it } from "vitest";

const GEOCODE_DIR = "foliplus/js/core/geocode";

/** The one legacy dynamic-code site, exact and reviewed. */
const LEGACY_DYNAMIC_CODE = [
  {
    file: "util.ts",
    match: "fn = (0, eval)(source);",
    reason:
      "normalizer source strings are the documented legacy contract; a closed schema replaces them in the next version (task-66 S5)",
  },
] as const;

/** Spellings that execute a string as code in the extension surface. */
const DYNAMIC_CODE_RX: readonly RegExp[] = [
  /\beval\b/,
  /\bnew\s+Function\s*\(/,
  /\bset(?:Timeout|Interval)\s*\(\s*["'`]/,
];

type Site = { file: string; line: number; text: string };

/** Dynamic-code lines in one source map (relative file -> text). */
const dynamicCodeSites = (sources: Record<string, string>): Site[] => {
  const sites: Site[] = [];
  for (const [file, src] of Object.entries(sources)) {
    src.split("\n").forEach((text, index) => {
      const trimmed = text.trim();
      if (/^(\/\/|\*|\/\*)/.test(trimmed)) return; // a comment is not code
      if (DYNAMIC_CODE_RX.some(rx => rx.test(text))) {
        sites.push({ file, line: index + 1, text: trimmed });
      }
    });
  }
  return sites;
};

/** Unreviewed dynamic-code sites and allowlist entries that no longer match. */
const allowlistProblems = (sites: Site[]): string[] => {
  const problems: string[] = [];
  for (const site of sites) {
    const reviewed = LEGACY_DYNAMIC_CODE.some(
      entry => entry.file === site.file && site.text.includes(entry.match),
    );
    if (!reviewed)
      {problems.push(`${site.file}:${site.line}: dynamic code ${site.text}`);}
  }
  for (const entry of LEGACY_DYNAMIC_CODE) {
    const hits = sites.filter(
      site => site.file === entry.file && site.text.includes(entry.match),
    );
    if (hits.length !== 1) {
      problems.push(
        `stale allowlist ${entry.file}: expected 1, found ${hits.length} (${entry.reason})`,
      );
    }
  }
  return problems;
};

/** Production geocode sources keyed by path relative to the geocode dir. */
const geocodeSources = (): Record<string, string> =>
  Object.fromEntries(
    [...walkFiles(resolve(".", GEOCODE_DIR), { extensions: [".ts"] })].map(file => {
      const rel = file.slice(resolve(".", GEOCODE_DIR).length + 1).replace(/\\/g, "/");
      return [rel, readFileSync(file, "utf8")];
    }),
  );

describe("geocode extension surface executes no strings", () => {
  const real = geocodeSources();

  it("scans the real geocode tree", () => {
    expect(Object.keys(real).length).toBeGreaterThan(5);
    expect(real["geocoder.ts"]).toBeDefined();
  });

  it("finds only the reviewed legacy site", () => {
    expect(allowlistProblems(dynamicCodeSites(real))).toEqual([]);
  });

  it("turns RED on a new eval", () => {
    const injected = { ...real, "injected.ts": "const fn = (0, eval)(source);" };
    expect(allowlistProblems(dynamicCodeSites(injected))).not.toEqual([]);
  });

  it("turns RED on new Function", () => {
    const injected = { ...real, "injected.ts": "const fn = new Function(source);" };
    expect(allowlistProblems(dynamicCodeSites(injected))).toContainEqual(
      expect.stringContaining("dynamic code"),
    );
  });

  it("turns RED on a string timer", () => {
    const injected = { ...real, "injected.ts": 'setTimeout("run()", 0);' };
    expect(allowlistProblems(dynamicCodeSites(injected))).not.toEqual([]);
  });

  it("turns RED when the legacy site disappears (stale allowlist)", () => {
    const without = { ...real };
    delete without["util.ts"];
    expect(allowlistProblems(dynamicCodeSites(without))).toContainEqual(
      expect.stringContaining("stale allowlist"),
    );
  });
});
