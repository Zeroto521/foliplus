// control/ExportControl/composition — the composed part tables partition
// the manager delegated surface with one owner per name.
import { makeManager } from "./fixture.js";
import { readFileSync } from "fs";
import { describe, expect, it, vi } from "vitest";
import { ExportManager } from "#control/ExportControl/manager.js";

// Prototype-surface contract: the explicit-composition refactor keeps the
// exact same 40-name public surface. The 35 delegated names are now partitioned
// across three composed parts; the class body owns each name as a one-line
// delegate, and no declare skeleton or prototype table may come back.
const CLASS_METHODS = [
  "attachUI",
  "isExporting",
  "registerShortcuts",
  "setExportPhase",
  "unregisterShortcuts",
] as const;
const EXPORT_MANAGER_SURFACE = [
  "abortExport",
  "applyRect",
  "attachUI",
  "checkPixelLimit",
  "claimDownload",
  "defaultRect",
  "dismissPreview",
  "disposeSavedBounds",
  "startExport",
  "renderExport",
  "downloadGeoTiff",
  "endExport",
  "enlargeAndRender",
  "finishExport",
  "isEditing",
  "isExporting",
  "loadSavedBounds",
  "lockMap",
  "mountExportBlocker",
  "nudgeCropBox",
  "nudgeCropBoxDelta",
  "nudgeStart",
  "nudgeStop",
  "onKeyDown",
  "onKeyUp",
  "onMapChange",
  "onPointerCancel",
  "onPointerDown",
  "onPointerMove",
  "onPointerUp",
  "onRenderError",
  "onRenderSuccess",
  "registerShortcuts",
  "removeExportOverlay",
  "resetCropBox",
  "restoreFromSavedBounds",
  "saveBounds",
  "setExportPhase",
  "showPreview",
  "unlockMap",
  "unregisterShortcuts",
].sort((a, b) => a.localeCompare(b));
const prototypeNames = (proto: object): string[] =>
  Object.getOwnPropertyNames(proto)
    .filter(name => name !== "constructor")
    .sort((a, b) => a.localeCompare(b));

/** Names owned by more than one part API, as "name: part N and part M". */
const duplicateOwners = (groups: ReadonlyArray<ReadonlyArray<string>>): string[] => {
  const owner = new Map<string, number>();
  const duplicates: string[] = [];
  groups.forEach((group, index) => {
    for (const name of group) {
      const previous = owner.get(name);
      if (previous === undefined) owner.set(name, index);
      else duplicates.push(`${name}: part ${previous} and part ${index}`);
    }
  });
  return duplicates;
};

describe("ExportManager prototype surface (explicit composition)", () => {
  it("the prototype contract equals the 40-name snapshot (both directions)", () => {
    expect(prototypeNames(ExportManager.prototype)).toEqual(EXPORT_MANAGER_SURFACE);
  });

  it("the three part APIs partition the contract minus class methods", () => {
    const mgr = makeManager();
    const groups = [mgr.parts.crop, mgr.parts.persistence, mgr.parts.session].map(
      part => Object.keys(part),
    );
    const names = groups.flat().sort((a, b) => a.localeCompare(b));
    const expected = EXPORT_MANAGER_SURFACE.filter(
      name => !(CLASS_METHODS as readonly string[]).includes(name),
    );
    expect(names).toEqual(expected);
    expect(duplicateOwners(groups)).toEqual([]);
  });

  it("the partition probe is not vacuous: a duplicate owner is RED", () => {
    expect(
      duplicateOwners([
        ["a", "b"],
        ["b", "c"],
      ]),
    ).toEqual(["b: part 0 and part 1"]);
    expect(duplicateOwners([["a"], ["b"]])).toEqual([]);
  });

  it("the class body owns the surface: no declare skeleton, no prototype table", () => {
    const src = readFileSync("foliplus/js/control/ExportControl/manager.ts", "utf8");
    for (const name of EXPORT_MANAGER_SURFACE) {
      expect(src, `${name} is still declared instead of implemented`).not.toMatch(
        new RegExp(`\\bdeclare ${name}\\b`),
      );
    }
    expect(src).not.toMatch(/Object\.assign\(\s*ExportManager\.prototype/);
  });

  it("a prototype spy still intercepts a delegated call-through", () => {
    const spy = vi.spyOn(ExportManager.prototype, "loadSavedBounds");
    try {
      const mgr = makeManager();
      mgr.loadSavedBounds();
      expect(spy).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});
