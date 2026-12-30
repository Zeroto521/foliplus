// test/js/guard/kit/eventMatrix — the one event declaration table.
//
// Every event in the EVENTS dictionary is declared here once: its authority
// (derived from EVENT_POLICY, never hand-written), its single commit entry,
// its channel, its exact permitted raw emitters, the origins it may carry and
// the guard that verifies the row. The three event guards consume this table
// instead of each keeping its own list, so a new event cannot be added to the
// dictionary without also being declared (a missing row is a guard failure),
// and a declaration cannot drift from the production observation (a stale or
// undeclared emitter is a guard failure).
//
// This file is data + a shared emit scan; the validation (which emitter is a
// real emit, which row is stale) stays in the consuming guards so the AST/RED
// mechanisms are not duplicated.
import { sourceFile } from "./ast.js";
import { walkProductionTs } from "./sourceScan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import ts from "typescript";
import { EVENTS, EVENT_ORIGIN, EVENT_POLICY } from "#core/event/index.js";
import type { EventOrigin } from "#core/event/index.js";

export type EventMatrixAuthority = "core" | "component";

export interface EventDeclaration {
  /** The EVENTS member name (the dictionary key, not the wire string). */
  readonly member: string;
  /** The one commit/producer entry: repo-relative file + symbol. */
  readonly entry: { readonly file: string; readonly symbol: string };
  /** The named channel/capability, for report lines. */
  readonly channel: string;
  /** Exact permitted raw emitters (owner first; reasoned debt after). */
  readonly emitters: readonly { readonly file: string; readonly reason: string }[];
  /** Origins this fact may carry (a core channel's projection, a panel write). */
  readonly origins: readonly EventOrigin[];
  /** Payload keys only the authority may construct (synthetic delta). */
  readonly payloadKeys?: readonly string[];
  /** The existing guard/test that verifies this row. */
  readonly verifier: string;
}

export interface EventMatrixRow extends EventDeclaration {
  readonly authority: EventMatrixAuthority;
}

const ROOT = resolve(".");
const relOf = (abs: string): string => relative(ROOT, abs).split("\\").join("/");
const read = (rel: string): string => readFileSync(resolve(ROOT, rel), "utf8");

const CORE_RUNTIME = "foliplus/js/core/layer/runtime";
const LAYER_CONTROL = "foliplus/js/control/LayerControl";
const HEATMAP = "foliplus/js/control/HeatmapControl";

/** The declaration table. `authority` is intentionally absent: it is derived
 *  from EVENT_POLICY below so the table and the policy cannot drift. */
