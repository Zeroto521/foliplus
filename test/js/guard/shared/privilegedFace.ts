// test/js/guard/shared/privilegedFace - the public LayerAPI is classified, and every read slot is a pure-data closure.
//
// The slots are not all reads: writes, host registration, factories and actions are
// explicitly classified, and the classification must match the LayerAPI members both
// ways. There is no `privileged` exception any more: a slot that hands out a runtime
// object is a read-face violation, not a declared privilege. The recursive type
// check itself lives in layerTypeGraph.ts.
import {
  type CheckContext,
  type SourceReader,
  parse,
  signatureViolations,
  sourceOf,
  typeViolations,
} from "./layerTypeGraph.js";
import ts from "typescript";

type SlotClass = "read" | "write" | "register" | "factory" | "action";
interface SlotMember {
  readonly name: string;
  readonly node: ts.PropertySignature | ts.MethodSignature;
}
const layerApiSlotsOf = (sf: ts.SourceFile): SlotMember[] => {
  const slots: SlotMember[] = [];
  for (const statement of sf.statements) {
    if (!ts.isInterfaceDeclaration(statement) || statement.name.text !== "LayerAPI") {
      continue;
    }
    for (const member of statement.members) {
      if (!ts.isPropertySignature(member) && !ts.isMethodSignature(member)) continue;
      const name = member.name.getText(sf);
      slots.push({ name, node: member });
    }
  }
  return slots.sort((a, b) => a.name.localeCompare(b.name));
};
const layerApiMembers = (src: string): string[] =>
  layerApiSlotsOf(parse("query/type.ts", src)).map(slot => slot.name);
/** The real classification. Keys must equal the LayerAPI members both ways. */ const SLOT_CLASS: Readonly<
  Record<string, SlotClass>
> = {
  capabilities: "read",
  version: "read",
  panelMounted: "read",
  visibilityOf: "read",
  getVisibility: "read",
  layers: "read",
  layerIds: "read",
  view: "read",
  getLayer: "read",
  intentVisible: "read",
  extractPoints: "read",
  forEachPoint: "read",
  forEachFeature: "read",
  getLayerPanes: "read",
  exportSnapshot: "read",
  exportLayerIds: "read",
  getExportFacts: "read",
  getFeatureCount: "read",
  getStyle: "read",
  setVisible: "write",
  setLabel: "write",
  setBorder: "write",
  setFilterDeclaration: "write",
  dataChanged: "write",
  touchLayer: "write",
  moveLayerUp: "write",
  moveLayerDown: "write",
  moveLayer: "write",
  dropPersisted: "write",
  dispatch: "write",
  registerHost: "register",
  createCanvas: "factory",
  createLayers: "factory",
  unregisterLayer: "action",
  deleteLayer: "action",
  forgetSavedOrder: "action",
  dropPersistedLayerState: "action",
  bringLayerToFront: "action",
  reveal: "action",
};
const VALID_CLASSES: readonly SlotClass[] = [
  "read",
  "write",
  "register",
  "factory",
  "action",
];
/** Bidirectional classification: an unclassified member and a stale class row  *  are both failures; the read class must not be empty (anti-vacuous). */ const slotClassProblems =
  (
    members: readonly string[],
    classes: Readonly<Record<string, SlotClass>>,
  ): string[] => {
    const hits: string[] = [];
    const memberSet = new Set(members);
    for (const name of members) {
      const slot = classes[name];
      if (slot === undefined) hits.push(`${name}: unclassified LayerAPI slot`);
      else if (!VALID_CLASSES.includes(slot)) {
        hits.push(`${name}: invalid class ${slot}`);
      }
    }
    for (const name of Object.keys(classes)) {
      if (!memberSet.has(name)) {
        hits.push(`${name}: classified but not a LayerAPI slot`);
      }
    }
    if (members.length === 0) hits.push("anti-vacuous: no LayerAPI member found");
    if (members.filter(name => classes[name] === "read").length === 0) {
      hits.push("anti-vacuous: no read slot classified");
    }
    return hits;
  };
/** The contract has no optional/fallback slots: every member is required, so a  *  `?` is a failure (the runtime either provides it or the contract is wrong). */ const optionalMemberProblems =
  (src: string): string[] =>
    layerApiSlotsOf(parse("query/type.ts", src))
      .filter(slot => slot.node.questionToken !== undefined)
      .map(
        slot => `${slot.name}: optional LayerAPI slot (the contract is all-required)`,
      );
