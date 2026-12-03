import { readFileSync } from "fs";
import { resolve } from "path";
import { describe, expect, it } from "vitest";

// Three narrative contracts are easy to regress silently: the LayerControl
// tri-state fold/expand note, the shared row-section title, and the GeoTIFF
// download assertion. Pin their exact wording/shape and prove stale forms RED.
const ROOT = resolve(".");
const PY = "foliplus/control/LayerControl/control.py";
const CSS = "foliplus/css/control/LayerControl/row.css";
const TEST = "test/js/control/ExportControl/session.test.ts";

const read = (rel: string): string => readFileSync(resolve(ROOT, rel), "utf8");

const check = (files: Record<string, string>): string[] => {
  const bad: string[] = [];
  const py = files[PY] ?? "";
  if (!/An explicit user fold or\s+expand wins over the author default/.test(py)) {
    bad.push(`${PY}: explicit fold/expand wording missing`);
  }
  if (/manual fold always wins|manual fold or\s*\n\s*expand always wins/.test(py)) {
    bad.push(`${PY}: stale always-wins wording`);
  }
  const css = files[CSS] ?? "";
  if (!css.includes("/* ── Layer rows ── */")) {
    bad.push(`${CSS}: section title missing`);
  }
  if (css.includes("/* ── Layer item ── */")) bad.push(`${CSS}: stale section title`);
  const spec = files[TEST] ?? "";
  if (
    !spec.includes("toHaveBeenCalledTimes(1)") ||
    spec.includes("expect(spy).toHaveBeenCalled();")
  ) {
    bad.push(`${TEST}: weak call assertion`);
  }
  if (!spec.includes("expect.any(HTMLCanvasElement)")) {
    bad.push(`${TEST}: canvas arg unpinned`);
  }
  return bad;
};

const current = () => ({ [PY]: read(PY), [CSS]: read(CSS), [TEST]: read(TEST) });

describe("P3 batch 2 wording and assertions stay closed", () => {
  it("reports no stale form in the current tree", () => {
    expect(check(current())).toEqual([]);
  });

  it("goes RED on the old Python wording", () => {
    const files = current();
    files[PY] += "\n# stale: A user manual fold always wins over the author default.\n";
    expect(check(files)).toContain(`${PY}: stale always-wins wording`);
  });

  it("goes RED on the old CSS section title", () => {
    const files = current();
    files[CSS] += "\n/* ── Layer item ── */\n";
    expect(check(files)).toContain(`${CSS}: stale section title`);
  });

  it("goes RED on a weak geotiff call assertion", () => {
    const files = current();
    files[TEST] += "\nexpect(spy).toHaveBeenCalled();\n";
    expect(check(files)).toContain(`${TEST}: weak call assertion`);
  });
});