const DECLARATIONS: readonly EventDeclaration[] = [
  {
    member: "LAYER_SHOWN_CHANGED",
    entry: { file: `${CORE_RUNTIME}/change.ts`, symbol: "announce" },
    channel: "change (shown face)",
    emitters: [
      {
        file: `${CORE_RUNTIME}/change.ts`,
        reason: "the core change channel is the only writer of the shown face",
      },
    ],
    origins: [EVENT_ORIGIN.PROGRAMMATIC],
    verifier: "state-derived-event-emitter",
  },
  {
    member: "LAYER_MEMBERSHIP_CHANGED",
    entry: { file: `${CORE_RUNTIME}/change.ts`, symbol: "announceMembership" },
    channel: "change (registry membership)",
    emitters: [
      {
        file: `${CORE_RUNTIME}/change.ts`,
        reason: "the core change channel is the only writer of registry membership",
      },
    ],
    origins: [EVENT_ORIGIN.TEARDOWN],
    verifier: "state-derived-event-emitter",
  },
  {
    member: "LAYER_VISIBILITY_INTENT_CHANGED",
    entry: { file: `${CORE_RUNTIME}/change.ts`, symbol: "publishIntent" },
    channel: "change (user intent)",
    emitters: [
      {
        file: `${CORE_RUNTIME}/change.ts`,
        reason: "the core change channel is the only writer of the user intent",
      },
    ],
    origins: [EVENT_ORIGIN.PROGRAMMATIC],
    verifier: "state-derived-event-emitter",
  },
  {
    member: "LAYER_RETIRED",
    entry: { file: `${CORE_RUNTIME}/presenceEvent.ts`, symbol: "announceLayerRetired" },
    channel: "presence (retire)",
    emitters: [
      {
        file: `${CORE_RUNTIME}/presenceEvent.ts`,
        reason: "the core presence funnel is the only writer of retirement",
      },
    ],
    origins: [EVENT_ORIGIN.TEARDOWN],
    verifier: "state-derived-event-emitter",
  },
  {
    member: "LAYER_DELETED",
    entry: { file: `${CORE_RUNTIME}/presenceEvent.ts`, symbol: "announceLayerDeleted" },
    channel: "presence (delete)",
    emitters: [
      {
        file: `${CORE_RUNTIME}/presenceEvent.ts`,
        reason:
          "the core presence funnel is the only writer of component-owned deletes",
      },
    ],
    origins: [EVENT_ORIGIN.TEARDOWN],
    verifier: "state-derived-event-emitter",
  },
  {
    member: "MODE_CHANGED",
    entry: { file: "foliplus/js/core/lifecycle/mode.ts", symbol: "setMode" },
    channel: "mode",
    emitters: [
      {
        file: "foliplus/js/core/lifecycle/mode.ts",
        reason: "the core mode registry is the only writer of mode changes",
      },
    ],
    origins: [EVENT_ORIGIN.PANEL],
    verifier: "state-derived-event-emitter",
  },
  {
    member: "EXPORT_STARTED",
    entry: { file: "foliplus/js/control/ExportControl/session.ts", symbol: "produce" },
    channel: "export capability",
    emitters: [
      {
        file: "foliplus/js/control/ExportControl/session.ts",
        reason: "the ExportControl owner capability is the only writer",
      },
    ],
    origins: [EVENT_ORIGIN.PROGRAMMATIC],
    verifier: "event-producer-boundary",
  },
  {
    member: "EXPORT_FINISHED",
    entry: { file: "foliplus/js/control/ExportControl/session.ts", symbol: "produce" },
    channel: "export capability",
    emitters: [
      {
        file: "foliplus/js/control/ExportControl/session.ts",
        reason: "the ExportControl owner capability is the only writer",
      },
    ],
    origins: [EVENT_ORIGIN.PROGRAMMATIC],
    verifier: "event-producer-boundary",
  },
  {
    member: "LAYER_CONTENT_CHANGED",
    entry: { file: `${CORE_RUNTIME}/contentChange.ts`, symbol: "process" },
    channel: "content",
    emitters: [
      {
        file: `${CORE_RUNTIME}/contentChange.ts`,
        reason: "the core content channel is the only writer",
      },
    ],
    origins: [EVENT_ORIGIN.PROGRAMMATIC],
    verifier: "state-derived-event-emitter",
  },
  {
    member: "LAYER_STYLE_CHANGED",
    entry: { file: `${CORE_RUNTIME}/styleCommit.ts`, symbol: "announceStyleChange" },
    channel: "style",
    emitters: [
      {
        file: `${CORE_RUNTIME}/styleCommit.ts`,
        reason: "the core style funnel is the only writer",
      },
    ],
    origins: [EVENT_ORIGIN.PANEL, EVENT_ORIGIN.PROGRAMMATIC],
    verifier: "state-derived-event-emitter",
  },
  {
    member: "CONTROL_ATTACHED",
    entry: { file: "foliplus/js/BaseControl.ts", symbol: "onAdd" },
    channel: "lifecycle",
    emitters: [
      {
        file: "foliplus/js/BaseControl.ts",
        reason:
          "the base control lifecycle is the only writer (origin-exempt broadcast)",
      },
    ],
    origins: [],
    verifier: "state-derived-event-emitter",
  },
  {
    member: "LAYER_VIEW_CHANGED",
    entry: { file: `${CORE_RUNTIME}/viewChange.ts`, symbol: "publish" },
    channel: "view",
    emitters: [
      {
        file: `${CORE_RUNTIME}/viewChange.ts`,
        reason: "the core view channel is the only writer",
      },
    ],
    origins: [EVENT_ORIGIN.PROGRAMMATIC],
    payloadKeys: ["version", "changes"],
    verifier: "state-derived-event-emitter",
  },
  {
    member: "CONTROL_OVERLAY_CLEAR",
    entry: { file: `${LAYER_CONTROL}/ui/teardown.ts`, symbol: "produce" },
    channel: "overlay capability",
    emitters: [
      {
        file: `${LAYER_CONTROL}/ui/teardown.ts`,
        reason:
          "the LayerControl overlay owner capability is the only writer (teardown)",
      },
    ],
    origins: [EVENT_ORIGIN.PROGRAMMATIC],
    verifier: "event-producer-boundary",
  },
  {
    member: "LAYER_FILTER_CHANGED",
    entry: { file: `${CORE_RUNTIME}/filterRuntime.ts`, symbol: "flushChanges" },
    channel: "filter",
    emitters: [
      {
        file: `${CORE_RUNTIME}/filterRuntime.ts`,
        reason:
          "the core filter runtime is the only writer for committed filter writes",
      },
      {
        file: `${HEATMAP}/render/canvas.ts`,
        reason:
          "UI-local content-change repaint only (never when the core runtime already emitted for the same render); CONTENT/notifyDataChanged ownership will absorb it",
      },
      {
        file: `${HEATMAP}/ui/control.ts`,
        reason:
          "UI-local notification (aggregation/field selection), not a core filter write; pending a future UI-local channel",
      },
      {
        file: `${HEATMAP}/ui/field.ts`,
        reason:
          "UI-local notification (source selection), not a core filter write; pending a future UI-local channel",
      },
    ],
    origins: [EVENT_ORIGIN.PROGRAMMATIC, EVENT_ORIGIN.PANEL],
    verifier: "state-derived-event-emitter",
  },
];

