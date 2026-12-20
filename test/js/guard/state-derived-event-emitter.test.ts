// test/js/guard/state-derived-event-emitter - state-derived layer events have
// exactly one declared emitter per event.
//
// The state-derived migration moves LAYER_FILTER_CHANGE / LAYER_VISIBILITY_INTENT_CHANGED /
// LAYER_VIEW_CHANGED / LAYER_SHOWN_CHANGED / LAYER_STYLE_CHANGE from their controls
// into core. While the migration is in flight, each event keeps an exact,
// reasoned list of files still allowed to emit it; the list only shrinks. This
// guard parses real
// production sources with the TypeScript AST (comments and subscribers never
// count) and proves each rule can fail with injected RED.
import { walkProductionTs } from "./shared/source-scan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { EVENTS } from "#core/event/index.js";

const ROOT = resolve(".");
const JS_ROOT = resolve(ROOT, "foliplus/js");
const MIN_FILES = 100;

/** The state-derived events, by EVENTS member name. */
const STATE_DERIVED = [
  "LAYER_FILTER_CHANGE",
  "LAYER_VISIBILITY_INTENT_CHANGED",
  "LAYER_VIEW_CHANGED",
  "LAYER_SHOWN_CHANGED",
  "LAYER_MEMBERSHIP_CHANGED",
  "LAYER_STYLE_CHANGE",
  "LAYER_ITEM_CONTENT_CHANGE",
  "LAYER_REMOVED",
  "LAYER_DELETED",
] as const;

type StateDerivedEvent = (typeof STATE_DERIVED)[number];

/** The event-name values as written in the EVENTS dictionary. */
const EVENT_VALUE_TO_MEMBER = new Map<string, string>(
  Object.entries(EVENTS).map(([member, value]) => [value as string, member]),
);

/** Bus/operation methods that dispatch an event. `on`/`hasListeners` are the
 *  read side and are deliberately absent. */
const EMIT_METHODS = new Set([
  "publish",
  "emit",
  "emitSettled",
  "emitSuperseding",
  "emitSupersedingSettled",
]);

const read = (rel: string): string => readFileSync(resolve(ROOT, rel), "utf8");
const relOf = (abs: string): string => relative(ROOT, abs).split("\\").join("/");
const parse = (file: string, src: string): ts.SourceFile =>
  ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

/** The EVENTS member an event argument names, or null when it is a variable
 *  or any other non-literal shape. */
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

/** Every direct emit of a state-derived event: free `publish(bus, event, ...)`
 *  and the bus/operation `emit*`/`publish` methods. */
