// test/js/guard/crs-conversion-boundary — only registered modules call WGS84 conversion helpers.
import { walkFiles } from "./shared/source-scan.js";
import { codeOnly } from "./shared/vocabulary-scan.js";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Live state and public surfaces use map CRS. WGS84 is allowed only at the
// geocode provider boundary, browser Geolocation input, and persisted/cached
// canonical forms; those modules are listed below with their reason. A new
// call site must be registered here rather than added silently.
const ROOT = resolve(".");
const SOURCE = resolve(ROOT, "foliplus/js");
// Any read of gcoord.transform is the boundary, called or not: the alias
// (`const t = gcoord.transform`), a parenthesized receiver
// (`(gcoord).transform`) and a destructured binding
// (`const { transform } = gcoord`) all skip a call-only scan. Optional
// chaining, bracket access and a line break before the dot are the same read.
const CALL =
  /\b(toWgs84|fromWgs84)\s*\(|\bgcoord\s*(?:(?:\?\.|\.)\s*transform\b|(?:\?\.\s*)?\[\s*["']transform["']\s*\])|\(\s*gcoord\s*\)\s*(?:(?:\?\.|\.)\s*transform\b|\[\s*["']transform["']\s*\])|\{[^}]*\btransform\b[^}]*\}\s*=\s*gcoord\b/g;
const ALLOWED = new Set([
  "foliplus/js/core/geocode/mapProvider.ts", // geocode provider boundary
  "foliplus/js/control/SearchControl/logic/search.ts", // provider + persisted history
  "foliplus/js/control/SearchControl/logic/history.ts", // persisted history read
  "foliplus/js/control/LocateControl/logic.ts", // browser Geolocation input
  // The owner: the one place gcoord.transform is called. It defines
  // toWgs84/fromWgs84 but calls neither, so this entry covers the raw call.
  "foliplus/js/core/geo/coord.ts",
]);

const findings = (files: string[], root = ROOT): string[] => {
  const out: string[] = [];
  for (const file of files) {
    const rel = relative(root, file).replace(/\\/g, "/");
    if (ALLOWED.has(rel)) continue;
    // Scan the whole source, not one line at a time: a member access split
    // across lines (`gcoord\n  .transform`) is still one read.
    const code = codeOnly(readFileSync(file, "utf8"));
    for (const m of code.matchAll(CALL)) {
      const line = code.slice(0, m.index).split("\n").length;
      out.push(`${rel}:${line} ${m[0]}`);
    }
  }
  return out;
};

describe("CRS conversion boundary", () => {
  it("has no WGS84 conversion call outside the registered modules", () => {
    expect(findings([...walkFiles(SOURCE, { extensions: [".ts"] })])).toEqual([]);
  });

  it("teeth: an unregistered conversion call is reported", () => {
    // The probe lives in a throwaway fixture tree, never in the checkout: a
    // live-tree file is visible to every parallel guard that walks
    // `foliplus/js`, which races this write/read/delete window (extra file ->
    // assertion drift, or ENOENT between readdir and statSync).
    const dir = mkdtempSync(join(tmpdir(), "crs-probe-"));
    const probe = join(dir, "foliplus", "js", "core", "geocode", "__crs_probe.ts");
    mkdirSync(dirname(probe), { recursive: true });
    writeFileSync(
      probe,
      'import { toWgs84 } from "#core/geo/index.js";\ntoWgs84({} as L.Map, 1, 2);\n',
    );
    // The raw library call is the other way around the boundary: a module
    // that reads gcoord.transform directly skips toWgs84/fromWgs84 entirely.
    // Every spelling a future author could reach for must be reported, not
    // just the dotted call: optional chaining, bracket access, a line break
    // before the dot, and aliasing the function without calling it.
    const transformSpellings: [string, string][] = [
      ["__crs_transform_probe.ts", "gcoord.transform([1, 2], 0, 1);\n"],
      ["__crs_optional_probe.ts", "gcoord?.transform([1, 2], 0, 1);\n"],
      ["__crs_bracket_probe.ts", 'gcoord["transform"]([1, 2], 0, 1);\n'],
      ["__crs_optional_bracket_probe.ts", 'gcoord?.["transform"]([1, 2], 0, 1);\n'],
      ["__crs_newline_probe.ts", "gcoord\n  .transform([1, 2], 0, 1);\n"],
      ["__crs_alias_probe.ts", "const t = gcoord.transform;\n"],
      ["__crs_paren_probe.ts", "(gcoord).transform([1, 2], 0, 1);\n"],
      ["__crs_destructure_probe.ts", "const { transform } = gcoord;\n"],
    ];
    const transformProbes = transformSpellings.map(([name, source]) => {
      const file = join(dir, "foliplus", "js", "core", "geocode", name);
      writeFileSync(file, source);
      return [name, file] as const;
    });
    try {
      expect(findings([probe], dir).some(hit => hit.includes("__crs_probe.ts"))).toBe(
        true,
      );
      for (const [name, file] of transformProbes) {
        expect(
          findings([file], dir).some(hit => hit.includes(name)),
          `${name} must be reported as a raw gcoord transform read`,
        ).toBe(true);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  /** Allowlisted paths that no longer justify themselves: missing from the
   *  tree, or with no WGS84 conversion call left - the same CALL shape the
   *  main scan reports. */
  const staleAllowlist = (allowed: ReadonlySet<string>): string[] => {
    const byRel = new Map(
      [...walkFiles(SOURCE, { extensions: [".ts"] })].map(file => [
        relative(ROOT, file).replace(/\\/g, "/"),
        file,
      ]),
    );
    return [...allowed].filter(rel => {
      const file = byRel.get(rel);
      if (!file) return true;
      return [...codeOnly(readFileSync(file, "utf8")).matchAll(CALL)].length === 0;
    });
  };

  it("keeps every allowlist entry live (a stale path or dead call is RED)", () => {
    expect(staleAllowlist(ALLOWED)).toEqual([]);
    // In-test probe: an existing module with no conversion call, and a deleted
    // path, must both be reported stale - otherwise a dead entry could sit in
    // the allowlist forever.
    expect(staleAllowlist(new Set(["foliplus/js/core/geo/index.ts"]))).toEqual([
      "foliplus/js/core/geo/index.ts",
    ]);
    expect(staleAllowlist(new Set(["foliplus/js/does-not-exist.ts"]))).toEqual([
      "foliplus/js/does-not-exist.ts",
    ]);
  });

  it("keeps the conversion primitives in their owner module", () => {
    // coord.ts owns the primitives and is allowlisted for its one raw
    // gcoord.transform call. Pin the ownership fact here so deleting the
    // primitives is still RED.
    const owner = codeOnly(readFileSync(resolve(SOURCE, "core/geo/coord.ts"), "utf8"));
    expect(owner).toMatch(/const toWgs84\b/);
    expect(owner).toMatch(/const fromWgs84\b/);
  });

  it("skips a file under a registered boundary path (findings(root) teeth)", () => {
    // The allowlist is what keeps the registered boundary modules green. Prove
    // it actually suppresses: a fixture at the registered relative path is not
    // reported, so findings() is not dull and root-relative matching works.
    const dir = mkdtempSync(join(tmpdir(), "crs-allowed-"));
    const allowed = join(dir, "foliplus", "js", "core", "geocode", "mapProvider.ts");
    mkdirSync(dirname(allowed), { recursive: true });
    writeFileSync(allowed, "toWgs84({} as L.Map, 1, 2);\n");
    try {
      expect(findings([allowed], dir)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
