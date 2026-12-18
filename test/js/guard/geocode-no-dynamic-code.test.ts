// test/js/guard/geocode-no-dynamic-code — the geocode extension surface never executes strings as code.
//
// The extension contract says declarations are data:
// no eval, no new Function, no string timers, no dynamic import of declared
// content. A structural check of a string is not a security boundary, so this
// guard scans core/geocode for the spellings and keeps no exception at all. A
// new site and a stale allowlist entry both fail.
import { walkFiles } from "./shared/source-scan.js";
import { readFileSync } from "fs";
import { resolve } from "path";
import { describe, expect, it } from "vitest";

const GEOCODE_DIR = "foliplus/js/core/geocode";

/** One reviewed exception shape. The table is empty: declarations are data. */
type LegacyEntry = { file: string; match: string; reason: string };

/** No dynamic-code site is legal in this surface. */
const LEGACY_DYNAMIC_CODE: readonly LegacyEntry[] = [];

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
const allowlistProblems = (
  sites: Site[],
  allowlist: readonly LegacyEntry[] = LEGACY_DYNAMIC_CODE,
): string[] => {
  const problems: string[] = [];
  for (const site of sites) {
    const reviewed = allowlist.some(
      entry => entry.file === site.file && site.text.includes(entry.match),
    );
    if (!reviewed) {
      problems.push(`${site.file}:${site.line}: dynamic code ${site.text}`);
    }
  }
  for (const entry of allowlist) {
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

  it("finds no dynamic code in the real tree", () => {
    expect(allowlistProblems(dynamicCodeSites(real))).toEqual([]);
  });

  it("keeps zero reviewed exceptions", () => {
    expect(LEGACY_DYNAMIC_CODE).toEqual([]);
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

  it("turns RED when a reviewed exception disappears (stale allowlist)", () => {
    const entry = { file: "util.ts", match: "never-there", reason: "teeth" };
    expect(allowlistProblems(dynamicCodeSites(real), [entry])).toContainEqual(
      expect.stringContaining("stale allowlist"),
    );
  });
});
