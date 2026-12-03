// test/js/guard/crs-conversion-boundary — only registered modules call WGS84 conversion helpers.
import {
  readFileSync,
  readdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, relative, resolve } from "node:path";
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

const findings = (files: string[]): string[] => {
  const out: string[] = [];
  for (const file of files) {
    const rel = relative(ROOT, file).replace(/\\/g, "/");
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
    const probe = resolve(ROOT, "foliplus/js/core/geocode/__crs_probe.ts");
    writeFileSync(
      probe,
      'import { toWgs84 } from "#core/geo/index.js";\ntoWgs84({} as L.Map, 1, 2);\n',
    );
    try {
      expect(findings([probe]).some(hit => hit.includes("__crs_probe.ts"))).toBe(true);
    } finally {
      unlinkSync(probe);
    }
  });
});
