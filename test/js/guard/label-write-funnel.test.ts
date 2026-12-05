// test/js/guard/label-write-funnel — every user label write goes through LayerAPI.setLabel and the core intent seam; no module writes the label config manager directly.
//
// D2 made setLabel the single write entry: it merges the patch in
// core/layer/resolve/dimension/label and lands intent + repaint + storage in
// one place. A second setConfig call would create a write path that skips the
// merge, provenance and persistence order this guard pins. The load-time seed
// in the style panel is the one allowed exception: it applies the persisted
// snapshot once, before any user intent exists.
import { walkFiles } from "./shared/source-scan.js";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const JS_ROOT = join(process.cwd(), "foliplus", "js");
const SKIP = new Set(["node_modules", "dist", "coverage", ".agents"]);
const CONTROLLER = "control/LayerControl/controller.ts";
const SEED = "control/LayerControl/ui/style/label.ts";
const WRITE_CALL = ".label.setConfig(";

const sources = (): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const file of walkFiles(JS_ROOT, { skip: SKIP, extensions: [".ts"] })) {
    out[relative(JS_ROOT, file).replace(/\\/g, "/")] = readFileSync(
      file,
      "utf8",
    ).replace(/\r\n/g, "\n");
  }
  return out;
};

const occurrences = (source: string, needle: string): number =>
  source.split(needle).length - 1;

describe("label write funnel", () => {
  const files = sources();
  const stems = Object.keys(files);
  const writers = stems.filter(stem => files[stem]!.includes(WRITE_CALL)).sort();

  it("scans a non-vacuous production tree", () => {
    expect(stems.length).toBeGreaterThan(200);
    expect(stems).toContain(CONTROLLER);
    expect(stems).toContain(SEED);
  });

  it("only the controller's setLabel and the load-time seed write the config", () => {
    // Exact list, so a removed seed or a new writer both fail: the allowlist
    // cannot go stale silently in either direction.
    expect(writers).toEqual([CONTROLLER, SEED].sort());
    expect(occurrences(files[SEED]!, WRITE_CALL)).toBe(1);
  });

  it("LayerAPI.setLabel is the controller's only label write and uses the core seam", () => {
    const src = files[CONTROLLER]!;
    expect(occurrences(src, WRITE_CALL)).toBe(1);
    expect(src).toContain("this.label.setConfig(");
    expect(src).toContain("setLabel(");
    // The merge itself stays in core: controller imports labelPatch from the
    // core barrel and never hand-builds the merged record.
    expect(src).toContain("labelPatch(");
  });

  it("no retired applyPatch wrapper survives", () => {
    const offenders = stems.filter(stem => /\bconst applyPatch\b/.test(files[stem]!));
    expect(offenders).toEqual([]);
  });

  // D3: the delegated write is now one styleApply(patch) hook reached through
  // LayerAPI.setLabel / setBorder. A surviving styleSetters identifier would be
  // a second, untyped write channel that bypasses both seams, so the whole
  // production tree must be clean (comments included — a stale name invites
  // the hook to come back).
  it("no retired styleSetters channel survives anywhere in the production tree", () => {
    const offenders = stems.filter(stem => files[stem]!.includes("styleSetters"));
    expect(offenders).toEqual([]);
  });
});
