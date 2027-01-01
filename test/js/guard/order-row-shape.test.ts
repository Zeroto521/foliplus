// test/js/guard/order-row-shape — nested row facts are single-sourced in the rail projection.
/**
 * The design calls the four facts parentKey / ancestorStems / isLastSibling /
 * hiddenByAncestor "OrderRow" fields, but the currently merged projection is
 * railState.ts: RailRow (View-supplied input) owns parentKey + isLastSibling,
 * RailRowState (derived paint contract) owns ancestorStems / isLastSibling /
 * hiddenByAncestor. The engine OrderRow in resolve/tree.ts still has none of
 * them — that extension belongs to a separate batch. This guard therefore
 * pins the REAL producers: the two interfaces must declare their fields and
 * deriveRailRowStates must emit/derive them for every row.
 */
import { sourceFile } from "./kit/ast.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  type RailRow,
  createRailInteractionState,
  deriveRailRowStates,
} from "#control/LayerControl/ui/listPanel/railState.js";
import { ROW_KIND } from "#control/LayerControl/ui/listPanel/railVocabulary.js";

const SOURCE = readFileSync(
  resolve(process.cwd(), "foliplus/js/control/LayerControl/ui/listPanel/railState.ts"),
  "utf-8",
);
const file = sourceFile("railState.ts", SOURCE);

/** Declared field names of one interface in railState.ts. */
const fieldsOf = (name: string): Set<string> => {
  const fields = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === name) {
      for (const member of node.members) {
        if (ts.isPropertySignature(member) && member.name) {
          fields.add(member.name.getText(file));
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return fields;
};

describe("nested row shape", () => {
  it("declares each nested fact at its real producer", () => {
    const input = fieldsOf("RailRow");
    const projected = fieldsOf("RailRowState");
    expect([...input]).toEqual(expect.arrayContaining(["parentKey", "isLastSibling"]));
    expect([...projected]).toEqual(
      expect.arrayContaining(["ancestorStems", "isLastSibling", "hiddenByAncestor"]),
    );
  });

  it("derives parentKey into stems and emits every projected field", () => {
    const rows: RailRow[] = [
      {
        key: "group:g",
        kind: ROW_KIND.GROUP,
        parentKey: null,
        foldAncestorKeys: [],
        depth: 1,
        isLastSibling: false,
        isHidden: false,
        isDraggable: true,
        canFold: true,
        canContain: [],
      },
      {
        key: "layer:a",
        kind: ROW_KIND.LAYER,
        parentKey: "group:g",
        foldAncestorKeys: ["group:g"],
        depth: 2,
        isLastSibling: true,
        isHidden: false,
        isDraggable: true,
        canFold: false,
        canContain: [],
      },
    ];
    const states = deriveRailRowStates(rows, createRailInteractionState([]));
    const child = states.get("layer:a");
    expect(child).toBeDefined();
    // The parent is NOT last, so its stem continues through the child.
    expect(child!.ancestorStems).toEqual([true]);
    expect(child!.isLastSibling).toBe(true);
    expect(child!.hiddenByAncestor).toBeNull();
    expect(child!.depth).toBe(2);
  });

  it("a folded ancestor is reported, not stored per descendant", () => {
    const rows: RailRow[] = [
      {
        key: "group:g",
        kind: ROW_KIND.GROUP,
        parentKey: null,
        foldAncestorKeys: [],
        depth: 1,
        isLastSibling: true,
        isHidden: false,
        isDraggable: true,
        canFold: true,
        canContain: [],
      },
      {
        key: "layer:a",
        kind: ROW_KIND.LAYER,
        parentKey: "group:g",
        foldAncestorKeys: ["group:g"],
        depth: 2,
        isLastSibling: true,
        isHidden: false,
        isDraggable: true,
        canFold: false,
        canContain: [],
      },
    ];
    const states = deriveRailRowStates(rows, createRailInteractionState(["group:g"]));
    expect(states.get("layer:a")!.hiddenByAncestor).toBe("group:g");
  });
});
