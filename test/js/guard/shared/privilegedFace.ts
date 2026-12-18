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
  namedTypeViolations,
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
  LayerControlMounted: "read",
  getVisibility: "read",
  layerIds: "read",
  view: "read",
  getLayer: "read",
  forEachFeature: "read",
  getLayerPanes: "read",
  getExportFacts: "read",
  getFeatureCount: "read",
  getStyle: "read",
  getFilterValue: "read",
  getFilterSlot: "read",
  getFilterModel: "read",
  setLabel: "write",
  setBorder: "write",
  setFilterDeclaration: "write",
  dataChanged: "write",
  touchLayer: "write",
  moveLayer: "write",
  dropPersisted: "write",
  dispatch: "write",
  registerFilterHost: "register",
  createCanvas: "factory",
  createLayers: "factory",
  unregisterLayer: "action",
  deleteLayer: "action",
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
    "LayerFilterCommandUnion",
    "LayerFilterSlot",
    "LayerAPI",
    "LayerApiCapabilities",
    "LayerCommand",
    "LayerDispatchResult",
    "LayerExportFacts",
    "LayerFeatureData",
    "LayerReason",
    "LayerStyleSnapshot",
    "LayerView",
    "LayerDetail",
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

/** Runtime type exports from the tier barrel, by required state.
 *  - blocked: exported today, still a runtime type, and gone by `expiresAt`;
 *  - forbidden: must never be exported again.
 *  A blocked name that is absent or pure, and a forbidden name that is
 *  exported, are both RED. Pure type exports need no row. */
type BarrelTypeRow =
  | {
      readonly kind: "blocked";
      readonly reason: string;
      readonly card: string;
      readonly expiresAt: string;
    }
  | { readonly kind: "forbidden"; readonly reason: string };

const BARREL_TYPE_EXPORTS: Readonly<Record<string, BarrelTypeRow>> = {
  LayerRecord: {
    kind: "blocked",
    reason:
      "the cross-tier registry row; a pure public projection is a separate design item (#1776)",
    card: "#1776",
    expiresAt: "v1.1",
  },
  LayerCarrier: {
    kind: "forbidden",
    reason: "internal carrier of the registry row",
  },
  LabelAwareLayer: {
    kind: "forbidden",
    reason: "internal Leaflet intersection used by the layer runtime",
  },
  ProjectedEntry: {
    kind: "forbidden",
    reason: "internal resolve row; consume the resolve seam instead",
  },
  OrderView: {
    kind: "forbidden",
    reason: "internal resolve view; the public projection is LayerView",
  },
  LayerSnapshot: {
    kind: "forbidden",
    reason: "internal point snapshot; the public face is forEachFeature",
  },
  SnapshotPoint: {
    kind: "forbidden",
    reason: "internal point snapshot row; the public face is forEachFeature",
  },
};

/** The barrel has 76 named type exports today (80 before the four row types
 *  left). A floor, not an exact count: it catches a parser that stopped seeing
 *  the file, not a normal surface change. */
const BARREL_TYPE_EXPORT_FLOOR = 70;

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

/** Runtime type exports of one barrel, against the blocked/forbidden table.
 *  `table` is injectable so the stale and expired arms are permanent REDs. */
const barrelTypeProblems = (
  file: string,
  src: string,
  read: SourceReader,
  milestones: readonly string[],
  currentMilestone: string,
  table: Readonly<Record<string, BarrelTypeRow>> = BARREL_TYPE_EXPORTS,
): string[] => {
  const problems: string[] = [];
  const sf = parse(file, src);
  for (const statement of sf.statements) {
    if (ts.isExportDeclaration(statement) && statement.exportClause === undefined) {
      problems.push(`${file}: export * is not classified; name the exports`);
    }
  }
  const names = typeExportNamesOf(sf);
  if (names.length < BARREL_TYPE_EXPORT_FLOOR) {
    problems.push(
      `${file}: anti-vacuous - only ${names.length} named type exports found`,
    );
  }
  const now = milestones.indexOf(currentMilestone);
  for (const [name, row] of Object.entries(table)) {
    if (row.reason.trim().length < 20) {
      problems.push(`${name}: reason shorter than 20 characters`);
    }
    if (row.kind === "forbidden") {
      if (names.includes(name)) {
        problems.push(`${file}: internal type ${name} is exported`);
      }
      continue;
    }
    if (!names.includes(name)) {
      problems.push(`${name}: blocked type is not exported (stale row)`);
    }
    if (!/^#\d+$/.test(row.card)) {
      problems.push(`${name}: card must be #<number>`);
    }
    const due = milestones.indexOf(row.expiresAt);
    if (due < 0) {
      problems.push(`${name}: unknown expiry milestone ${row.expiresAt}`);
    } else if (now >= 0 && due <= now) {
      problems.push(`${name}: blocked type export expired at ${row.expiresAt}`);
    }
    if (namedTypeViolations(file, name, read).length === 0) {
      problems.push(`${name}: blocked but pure; delete the row`);
    }
  }
  return problems;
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
        let arg = node.arguments[2];
        while (
          arg &&
          (ts.isSatisfiesExpression(arg) ||
            ts.isAsExpression(arg) ||
            ts.isParenthesizedExpression(arg))
        ) {
          arg = arg.expression;
        }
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
  BARREL_TYPE_EXPORTS,
  LAYER_CONTROL_CALLS,
  PUBLIC_TYPE_EXPORTS,
  SLOT_CLASS,
  barrelTypeProblems,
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
