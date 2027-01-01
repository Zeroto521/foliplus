// test/js/guard/ui-state-not-in-doc — transient UI-local state never enters
// either persisted record; the two UI intents the design allows to persist
// (fold opinions, the panel's open/closed intent) are pinned by a whitelist.
import { sourceFile } from "./kit/ast.js";
import {
  TRANSIENT_STATES,
  UI_LOCAL_STATES,
  type UiLocalState,
} from "./kit/uiLocalStateRegistry.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { createRailInteractionState } from "#control/LayerControl/ui/listPanel/railState.js";

const ROOT = resolve(process.cwd(), "foliplus/js/control/LayerControl");
const recordSrc = readFileSync(resolve(ROOT, "type.ts"), "utf-8");
const persistenceSrc = readFileSync(resolve(ROOT, "persistence/index.ts"), "utf-8");
const controlSrc = readFileSync(resolve(ROOT, "persistence/controlState.ts"), "utf-8");
/** The intent slice's field table is core-owned; the factory in LayerControl
 *  resolves its computed keys through it. */
const intentSrc = readFileSync(
  resolve(ROOT, "../../core/layer/model/layerDoc/intent.ts"),
  "utf-8",
);

const forbidden =
  /(hover|cursor|focus|drag|drop|openpanel|opensurface|surface|registry)/i;
const layerWhitelist = ["renamedNames", "layers"];
// Persisted UI intent only: the fold opinions and the panel's open/closed
// boolean. Everything transient (hover, cursor, focus, drag, surface) stays in
// memory and is rejected by the forbidden scan below.
const controlWhitelist = ["foldedRoles", "foldedFolders", "isPanelOpen"];

/** Names of the properties declared on one interface/type alias (AST, not prose). */
const memberNames = (node: ts.TypeLiteralNode | ts.InterfaceDeclaration): string[] => {
  const file = node.getSourceFile();
  return node.members
    .filter(ts.isPropertySignature)
    .map(member => member.name?.getText(file) ?? "")
    .filter(Boolean);
};

const interfaceFields = (src: string, name: string): string[] => {
  const file = sourceFile("type.ts", src);
  const fields: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isTypeAliasDeclaration(node) && node.name.text === name) {
      const literal = node.type;
      if (ts.isTypeLiteralNode(literal)) {
        for (const member of memberNames(literal)) fields.push(member);
      }
    }
    if (ts.isInterfaceDeclaration(node) && node.name.text === name) {
      for (const member of memberNames(node)) fields.push(member);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return fields;
};

/** One source's `const NAME = { KEY: "value" } as const` tables, keyed
 *  `NAME.KEY` -> value. A computed factory key is resolved through them, so a
 *  single-sourced vocabulary stays readable by this guard. */