const emitsIn = (src: string): StateDerivedEvent[] => {
  const sf = parse("Probe.ts", src);
  const found: StateDerivedEvent[] = [];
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
      if (name !== null && (STATE_DERIVED as readonly string[]).includes(name)) {
        found.push(name as StateDerivedEvent);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
};

type Permit = { file: string; reason: string };

/** Exact current emitters per event. The one owner is first; every other entry
 *  is migration debt that must disappear in the same change that moves it. */
const EMITTERS: Readonly<Record<StateDerivedEvent, readonly Permit[]>> = {
  LAYER_VIEW_CHANGED: [
    {
      file: "foliplus/js/core/layer/runtime/viewChange.ts",
      reason: "the core-owned view channel is the only writer of this event",
    },
  ],
  LAYER_FILTER_CHANGE: [
    {
      file: "foliplus/js/core/layer/runtime/filterRuntime.ts",
      reason: "the core filter runtime is the only writer for committed filter writes",
    },
    {
      file: "foliplus/js/control/HeatmapControl/render/canvas.ts",
      reason:
        "UI-local content-change repaint only (never when the core runtime already emitted for the same render); CONTENT/dataChanged ownership will absorb it",
    },
    {
      file: "foliplus/js/control/HeatmapControl/ui/control.ts",
      reason:
        "H6/H7 UI-local notification (aggregation/field selection), not a core filter write; pending a future UI-local channel",
    },
    {
      file: "foliplus/js/control/HeatmapControl/ui/field.ts",
      reason:
        "H8 UI-local notification (source selection), not a core filter write; pending a future UI-local channel",
    },
  ],
  LAYER_VISIBILITY_INTENT_CHANGED: [
    {
      file: "foliplus/js/core/layer/runtime/change.ts",
      reason: "the core-owned intent channel is the only writer of this event",
    },
  ],
  LAYER_SHOWN_CHANGED: [
    {
      file: "foliplus/js/core/layer/runtime/change.ts",
      reason: "the core change channel is the only writer of this event",
    },
  ],
  LAYER_MEMBERSHIP_CHANGED: [
    {
      file: "foliplus/js/core/layer/runtime/change.ts",
      reason: "the core change channel is the only writer of this event",
    },
  ],
  LAYER_STYLE_CHANGE: [
    {
      file: "foliplus/js/core/layer/runtime/styleCommit.ts",
      reason: "the core style funnel is the only writer of this event",
    },
  ],
  LAYER_ITEM_CONTENT_CHANGE: [
    {
      file: "foliplus/js/core/layer/runtime/contentChange.ts",
      reason: "the core-owned content channel is the only writer of this event",
    },
  ],
  LAYER_REMOVED: [
    {
      file: "foliplus/js/core/layer/runtime/presenceEvent.ts",
      reason: "the core presence funnel is the only writer of this event",
    },
  ],
  LAYER_DELETED: [
    {
      file: "foliplus/js/core/layer/runtime/presenceEvent.ts",
      reason: "the core presence funnel is the only writer of this event",
    },
  ],
};

/** Every disagreement between the observed emitters and the exact table, as
 *  report lines. Pure over the observed map so the RED controls can inject. */
const violations = (
  observed: ReadonlyMap<StateDerivedEvent, ReadonlySet<string>>,
): string[] => {
  const problems: string[] = [];
  for (const event of STATE_DERIVED) {
    const permits = EMITTERS[event];
    const files = observed.get(event) ?? new Set<string>();
    if (permits.length === 0) problems.push(`${event}: no declared emitter`);
    if (files.size === 0) problems.push(`${event}: no emitter observed`);
    const listed = new Set<string>();
    for (const permit of permits) {
      if (!permit.reason.trim()) problems.push(`${permit.file}: empty reason`);
      if (listed.has(permit.file)) {
        problems.push(`${permit.file}: duplicate entry for ${event}`);
      }
      listed.add(permit.file);
      if (!files.has(permit.file)) {
        problems.push(`${permit.file}: stale entry for ${event} (no emit remains)`);
      }
    }
    for (const file of files) {
      if (!listed.has(file)) problems.push(`${file}: undeclared ${event} emitter`);
    }
  }
  return problems;
};

/** The cheap pre-filter derives from the same list the AST count uses: a new
 *  state-derived event cannot be scanned by name and skipped by the filter. */
const CANDIDATE_EVENT = new RegExp(
  STATE_DERIVED.map(name => `${name}|${EVENTS[name]}`).join("|"),
);

const OBSERVED = (): Map<StateDerivedEvent, Set<string>> => {
  const observed = new Map<StateDerivedEvent, Set<string>>();
  for (const abs of walkProductionTs(JS_ROOT)) {
    const file = relOf(abs);
    const src = read(file);
    // Cheap pre-filter only: most files cannot name a state-derived event, and parsing
    // every production file with the AST is the expensive part. The AST below
    // stays the authority for what counts as an emit.
    if (!CANDIDATE_EVENT.test(src)) continue;
    for (const event of emitsIn(src)) {
      const files = observed.get(event) ?? new Set<string>();
      files.add(file);
      observed.set(event, files);
    }
  }
  return observed;
};

describe("state-derived event emitter", () => {
  const production = OBSERVED();

  it("really scans the production tree", () => {
    const files = walkProductionTs(JS_ROOT).map(relOf);
    expect(files.length).toBeGreaterThan(MIN_FILES);
    expect(files).toContain("foliplus/js/core/event/const.ts");
    expect(files).toContain("foliplus/js/core/layer/runtime/viewChange.ts");
  });

  it("keeps one declared emitter set per state-derived event", () => {
    // Non-vacuity: the AST scan found every event before the exact compare.
    for (const event of STATE_DERIVED) {
      expect(production.get(event)?.size).toBeGreaterThan(0);
    }
    expect(violations(production)).toEqual([]);
  });

  it("RED: a second raw emit of the core-owned view event is detected", () => {
    const rogue = [
      'import { EVENTS, publish } from "#core/event/index.js";',
      "const bus = {} as never;",
      "publish(bus, EVENTS.LAYER_VIEW_CHANGED, { version: 1, changes: [] });",
    ].join("\n");
    expect(emitsIn(rogue)).toEqual(["LAYER_VIEW_CHANGED"]);
    const observed = new Map<StateDerivedEvent, Set<string>>(
      [...production].map(([event, files]) => [event, new Set(files)]),
    );
    observed.get("LAYER_VIEW_CHANGED")?.add("Probe.ts");
    expect(violations(observed)).toContain(
      "Probe.ts: undeclared LAYER_VIEW_CHANGED emitter",
    );
  });

  it("RED: a second raw content emitter is detected", () => {
    const rogue = [
      'import { EVENTS, publish } from "#core/event/index.js";',
      "const bus = {} as never;",
      "publish(bus, EVENTS.LAYER_ITEM_CONTENT_CHANGE, { id: 'a' });",
    ].join("\n");
    expect(emitsIn(rogue)).toEqual(["LAYER_ITEM_CONTENT_CHANGE"]);
    const observed = new Map<StateDerivedEvent, Set<string>>(
      [...production].map(([event, files]) => [event, new Set(files)]),
    );
    observed.get("LAYER_ITEM_CONTENT_CHANGE")?.add("Probe.ts");
    expect(violations(observed)).toContain(
      "Probe.ts: undeclared LAYER_ITEM_CONTENT_CHANGE emitter",
    );
  });

  it("RED: a stale permit is detected when the last emit moves", () => {
    const observed = new Map<StateDerivedEvent, Set<string>>();
    for (const event of STATE_DERIVED) {
      observed.set(event, new Set(EMITTERS[event].map(permit => permit.file)));
    }
    observed.get("LAYER_VISIBILITY_INTENT_CHANGED")?.clear();
    expect(violations(observed)).toContain(
      "foliplus/js/core/layer/runtime/change.ts: stale entry for LAYER_VISIBILITY_INTENT_CHANGED (no emit remains)",
    );
  });

  it("RED: a second raw emit of the core-owned style event is detected", () => {
    const rogue = [
      'import { EVENTS, publish } from "#core/event/index.js";',
      "const bus = {} as never;",
      'publish(bus, EVENTS.LAYER_STYLE_CHANGE, { id: "L1" }, { kind: "intent", via: "panel" });',
    ].join("\n");
    expect(emitsIn(rogue)).toEqual(["LAYER_STYLE_CHANGE"]);
    const observed = new Map<StateDerivedEvent, Set<string>>(
      [...production].map(([event, files]) => [event, new Set(files)]),
    );
    observed.get("LAYER_STYLE_CHANGE")?.add("Probe.ts");
    expect(violations(observed)).toContain(
      "Probe.ts: undeclared LAYER_STYLE_CHANGE emitter",
    );
  });

  it("RED: a stale style permit is detected when the core emit is deleted", () => {
    const observed = new Map<StateDerivedEvent, Set<string>>();
    for (const event of STATE_DERIVED) {
      observed.set(event, new Set(EMITTERS[event].map(permit => permit.file)));
    }
    observed.get("LAYER_STYLE_CHANGE")?.clear();
    expect(violations(observed)).toContain(
      "foliplus/js/core/layer/runtime/styleCommit.ts: stale entry for LAYER_STYLE_CHANGE (no emit remains)",
    );
  });

  it("does not count subscribers or comments as emitters", () => {
    const source = [
      "// publish(bus, EVENTS.LAYER_SHOWN_CHANGED, { id, kind });",
      "bus.on(EVENTS.LAYER_SHOWN_CHANGED, handler);",
      "bus.hasListeners(EVENTS.LAYER_VIEW_CHANGED);",
    ].join("\n");
    expect(emitsIn(source)).toEqual([]);
  });
});