/** Derive the authority of each declared event from EVENT_POLICY (core-owned
 *  events have a static policy; component-owned events are claimed by their
 *  owner). The derivation is the single source: the table never spells it. */
const authorityOf = (member: string): EventMatrixAuthority =>
  Object.hasOwn(EVENT_POLICY, EVENTS[member as keyof typeof EVENTS])
    ? "core"
    : "component";

/** The full matrix: declarations + derived authority. */
export const EVENT_MATRIX: readonly EventMatrixRow[] = DECLARATIONS.map(row => ({
  ...row,
  authority: authorityOf(row.member),
}));

/** Every event that has a static core policy (core-owned), by member name. */
export const CORE_EVENT_MEMBERS: readonly string[] = Object.entries(EVENTS)
  .filter(([member]) =>
    Object.hasOwn(EVENT_POLICY, EVENTS[member as keyof typeof EVENTS]),
  )
  .map(([member]) => member);

/** Every component-owned event (claimed by an owner), by member name. */
export const COMPONENT_EVENT_MEMBERS: readonly string[] = Object.entries(EVENTS)
  .filter(
    ([member]) => !Object.hasOwn(EVENT_POLICY, EVENTS[member as keyof typeof EVENTS]),
  )
  .map(([member]) => member);

/** Disagreements between the matrix rows and the EVENTS dictionary: a member
 *  with no row (missing), a row for a member EVENTS does not name (ghost) and
 *  a duplicated row. Every one of these is a guard failure. */
export const matrixCoverageProblems = (rows: readonly EventDeclaration[]): string[] => {
  const problems: string[] = [];
  const members = Object.keys(EVENTS);
  const declared = new Map<string, number>();
  for (const row of rows) {
    declared.set(row.member, (declared.get(row.member) ?? 0) + 1);
  }
  for (const member of members) {
    if (!declared.has(member)) problems.push(`${member}: matrix row missing`);
  }
  for (const [member, count] of declared) {
    if (!members.includes(member))
      problems.push(`${member}: matrix row is not an EVENTS member`);
    if (count > 1) problems.push(`${member}: matrix row duplicated ${count} times`);
  }
  return problems;
};

/** The bus/operation methods that dispatch an event. `on`/`hasListeners` are
 *  the read side and are deliberately absent; `produce` is the owner
 *  capability's write surface. */
const EMIT_METHODS = new Set([
  "publish",
  "emit",
  "emitSettled",
  "emitSuperseding",
  "emitSupersedingSettled",
  "produce",
]);

const EVENT_VALUE_TO_MEMBER = new Map<string, string>(
  Object.entries(EVENTS).map(([member, value]) => [value, member]),
);

/** The EVENTS member an event argument names, or null for any other shape. */
const eventOf = (arg: ts.Expression | undefined): string | null => {
  if (!arg) return null;
  if (
    ts.isPropertyAccessExpression(arg) &&
    ts.isIdentifier(arg.expression) &&
    arg.expression.text === "EVENTS"
  ) {
    return arg.name.text;
  }
  if (ts.isStringLiteral(arg)) return EVENT_VALUE_TO_MEMBER.get(arg.text) ?? null;
  return null;
};

/** Every direct emit of an event in one source: free `publish(bus, event, …)`
 *  and the bus/operation/producer `emit*`/`publish`/`produce` methods. */
const emitsIn = (src: string): string[] => {
  const sf = sourceFile("Probe.ts", src);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      let event: ts.Expression | undefined;
      if (ts.isIdentifier(callee) && callee.text === "publish") {
        event = node.arguments[1];
      } else if (
        ts.isPropertyAccessExpression(callee) &&
        EMIT_METHODS.has(callee.name.text)
      ) {
        event = node.arguments[0];
      }
      const name = eventOf(event);
      if (name !== null) found.push(name);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
};

/** The cheap pre-filter: a file that cannot name an event is skipped before
 *  the AST runs. Wire strings are included so a string-literal emit is not
 *  skipped; the AST remains the authority for what counts as an emit. */
const CANDIDATE_EVENT = /EVENTS\.|foliplus:[a-z-]+:/;

/** Scan every production file and return the real emits per event:
 *  member -> set of repo-relative files that dispatch it. */
export const collectEventEmits = (): Map<string, Set<string>> => {
  const observed = new Map<string, Set<string>>();
  for (const abs of walkProductionTs(resolve(ROOT, "foliplus/js"))) {
    const file = relOf(abs);
    const src = read(file);
    if (!CANDIDATE_EVENT.test(src)) continue;
    for (const member of emitsIn(src)) {
      const files = observed.get(member) ?? new Set<string>();
      files.add(file);
      observed.set(member, files);
    }
  }
  return observed;
};