const memberValuesIn = (src: string, fileName: string): Map<string, string> => {
  const file = sourceFile(fileName, src);
  const values = new Map<string, string>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined
    ) {
      const init = ts.isAsExpression(node.initializer)
        ? node.initializer.expression
        : node.initializer;
      if (ts.isObjectLiteralExpression(init)) {
        for (const prop of init.properties) {
          if (
            ts.isPropertyAssignment(prop) &&
            ts.isStringLiteralLike(prop.initializer)
          ) {
            values.set(
              `${node.name.text}.${prop.name.getText(file)}`,
              prop.initializer.text,
            );
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return values;
};

/** Keys written by an empty-record factory in the named source. A computed key
 *  is resolved through the supplied vocabulary (by default the source's own
 *  tables); an unknown one is returned verbatim so it still reads as a
 *  whitelist violation. */
const emptyRecordKeys = (
  src: string,
  fileName: string,
  name: string,
  vocabulary: Map<string, string> = memberValuesIn(src, fileName),
): string[] => {
  const file = sourceFile(fileName, src);
  const names: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === name &&
      node.initializer &&
      ts.isArrowFunction(node.initializer) &&
      node.initializer.body
    ) {
      const body = node.initializer.body;
      const object = ts.isParenthesizedExpression(body) ? body.expression : body;
      if (!ts.isObjectLiteralExpression(object)) {
        ts.forEachChild(node, visit);
        return;
      }
      for (const prop of object.properties) {
        if (!ts.isPropertyAssignment(prop)) continue;
        const raw = prop.name.getText(file);
        const member =
          raw.startsWith("[") && raw.endsWith("]") ? raw.slice(1, -1) : raw;
        names.push(vocabulary.get(member) ?? raw);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return names;
};

/** Every table a persisted factory key may name, across the owner modules. */
const persistedVocabulary = new Map([
  ...memberValuesIn(persistenceSrc, "persistence.ts"),
  ...memberValuesIn(controlSrc, "controlState.ts"),
  ...memberValuesIn(intentSrc, "intent.ts"),
]);

const MIN_CRITERION = 20;

/** Cross-checks the section 13.4 fixture against the two persisted records:
 *  every field classified once, every row live, every persisted UI preference
 *  carrying all four criterion lines. Pure over its inputs so each rule can be
 *  injected red. */
const uiLocalProblems = (
  states: readonly UiLocalState[],
  controlFields: readonly string[],
  layerFields: readonly string[],
  transient: readonly string[],
): string[] => {
  const problems: string[] = [];
  const byState = new Map<string, UiLocalState>();
  for (const row of states) {
    if (byState.has(row.state)) {
      problems.push(`${row.state}: duplicate fixture row`);
    }
    byState.set(row.state, row);
  }
  const control = new Set(controlFields);
  const layer = new Set(layerFields);
  const transientSet = new Set(transient);
  for (const field of control) {
    if (byState.get(field)?.disposition !== "layer-doc-ui") {
      problems.push(`${field}: no fixture row`);
    }
  }
  for (const field of layer) {
    if (byState.get(field)?.disposition !== "layer-doc-intent") {
      problems.push(`${field}: no fixture row`);
    }
  }
  for (const row of states) {
    if (row.reason.trim().length < MIN_CRITERION) {
      problems.push(`${row.state}: reason too short`);
    }
    // An optional row (activeLayerId) is a documented intent that may not be
    // implemented yet: it is allowed to be absent, but if the field exists it
    // must be classified here like any other.
    if (
      row.disposition === "layer-doc-ui" &&
      !control.has(row.state) &&
      row.status !== "optional"
    ) {
      problems.push(`${row.state}: claims a record field that does not exist`);
    }
    if (row.disposition === "layer-doc-intent" && !layer.has(row.state)) {
      problems.push(`${row.state}: claims a record field that does not exist`);
    }
    const persisted =
      row.disposition === "layer-doc-ui" || row.disposition === "layer-doc-intent";
    if (!persisted && (control.has(row.state) || layer.has(row.state))) {
      problems.push(`${row.state}: transient state persisted`);
    }
    if (
      !persisted &&
      !transientSet.has(row.state) &&
      row.disposition !== "component-private" &&
      row.disposition !== "derived"
    ) {
      problems.push(`${row.state}: stale fixture row`);
    }
    if (row.disposition === "layer-doc-ui") {
      const criteria = row.criteria;
      if (criteria === undefined) {
        for (const name of [
          "crossSession",
          "stableIdentity",
          "intentOnly",
          "singleRecord",
        ]) {
          problems.push(`${row.state}: criterion ${name} is missing`);
        }
      } else {
        for (const [name, text] of Object.entries(criteria)) {
          if (text.trim().length < MIN_CRITERION) {
            problems.push(`${row.state}: criterion ${name} is missing`);
          }
        }
      }
    }
  }
  return problems;
};

describe("UI state is not persisted", () => {
  it("the layer record declares only intent dimensions", () => {
    const fields = interfaceFields(recordSrc, "LayerPersistedRecord");
    expect(fields.sort()).toEqual([...layerWhitelist].sort());
    expect(fields.filter(field => forbidden.test(field))).toEqual([]);
  });

  it("the control record declares only persisted UI intent", () => {
    const fields = interfaceFields(recordSrc, "ControlStateRecord");
    expect(fields.sort()).toEqual([...controlWhitelist].sort());
    expect(fields.filter(field => forbidden.test(field))).toEqual([]);
  });

  it("both empty-record factories write only their own whitelist", () => {
    const layer = emptyRecordKeys(
      persistenceSrc,
      "persistence.ts",
      "emptyRecord",
      persistedVocabulary,
    ).sort();
    expect(layer).toEqual([...layerWhitelist].sort());
    expect(layer.filter(key => forbidden.test(key))).toEqual([]);
    const control = emptyRecordKeys(
      controlSrc,
      "controlState.ts",
      "emptyControlStateRecord",
      persistedVocabulary,
    ).sort();
    // isPanelOpen is an optional opinion: an empty record means "the user never
    // said", so the panel can fall back to the author default. Every other
    // whitelisted intent must be written eagerly.
    expect(control).toEqual(
      controlWhitelist.filter(key => key !== "isPanelOpen").sort(),
    );
    expect(control.filter(key => forbidden.test(key))).toEqual([]);
    expect(layer.filter(key => controlWhitelist.includes(key))).toEqual([]);
  });

  it("hover/cursor/open state exists only in the UI-local interaction state", () => {
    const uiKeys = Object.keys(createRailInteractionState([]));
    expect(uiKeys.filter(key => forbidden.test(key)).length).toBeGreaterThan(3);
    const persisted = new Set([
      ...interfaceFields(recordSrc, "LayerPersistedRecord"),
      ...interfaceFields(recordSrc, "ControlStateRecord"),
    ]);
    expect(uiKeys.filter(key => persisted.has(key))).toEqual([]);
  });

  it("rejects a synthetic UI-local key in either record (RED proof)", () => {
    const layer = interfaceFields(
      "type LayerPersistedRecord = { version: number; hoveredRowKey: string | null };",
      "LayerPersistedRecord",
    );
    const control = interfaceFields(
      "type ControlStateRecord = { version: number; cursorRowKey: string | null };",
      "ControlStateRecord",
    );
    expect(layer.filter(field => forbidden.test(field))).toEqual(["hoveredRowKey"]);
    expect(control.filter(field => forbidden.test(field))).toEqual(["cursorRowKey"]);
    const empty = emptyRecordKeys(
      "const emptyRecord = () => ({ version: 1, openSurfaceId: null });",
      "synthetic.ts",
      "emptyRecord",
    );
    expect(empty.filter(key => forbidden.test(key))).toEqual(["openSurfaceId"]);
  });
});

describe("UI-local state classification", () => {
  const controlFields = interfaceFields(recordSrc, "ControlStateRecord");
  const layerFields = interfaceFields(recordSrc, "LayerPersistedRecord");
  const problems = (states: readonly UiLocalState[]): string[] =>
    uiLocalProblems(states, controlFields, layerFields, TRANSIENT_STATES);

  it("classifies every persisted field and keeps every row live", () => {
    expect(UI_LOCAL_STATES.length).toBeGreaterThan(10);
    expect(problems(UI_LOCAL_STATES)).toEqual([]);
  });

  it("pins the transient rows exactly so a deleted row cannot pass", () => {
    const transient = UI_LOCAL_STATES.filter(
      row => row.disposition === "transient",
    ).map(row => row.state);
    expect(transient.sort()).toEqual(
      ["dragSession", "hoverHighlight", "overlaySurface", "scrollPosition"].sort(),
    );
  });

  it("turns RED on a persisted field with no fixture row", () => {
    expect(
      uiLocalProblems(
        UI_LOCAL_STATES,
        [...controlFields, "cursorRowKey"],
        layerFields,
        TRANSIENT_STATES,
      ),
    ).toContain("cursorRowKey: no fixture row");
  });

  it("turns RED on a row that claims a field the record does not have", () => {
    const injected: UiLocalState[] = [
      ...UI_LOCAL_STATES,
      {
        state: "hoverGhost",
        owner: "control/X/ghost.ts",
        disposition: "layer-doc-ui",
        status: "implemented",
        criteria: {
          crossSession: "injected row that must not be accepted as persisted",
          stableIdentity: "injected row that must not be accepted as persisted",
          intentOnly: "injected row that must not be accepted as persisted",
          singleRecord: "injected row that must not be accepted as persisted",
        },
        reason: "injected row: there is no hoverGhost field in either record",
      },
    ];
    expect(problems(injected)).toContain(
      "hoverGhost: claims a record field that does not exist",
    );
  });

  it("turns RED when a criterion loses its evidence", () => {
    const injected = UI_LOCAL_STATES.map(row =>
      row.state === "isPanelOpen" && row.criteria
        ? { ...row, criteria: { ...row.criteria, intentOnly: "" } }
        : row,
    );
    expect(problems(injected)).toContain(
      "isPanelOpen: criterion intentOnly is missing",
    );
  });

  it("turns RED on a stale fixture row", () => {
    const injected: UiLocalState[] = [
      ...UI_LOCAL_STATES,
      {
        state: "goneState",
        owner: "control/X/gone.ts",
        disposition: "transient",
        status: "not-persisted",
        reason: "a state that no longer exists anywhere in the tree",
      },
    ];
    expect(problems(injected)).toContain("goneState: stale fixture row");
  });
});
