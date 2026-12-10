// foldStore - the fold store's opinion readers and reset.
import { describe, expect, it } from "vitest";
import {
  clearFolderFold,
  clearRoleFold,
  hasFolderFoldOpinion,
  hasRoleFoldOpinion,
} from "#control/LayerControl/fold/index.js";

describe("fold opinions", () => {
  it("reads whether an explicit role opinion exists", () => {
    const store = { foldedRoles: { overlay: false } };
    expect(hasRoleFoldOpinion(store, "overlay")).toBe(true);
    expect(hasRoleFoldOpinion(store, "base")).toBe(false);
  });

  it("reads whether an explicit folder opinion exists on the stable key", () => {
    const store = { foldedFolders: { "folder:overlay:roads": true } };
    expect(hasFolderFoldOpinion(store, "overlay", "roads")).toBe(true);
    expect(hasFolderFoldOpinion(store, "overlay", "water")).toBe(false);
  });

  it("clears only the addressed role opinion and reports whether one existed", () => {
    const store = { foldedRoles: { overlay: true, base: false } };
    expect(clearRoleFold(store, "overlay")).toBe(true);
    expect(store.foldedRoles).toEqual({ base: false });
    expect(clearRoleFold(store, "overlay")).toBe(false);
  });

  it("clears only the addressed folder opinion", () => {
    const store = {
      foldedFolders: { "folder:overlay:roads": true, "folder:overlay:water": false },
    };
    expect(clearFolderFold(store, "overlay", "roads")).toBe(true);
    expect(store.foldedFolders).toEqual({ "folder:overlay:water": false });
    expect(clearFolderFold(store, "overlay", "roads")).toBe(false);
  });
});
