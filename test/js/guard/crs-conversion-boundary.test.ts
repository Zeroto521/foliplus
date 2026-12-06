// test/js/guard/crs-conversion-boundary — only registered modules call WGS84 conversion helpers.
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Live state and public surfaces use map CRS. WGS84 is allowed only at the
// geocode provider boundary, browser Geolocation input, and persisted/cached
// canonical forms; those modules are listed below with their reason. A new
// call site must be registered here rather than added silently.
const ROOT = resolve(".");
const SOURCE = resolve(ROOT, "foliplus/js");
const CALL = /\b(toWgs84|fromWgs84)\s*\(/g;
const ALLOWED = new Set([
  "foliplus/js/core/geo/coord.ts", // owns the conversion primitives
  "foliplus/js/core/geocode/mapProvider.ts", // geocode provider boundary
  "foliplus/js/control/SearchControl/logic/search.ts", // provider + persisted history
  "foliplus/js/control/SearchControl/logic/history.ts", // persisted history read
  "foliplus/js/control/LocateControl/logic.ts", // browser Geolocation input
]);

function walk(dir: string, out: string[]): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (name.endsWith(".ts")) out.push(p);
  }
  return out;
}

const codeOnly = (src: string): string =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\r\n]*/g, "");

const findings = (files: string[], root = ROOT): string[] => {
  const out: string[] = [];
  for (const file of files) {
    const rel = relative(root, file).replace(/\\/g, "/");
    if (ALLOWED.has(rel)) continue;
    const lines = codeOnly(readFileSync(file, "utf8")).split("\n");
    for (const [i, line] of lines.entries()) {
      for (const m of line.matchAll(CALL)) out.push(`${rel}:${i + 1} ${m[0]}`);
    }
  }
  return out;
};

describe("CRS conversion boundary", () => {
  it("has no WGS84 conversion call outside the registered modules", () => {
    expect(findings(walk(SOURCE, []))).toEqual([]);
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
    try {
      expect(findings([probe], dir).some(hit => hit.includes("__crs_probe.ts"))).toBe(
        true,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps every allowlist entry live (stale path or dead call is RED)", () => {
    const byRel = new Map(
      walk(SOURCE, []).map(file => [relative(ROOT, file).replace(/\\/g, "/"), file]),
    );
    for (const rel of ALLOWED) {
      const file = byRel.get(rel);
      if (!file) expect.fail(`${rel}: allowlisted but no longer in foliplus/js`);
      // A registered module may own the primitives (declare them) or call
      // them; either way the entry is live. Only a module with no reference
      // left at all is stale.
      const code = codeOnly(readFileSync(file, "utf8"));
      expect(
        /\b(?:toWgs84|fromWgs84)\b/.test(code),
        `${rel}: allowlist entry has no CRS conversion left`,
      ).toBe(true);
    }
  });

  it("skips a file under a registered boundary path (findings(root) teeth)", () => {
    // The allowlist is what keeps the registered boundary modules green. Prove
    // it actually suppresses: a fixture at the registered relative path is not
    // reported, so findings() is not dull and root-relative matching works.
    const dir = mkdtempSync(join(tmpdir(), "crs-allowed-"));
    const allowed = join(dir, "foliplus", "js", "core", "geo", "coord.ts");
    mkdirSync(dirname(allowed), { recursive: true });
    writeFileSync(allowed, "toWgs84({} as L.Map, 1, 2);\n");
    try {
      expect(findings([allowed], dir)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
