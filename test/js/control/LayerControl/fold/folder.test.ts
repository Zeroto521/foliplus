import { describe, expect, it } from "vitest";
import type { FolderDefaults } from "#foliplus/config-schema.js";
import {
  authorFoldedKeys,
  effectiveFolderFolded,
  folderFoldKey,
  pruneFolderFolds,
} from "#control/LayerControl/fold/index.js";

describe("folderFoldKey", () => {
  it("builds the folder's doc-key identity", () => {
    // The folder's identity is its order-doc node key: the rename command
    // rewrites only the display name, so the fold state must key on the key,
    // never the name. Case and surrounding whitespace still fold for the
    // author-default fallback, where a CONF name may not be a stored key yet.
    expect(folderFoldKey("overlay", "业务数据")).toBe("folder:overlay:业务数据");
    expect(folderFoldKey("base", "  Roads  ")).toBe("folder:base:roads");
  });
});

describe("pruneFolderFolds", () => {
  it("keeps only opinions that address a live folder node", () => {
    const doc = {
      nodes: {
        "folder:overlay:roads": { kind: "folder", parent: null, rank: "a0" },
        "folder:base:water": { kind: "folder", parent: null, rank: "a1" },
        "layer:rd1": { kind: "layer", parent: "folder:overlay:roads", rank: "a0" },
      },
    } as unknown as Parameters<typeof pruneFolderFolds>[1];
    expect(
      pruneFolderFolds(
        {
          "folder:overlay:roads": true,
          "folder:base:water": false,
          "folder:overlay:ghost": true,
          "layer:rd1": true,
          roads: true,
        },
        doc,
      ),
    ).toEqual({ "folder:overlay:roads": true, "folder:base:water": false });
  });

  it("keeps a live opinion whose stored key was not normalised", () => {
    // Every writer goes through folderFoldKey, but a hand-edited or legacy
    // key must not turn a live preference into a pruned one: rebuild the key
    // through the same one builder before the doc lookup.
    const doc = {
      nodes: {
        "folder:overlay:roads": { kind: "folder", parent: null, rank: "a0" },
      },
    } as unknown as Parameters<typeof pruneFolderFolds>[1];
    expect(pruneFolderFolds({ "folder:overlay:Roads ": true }, doc)).toEqual({
      "folder:overlay:roads": true,
    });
  });

  it("drops a malformed folder key instead of throwing", () => {
    const doc = {
      nodes: {},
    } as unknown as Parameters<typeof pruneFolderFolds>[1];
    expect(pruneFolderFolds({ "folder:broken": true }, doc)).toEqual({});
  });

  it("never folds a key outside the folder namespace", () => {
    // Without the prefix guard, "garbageoverlay:x" slices to "overlay:x" and a
    // live folder node would keep a key that is not a folder opinion at all.
    const doc = {
      nodes: {
        "folder:overlay:x": { kind: "folder", parent: null, rank: "a0" },
      },
    } as unknown as Parameters<typeof pruneFolderFolds>[1];
    expect(pruneFolderFolds({ "garbageoverlay:x": true }, doc)).toEqual({});
  });

  it("never reinterprets a malformed folder key as another folder", () => {
    // Without the separator guard, "folder:broken" would split as
    // ("broke", "broken") and could claim that folder's live opinion.
    const doc = {
      nodes: {
        "folder:broken": { kind: "folder", parent: null, rank: "a0" },
        "folder:broke:broken": { kind: "folder", parent: null, rank: "a1" },
      },
    } as unknown as Parameters<typeof pruneFolderFolds>[1];
    expect(pruneFolderFolds({ "folder:broken": true }, doc)).toEqual({});
  });
});

