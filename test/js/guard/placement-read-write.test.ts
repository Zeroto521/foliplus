// test/js/guard/placement-read-write — placement geometry is read before any style write.
// placeSurface measures the surface and viewport, computes, then calls
// applyPlacement; reversing that order makes a flipped box read a size it just
// overwrote and settle at the wrong edge.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const ADAPTER = "foliplus/js/ui/placement/placementAdapter.ts";
const PICKER = "foliplus/js/ui/form/schemePicker.ts";

const between = (src: string, start: string, end: string): string => {
  const a = src.indexOf(start);
  const b = src.indexOf(end, a + 1);
  return a === -1 || b === -1 ? "" : src.slice(a, b);
};

const findings = (sources: Record<string, string>): string[] => {
  const out: string[] = [];
  const adapter = sources[ADAPTER] ?? readFileSync(resolve(ROOT, ADAPTER), "utf8");
  const apply = between(adapter, "const applyPlacement =", "const placeSurface =");
  const place = adapter.slice(adapter.indexOf("const placeSurface ="));
  if (/innerHTML/.test(apply)) {
    out.push(`${ADAPTER}: applyPlacement rebuilds DOM instead of writing coordinates`);
  }
  const applyAt = place.indexOf("applyPlacement(");
  const reads = [...place.matchAll(/offsetWidth|offsetHeight|viewportBounds\(\)/g)];
  if (applyAt === -1 || reads.some(r => r.index !== undefined && r.index > applyAt)) {
    out.push(`${ADAPTER}: placeSurface reads geometry after applyPlacement`);
  }
  const picker = sources[PICKER] ?? readFileSync(resolve(ROOT, PICKER), "utf8");
  const rebuild = picker.indexOf("container.innerHTML =");
  const before =
    rebuild === -1 ? "" : picker.slice(Math.max(0, rebuild - 240), rebuild);
  if (rebuild !== -1 && !/Full rebuild/.test(before)) {
    out.push(`${PICKER}: full rebuild has no stated reason`);
  }
  return out;
};

describe("placement read/write pipeline", () => {
  it("measures before applying and justifies the one full rebuild", () => {
    expect(findings({})).toEqual([]);
  });

  it("teeth: a geometry read after the write is reported", () => {
    const flipped = [
      "const applyPlacement = (surface, placement) => {",
      "  surface.style.left = `${placement.left}px`;",
      "};",
      "const placeSurface = (surface, opts) => {",
      "  applyPlacement(surface, opts.placement);",
      "  const width = surface.offsetWidth;",
      "  return width;",
      "};",
    ].join("\n");
    expect(findings({ [ADAPTER]: flipped }).length).toBeGreaterThan(0);
  });
});