/** The public type module exports only the contract's own types. Internal  *  snapshot shapes live in their owner modules and are not re-exported here. */ const PUBLIC_TYPE_EXPORTS: readonly string[] =
  [
    "FilterHostRegistration",
    "LayerAPI",
    "LayerApiCapabilities",
    "LayerCommand",
    "LayerDispatchResult",
    "LayerExportFacts",
    "LayerExportSnapshot",
    "LayerFeatureData",
    "LayerReason",
    "LayerStyleSnapshot",
    "LayerView",
    "LayerViewLayer",
    "LayerViewRow",
    "LayerVisibilityCommand",
    "StyleProvenance",
    "VisibilityVerdict",
  ];
/** Names in the `export type { ... }` list of the public type module. */ const publicTypeExportsOf =
  (sf: ts.SourceFile): string[] => {
    const names: string[] = [];
    for (const statement of sf.statements) {
      if (!ts.isExportDeclaration(statement) || statement.exportClause === undefined) {
        continue;
      }
      if (!ts.isNamedExports(statement.exportClause)) continue;
      if (statement.isTypeOnly !== true) continue;
      for (const element of statement.exportClause.elements) {
        names.push(element.name.text);
      }
    }
    return names.sort();
  };
const publicTypeExportProblems = (
  src: string,
  expected: readonly string[] = PUBLIC_TYPE_EXPORTS,
): string[] => {
  const actual = publicTypeExportsOf(parse("query/type.ts", src));
  const hits: string[] = [];
  const expectedSet = new Set(expected);
  const actualSet = new Set(actual);
  for (const name of expected) {
    if (!actualSet.has(name)) {
      hits.push(`${name}: declared public type is not exported`);
    }
  }
  for (const name of actual) {
    if (!expectedSet.has(name)) {
      hits.push(`${name}: exported but not a declared public type`);
    }
  }
  if (actual.length === 0) hits.push("anti-vacuous: no public type export found");
  return hits;
};

/** Internal type shapes that must not leave through the tier barrel. §2.4 of
 *  the design: the public type module does not export internal snapshot types.
 *  `LayerExportSnapshot` is the known blocker (it stays until the pure export
 *  facts replace it); the record below flips RED when it is gone. */
const INTERNAL_TYPE_EXPORTS: readonly string[] = [
  "LayerExportSnapshot",
  "LayerInfo",
  "LayerSnapshot",
  "SnapshotPoint",
];

const KNOWN_BARREL_BLOCKERS: readonly string[] = ["LayerExportSnapshot", "LayerInfo"];

/** Every name in a named type export: `export type { ... }` blocks and the
 *  per-specifier `type X` form of a mixed export. */
const typeExportNamesOf = (sf: ts.SourceFile): string[] => {
  const names: string[] = [];
  for (const statement of sf.statements) {
    if (!ts.isExportDeclaration(statement) || !statement.exportClause) continue;
    if (!ts.isNamedExports(statement.exportClause)) continue;
    for (const element of statement.exportClause.elements) {
      if (statement.isTypeOnly || element.isTypeOnly) names.push(element.name.text);
    }
  }
  return names.sort();
};

/** Internal types re-exported from one module. A stale record is not possible
 *  here (the check is a deny list), so the anti-vacuous arm asserts the parser
 *  really saw named type exports instead.
 */
