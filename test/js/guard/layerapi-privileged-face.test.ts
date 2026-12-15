// test/js/guard/layerapi-privileged-face - the first-party read face is declared data.
//
// Rule 1 of 12.2 says the public read surface returns View subtrees, never
// internal objects. Three slots are an intentional exception for first-party
// controls (ExportControl, HeatmapControl); the exception lives in
// layerapi-surface.json with a reason and a card, and this guard derives the set
// from the interface AST so a new internal face cannot slip in undeclared.
import {
  LAYER_CONTROL_CALLS,
  type PrivilegedSlot,
  internalFaceSlots,
  layerControlCallProblems,
  privilegedViolations,
} from "./shared/privilegedFace.js";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const SURFACE = "test/js/guard/layerapi-surface.json";
const QTYPE = "foliplus/js/core/layer/query/type.ts";
const read = (rel: string): string => readFileSync(rel, "utf8");

type Surface = {
  contract: string[];
  deferred: Record<string, unknown>;
  privileged?: Record<string, PrivilegedSlot>;
};

const readSurface = (): Surface => JSON.parse(read(SURFACE)) as Surface;
const has = (hits: readonly string[], prefix: string): boolean =>
  hits.some(hit => hit.startsWith(prefix));

describe("first-party read face", () => {
  it("keeps the first-party read face declared", () => {
    const surface = readSurface();
    expect(
      privilegedViolations(
        surface.privileged,
        internalFaceSlots(read(QTYPE)),
        surface.contract,
        surface.deferred,
      ),
    ).toEqual([]);
  });

  it("turns RED on an undeclared first-party read", () => {
    const surface = readSurface();
    const privileged = { ...surface.privileged };
    delete privileged.forEachPoint;
    expect(
      has(
        privilegedViolations(
          privileged,
          internalFaceSlots(read(QTYPE)),
          surface.contract,
        ),
        "R8 forEachPoint",
      ),
    ).toBe(true);
  });

  it("turns RED on a stale privilege", () => {
    const surface = readSurface();
    const privileged = {
      ...surface.privileged,
      view: { reason: "injected", card: "#1776" },
    };
    expect(
      has(
        privilegedViolations(
          privileged,
          internalFaceSlots(read(QTYPE)),
          surface.contract,
        ),
        "R9 view",
      ),
    ).toBe(true);
  });

  it("turns RED on a slot classified twice", () => {
    const surface = readSurface();
    const privileged = {
      ...surface.privileged,
      registerLayerType: { reason: "injected", card: "#1776" },
    };
    expect(
      has(
        privilegedViolations(
          privileged,
          internalFaceSlots(read(QTYPE)),
          surface.contract,
          surface.deferred,
        ),
        "R14 registerLayerType",
      ),
    ).toBe(true);
  });

  it("turns RED when the privileged section is missing", () => {
    expect(privilegedViolations(undefined, internalFaceSlots(read(QTYPE)), [])).toEqual(
      ["R13 privileged section missing from the surface contract"],
    );
  });

  it("turns RED on an empty privilege reason", () => {
    const surface = readSurface();
    const privileged = {
      ...surface.privileged,
      layers: { reason: "  ", card: "#1776" },
    };
    expect(
      has(
        privilegedViolations(
          privileged,
          internalFaceSlots(read(QTYPE)),
          surface.contract,
        ),
        "R11 layers: empty",
      ),
    ).toBe(true);
  });

  it("derives the internal face from the interface AST", () => {
    const injected =
      "interface LayerAPI { view: () => View; ghost: L.Marker; record: readonly LayerInfo[]; }";
    expect(internalFaceSlots(injected)).toEqual(["ghost", "record"]);
    expect(internalFaceSlots("interface LayerAPI { view: () => View; }")).toEqual([]);
  });

  describe("real-control caller pin", () => {
    const CALLERS = [
      "core/layer/api.ts",
      "control/HeatmapControl/render/lifecycle.ts",
      "control/HeatmapControl/ui/scan.ts",
      "control/LayerControl/ui/lifecycle.ts",
    ] as const;
    const readCallers = (): Map<string, string> =>
      new Map(CALLERS.map(file => [file, read(`foliplus/js/${file}`)]));

    it("keeps the exact first-party caller set", () => {
      expect(LAYER_CONTROL_CALLS).toHaveLength(4);
      // One definition, and the pin covers every caller file.
      expect(
        read("foliplus/js/core/layer/api.ts").match(/const hasLayerControl = /g) ?? [],
      ).toHaveLength(1);
      expect(layerControlCallProblems(readCallers())).toEqual([]);
    });

    it("turns RED when a pinned caller is renamed away", () => {
      const sources = readCallers();
      sources.delete("control/HeatmapControl/ui/scan.ts");
      expect(
        has(layerControlCallProblems(sources), "R15 control/HeatmapControl/ui/scan.ts"),
      ).toBe(true);
    });

    it("turns RED when a caller was missed", () => {
      const sources = readCallers();
      sources.set("control/LayerControl/ui/extra.ts", "hasLayerControl(map);");
      expect(
        has(layerControlCallProblems(sources), "R16 control/LayerControl/ui/extra.ts"),
      ).toBe(true);
    });
  });
});