describe("authorFoldedKeys", () => {
  it("derives the author-folded key set from CONF.folders", () => {
    const keys = authorFoldedKeys({
      overlay: [
        { name: "业务数据", is_folded: true },
        { name: "边界", is_folded: false },
      ],
      base: [{ name: "底图", is_folded: true }],
    });
    expect(keys).toEqual(new Set(["folder:overlay:业务数据", "folder:base:底图"]));
  });

  it("resolves a CONF display name to the folder's stable identity", () => {
    // The author declares a folder by the name the panel shows; after a rename
    // that name no longer spells the doc key. The resolver maps it to the
    // identity the fold record is stored under, so the author default survives
    // the rename instead of silently stopping to apply.
    const identityOf = (role: string, name: string): string | null =>
      role === "overlay" && name === "streets" ? "roads" : null;
    const keys = authorFoldedKeys(
      { overlay: [{ name: "streets", is_folded: true }], base: [] },
      identityOf,
    );
    expect(keys).toEqual(new Set(["folder:overlay:roads"]));
  });

  it("treats is_folded:false and missing folded as expanded (built-in default)", () => {
    const keys = authorFoldedKeys({
      overlay: [{ name: "展开组", is_folded: false }, { name: "未声明" }],
      base: [],
    });
    expect(keys.size).toBe(0);
  });

  it("returns an empty set for null / undefined / empty config", () => {
    expect(authorFoldedKeys(null)).toEqual(new Set());
    expect(authorFoldedKeys(undefined)).toEqual(new Set());
    expect(authorFoldedKeys({ overlay: [], base: [] })).toEqual(new Set());
  });

  it("normalizes folder names the same way the layout does", () => {
    const keys = authorFoldedKeys({
      overlay: [{ name: "  Roads  ", is_folded: true }],
      base: [],
    });
    expect(keys.has("folder:overlay:roads")).toBe(true);
    expect(keys.has("folder:overlay:  Roads  ")).toBe(false);
  });

  it("skips entries with a non-string name (tolerant derivation)", () => {
    const keys = authorFoldedKeys({
      overlay: [{ name: 123 as unknown as string, is_folded: true }],
      base: [],
    });
    expect(keys.size).toBe(0);
  });

  it("skips null / non-array entries and unknown role keys (tolerant derivation)", () => {
    const keys = authorFoldedKeys({
      overlay: [
        null as unknown as { name: string; is_folded?: boolean },
        { name: "边界", is_folded: true },
      ],
      base: [],
      unknownRole: [{ name: "幽灵", is_folded: true }],
    } as unknown as FolderDefaults);
    expect(keys).toEqual(new Set(["folder:overlay:边界"]));
  });

  // The two role sections are read only when they hold an array: a stray value of
  // another shape (a hand-built CONF bypassing the Python normaliser) is skipped
  // wholesale rather than iterated as if it were entries.
  it("skips a role section that is not an array (tolerant derivation)", () => {
    const keys = authorFoldedKeys({
      overlay: "业务数据" as unknown as { name: string; is_folded?: boolean }[],
      base: [{ name: "底图", is_folded: true }],
    } as unknown as FolderDefaults);
    expect(keys).toEqual(new Set(["folder:base:底图"]));
  });
});

describe("effectiveFolderFolded", () => {
  it("lets the user override (folded) win over the author default", () => {
    const author = new Set(["folder:overlay:业务数据"]);
    const user = { "folder:overlay:业务数据": true };
    // Author default folded, user keeps it folded → folded.
    expect(effectiveFolderFolded(author, user, "overlay", "业务数据")).toBe(true);
  });

  it("lets an explicit EXPAND win over the author default", () => {
    // The whole point of the tri-state: an author-folded folder has to be
    // openable by hand, and the choice has to survive a reload.
    const author = new Set(["folder:overlay:业务数据"]);
    const user = { "folder:overlay:业务数据": false };
    expect(effectiveFolderFolded(author, user, "overlay", "业务数据")).toBe(false);
  });

  it("falls back to the author default when the user has no opinion", () => {
    const author = new Set(["folder:overlay:业务数据"]);
    const user: Record<string, boolean> = {};
    // No user opinion → author default applies.
    expect(effectiveFolderFolded(author, user, "overlay", "业务数据")).toBe(true);
  });

  it("returns expanded when neither the user nor the author folds it", () => {
    const author = new Set(["folder:overlay:业务数据"]);
    const user: Record<string, boolean> = {};
    expect(effectiveFolderFolded(author, user, "overlay", "未声明组")).toBe(false);
  });

  it("normalizes the name before the key lookup", () => {
    const author = new Set(["folder:overlay:业务数据"]);
    const user: Record<string, boolean> = {};
    expect(effectiveFolderFolded(author, user, "overlay", "  业务数据  ")).toBe(true);
  });
});