const internalTypeExportProblems = (file: string, src: string): string[] => {
  const names = typeExportNamesOf(parse(file, src));
  const hits: string[] = [];
  if (names.length === 0) {
    hits.push(`${file}: anti-vacuous - no named type export found`);
  }
  for (const name of INTERNAL_TYPE_EXPORTS) {
    if (names.includes(name)) hits.push(`${file}: internal type ${name} is exported`);
  }
  return hits;
};
/** Keys of the object literal mounted as the map's LayerAPI: the stub passes it  *  to `mountMapApi`, the controller returns it from `narrowLayerApi`. Parsed,  *  not grepped, so a comment cannot satisfy the pin. */ const mountedApiKeys =
  (src: string, mount: "stub" | "controller"): string[] => {
    const sf = parse(mount === "stub" ? "api.ts" : "controller.ts", src);
    let literal: ts.ObjectLiteralExpression | null = null;
    const visit = (node: ts.Node): void => {
      if (literal) return;
      if (
        mount === "stub" &&
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "mountMapApi"
      ) {
        const arg = node.arguments[2];
        if (arg && ts.isObjectLiteralExpression(arg)) literal = arg;
      }
      if (
        mount === "controller" &&
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === "narrowLayerApi" &&
        node.initializer &&
        ts.isArrowFunction(node.initializer)
      ) {
        let body: ts.ConciseBody = node.initializer.body;
        if (ts.isParenthesizedExpression(body)) body = body.expression;
        if (ts.isObjectLiteralExpression(body)) literal = body;
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    if (!literal) return [];
    const keys: string[] = [];
    for (const prop of (literal as ts.ObjectLiteralExpression).properties) {
      if (prop.name) keys.push(prop.name.getText(sf).replace(/^["']|["']$/g, ""));
    }
    return keys.sort();
  };
/** The interface, the stub and the controller expose the same member set: the  *  two implementations cannot drift from the contract in either direction. */ const implementationProblems =
  (
    members: readonly string[],
    stubKeys: readonly string[],
    controllerKeys: readonly string[],
  ): string[] => {
    const hits: string[] = [];
    const expected = [...members].sort();
    for (const [label, keys] of [
      ["stub", stubKeys],
      ["controller", controllerKeys],
    ] as const) {
      if (keys.length === 0) hits.push(`anti-vacuous: no ${label} member found`);
      for (const name of expected) {
        if (!keys.includes(name)) hits.push(`${label}: missing ${name}`);
      }
      for (const name of keys) {
        if (!expected.includes(name)) hits.push(`${label}: extra ${name}`);
      }
    }
    return hits;
  };
/** The one known merge blocker: `exportSnapshot` still hands out  *  `LayerExportSnapshot` (carrier `L.Layer`, canvas `HTMLCanvasElement`) until  *  the pure-data export contract lands. It is NOT an exception: the read-face  *  check still reports it, and this record flips RED when the leak is gone so  *  it cannot outlive the blocker. */ const KNOWN_MERGE_BLOCKER =
  {
    slot: "exportSnapshot",
    reason:
      "LayerExportSnapshot still exposes carrier L.Layer and canvas HTMLCanvasElement; replaced by pure LayerExportFacts + an owner-side image action",
    card: "#1776",
  } as const;
const knownBlockerViolations = (violations: readonly string[]): string[] =>
  violations.filter(hit => hit.startsWith(`${KNOWN_MERGE_BLOCKER.slot}.`));
/** Pure-data closure of every read slot. The classification decides which  *  members are checked; non-read slots are classified, not recursively read. */ const readFaceViolations =
  (
    entryFile: string,
    read: SourceReader,
    classes: Readonly<Record<string, SlotClass>> = SLOT_CLASS,
  ): string[] => {
    const ctx: CheckContext = { read, cache: new Map(), seen: new Set() };
    const sf = sourceOf(entryFile, ctx);
    if (sf === null) return [`${entryFile}: entry source is unreadable`];
    const hits: string[] = [];
    for (const slot of layerApiSlotsOf(sf)) {
      if (classes[slot.name] !== "read") continue;
      if (ts.isPropertySignature(slot.node)) {
        hits.push(...typeViolations(slot.node.type, entryFile, ctx, slot.name, "slot"));
      } else {
        hits.push(
          ...signatureViolations(
            slot.node.parameters,
            slot.node.type,
            entryFile,
            ctx,
            slot.name,
          ),
        );
      }
    }
    return hits;
  };
/** The owner-table probe replaced the public flag: these are its only  *  first-party callers. Exact set - a new caller is a reviewed change. */ const LAYER_CONTROL_CALLS =
  ["core/layer/api.ts", "control/LayerControl/ui/lifecycle.ts"] as const;
/** The real-control owner read is defined once and called only where declared.  *  A pinned caller that stopped calling (a renamed read) and a new caller (a  *  missed migration) are both reported by name. */ const layerControlCallProblems =
  (sources: ReadonlyMap<string, string>): string[] => {
    const problems: string[] = [];
    const calls = (src: string | undefined): boolean =>
      /hasLayerControl\(/.test(src ?? "");
    if (!/const hasLayerControl =/.test(sources.get("core/layer/api.ts") ?? "")) {
      problems.push("the hasLayerControl definition is missing");
    }
    const pinned: readonly string[] = [...LAYER_CONTROL_CALLS].sort();
    for (const file of pinned) {
      if (!calls(sources.get(file))) {
        problems.push(`R15 ${file}: pinned caller no longer calls hasLayerControl`);
      }
    }
    for (const [file, src] of [...sources].sort(([a], [b]) => a.localeCompare(b))) {
      if (calls(src) && !pinned.includes(file)) {
        problems.push(`R16 ${file}: new caller - add it to LAYER_CONTROL_CALLS`);
      }
    }
    return problems;
  };
export {
  INTERNAL_TYPE_EXPORTS,
  KNOWN_BARREL_BLOCKERS,
  KNOWN_MERGE_BLOCKER,
  LAYER_CONTROL_CALLS,
  PUBLIC_TYPE_EXPORTS,
  SLOT_CLASS,
  internalTypeExportProblems,
  knownBlockerViolations,
  layerApiMembers,
  layerControlCallProblems,
  implementationProblems,
  mountedApiKeys,
  optionalMemberProblems,
  publicTypeExportProblems,
  readFaceViolations,
  slotClassProblems,
};
export type { SlotClass, SourceReader };
