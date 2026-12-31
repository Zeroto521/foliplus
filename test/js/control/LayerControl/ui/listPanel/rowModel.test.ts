// test/js/control/LayerControl/ui/listPanel/rowModel — pure panel row projection (RED before implementation).
import { asDouble } from "#test/fixture.js";
import { describe, expect, it, vi } from "vitest";
import {
  type FolderView,
  type LayerRecord,
  type LayerRole,
  ORDER_KIND,
  type ProjectedEntry,
  ROLE,
} from "#core/layer/index.js";
import { buildRowsModel } from "#control/LayerControl/ui/listPanel/rowModel.js";

type RowsModelInput = Parameters<typeof buildRowsModel>[0];

// The fallback role order must come from ROLE_ORDER (core's single source), not
// a local copy. Reversing the table makes a hardcoded [OVERLAY, BASE] fail.
vi.mock("#core/layer/index.js", async importOriginal => {
  const actual = await importOriginal<typeof import("#core/layer/index.js")>();
  return { ...actual, ROLE_ORDER: [actual.ROLE.BASE, actual.ROLE.OVERLAY] };
});

const layer = (id: string, role: LayerRole = ROLE.OVERLAY): LayerRecord =>
  ({ id, name: id, role }) as LayerRecord;

const inputOf = (
  entries: Partial<Record<LayerRole, ProjectedEntry[]>>,
  layers: LayerRecord[],
  extra: Partial<RowsModelInput> = {},
): RowsModelInput => ({
  entries: { overlay: entries.overlay ?? [], base: entries.base ?? [] },
  layers,
  folderView: asDouble<FolderView>({ order: { overlay: [], base: [] } }),
  fold: {
    intentRoles: {},
    authorRoles: {},
    authorFolders: new Set(),
    intentFolders: {},
  },
  ...extra,
});

describe("buildRowsModel", () => {
  it("projects role headers and folder members in view order", () => {
    const a = layer("a");
    const b = layer("b");
    const base = layer("m", ROLE.BASE);
    const input = inputOf(
      {
        overlay: [
          { kind: ORDER_KIND.LAYER, layer: a },
          {
            kind: ORDER_KIND.FOLDER,
            key: "roads",
            name: "Roads",
            depth: 1,
            members: [b],
          },
        ],
        base: [{ kind: ORDER_KIND.LAYER, layer: base }],
      },
      [a, b, base],
    );
    const model = buildRowsModel(input);
    expect(model.map(row => row.key)).toEqual([
      "role:overlay",
      "layer:a",
      "folder:overlay:roads",
      "layer:b",
      "role:base",
      "layer:m",
    ]);
    expect(model.map(row => row.isFolded)).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
    expect(model.map(row => row.isHiddenByAncestor)).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
  });

  it("keeps a role header for a folder-only role", () => {
    const input = inputOf({}, [], {
      folderView: asDouble<FolderView>({
        order: { overlay: ["folder:overlay:empty"], base: [] },
      }),
    });
    expect(buildRowsModel(input).map(row => row.key)).toEqual(["role:overlay"]);
  });

  it("resolves author/user fold priority and propagates hidden state", () => {
    const member = layer("m");
    const input = inputOf(
      {
        overlay: [
          {
            kind: ORDER_KIND.FOLDER,
            key: "roads",
            name: "Roads",
            depth: 1,
            members: [member],
          },
        ],
      },
      [member],
      {
        fold: {
          intentRoles: {},
          authorRoles: { overlay: true },
          authorFolders: new Set(["folder:overlay:roads"]),
          intentFolders: { "folder:overlay:roads": false },
        },
      },
    );
    const model = buildRowsModel(input);
    // The explicit user expand beats the author default for the folder;
    // the author-folded ROLE still hides every descendant.
    expect(model.find(row => row.key === "role:overlay")).toMatchObject({
      isFolded: true,
      ariaExpanded: false,
    });
    expect(model.find(row => row.key === "folder:overlay:roads")).toMatchObject({
      isFolded: false,
      ariaExpanded: true,
      isHiddenByAncestor: true,
    });
    expect(model.find(row => row.key === "layer:m")?.isHiddenByAncestor).toBe(true);
  });

  it("propagates an effective folder fold to its members", () => {
    const member = layer("m");
    const input = inputOf(
      {
        overlay: [
          {
            kind: ORDER_KIND.FOLDER,
            key: "roads",
            name: "Roads",
            depth: 1,
            members: [member],
          },
        ],
      },
      [member],
      {
        fold: {
          intentRoles: { overlay: false },
          authorRoles: { overlay: true },
          authorFolders: new Set(),
          intentFolders: { "folder:overlay:roads": true },
        },
      },
    );
    const model = buildRowsModel(input);
    expect(model.find(row => row.key === "folder:overlay:roads")).toMatchObject({
      isFolded: true,
      isHiddenByAncestor: false,
    });
    expect(model.find(row => row.key === "layer:m")?.isHiddenByAncestor).toBe(true);
  });

  it("tolerates a role with no entry list", () => {
    const base = layer("m", ROLE.BASE);
    const input = {
      ...inputOf({}, [base]),
      entries: asDouble<RowsModelInput["entries"]>({ overlay: [] }),
    };
    expect(buildRowsModel(input).map(row => row.key)).toEqual(["role:base"]);
  });

  it("does not mutate its input and returns only serialisable facts", () => {
    const a = layer("a");
    const input = inputOf({ overlay: [{ kind: ORDER_KIND.LAYER, layer: a }] }, [a]);
    const before = JSON.stringify(input.fold);
    const model = buildRowsModel(input);
    expect(JSON.stringify(input.fold)).toBe(before);
    expect(JSON.parse(JSON.stringify(model))).toEqual(model);
  });

  it("keeps GROUP entries as group rows with their own key prefix", () => {
    const member = layer("nested");
    const input = inputOf(
      {
        overlay: [
          {
            kind: ORDER_KIND.GROUP,
            key: "my-group",
            name: "Group",
            depth: 1,
            members: [member],
          },
        ],
      },
      [member],
    );
    expect(buildRowsModel(input)).toMatchObject([
      { key: "role:overlay", kind: "role", depth: 0 },
      { key: "group:overlay:my-group", kind: "group", depth: 1 },
      {
        key: "layer:nested",
        kind: "layer",
        depth: 2,
        parentKey: "group:overlay:my-group",
        isLastSibling: true,
      },
    ]);
  });

  it("derives the fallback role order from ROLE_ORDER, not a local copy", () => {
    const a = layer("a");
    const m = layer("m", ROLE.BASE);
    const input = inputOf(
      {
        overlay: [{ kind: ORDER_KIND.LAYER, layer: a }],
        base: [{ kind: ORDER_KIND.LAYER, layer: m }],
      },
      [],
      {
        // Keep both role headers reachable without supplying layers, so the
        // fallback branch is the only thing deciding their order.
        folderView: asDouble<FolderView>({
          order: { overlay: ["o"], base: ["b"] },
        }),
      },
    );
    const roles = buildRowsModel(input)
      .filter(row => row.kind === "role")
      .map(row => row.role);
    // The mock above reverses ROLE_ORDER: a fallback that re-spells
    // [OVERLAY, BASE] locally yields the opposite sequence.
    expect(roles).toEqual([ROLE.BASE, ROLE.OVERLAY]);
  });
});
