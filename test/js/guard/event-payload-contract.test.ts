// test/js/guard/event-payload-contract - the event dictionary, the payload map
// and the policy table name exactly the same events.
//
// `EVENTS` (core/event/const.ts) is the runtime dictionary, `EventPayloadMap`
// (core/event/type.ts) is the typed payload contract and `EVENT_POLICY` is the
// static exception policy for core-owned events. Component-owned events have no
// static policy: their owner claims them with a policy at registration. The bus
// only constrains `K extends keyof EventPayloadMap`, so an event added to EVENTS
// without a payload arm still compiles and simply cannot be subscribed to with
// its payload type. This guard parses the real sources with the TypeScript AST
// and the injected controls below prove a mismatch is actually reported.
import { sourceFile } from "./kit/ast.js";
import {
  EVENT_MATRIX,
  type EventDeclaration,
  collectEventEmits,
  matrixCoverageProblems,
} from "./kit/eventMatrix.js";
import { walkProductionTs } from "./kit/sourceScan.js";
import { codeOnly } from "./kit/vocabularyScan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { EVENTS } from "#core/event/index.js";
import { LAYER_API_CAPABILITIES } from "#core/layer/index.js";

const ROOT = resolve(".");
const CONST = "foliplus/js/core/event/const.ts";
const TYPE = "foliplus/js/core/event/type.ts";
const MIN_EVENTS = 10;

const read = (rel: string): string => readFileSync(resolve(ROOT, rel), "utf8");
/** LF-normalized source: the checkout may carry CRLF, the injected controls
 *  below match on \n only, and line endings are irrelevant to the AST. */
const lf = (src: string): string => src.replace(/\r\n/g, "\n");
const parse = (file: string, src: string): ts.SourceFile => sourceFile(file, src);

/** The member name of a computed `[EVENTS.X]` key, or null for any other shape. */
const eventRefOf = (name: ts.PropertyName | undefined): string | null => {
  if (!name || !ts.isComputedPropertyName(name)) return null;
  const expr = name.expression;
  return ts.isPropertyAccessExpression(expr) &&
    ts.isIdentifier(expr.expression) &&
    expr.expression.text === "EVENTS"
    ? expr.name.text
    : null;
};

/** Strip the type-only wrappers a const assertion adds (as const, satisfies). */
const unwrap = (expr: ts.Expression): ts.Expression => {
  let node = expr;
  while (
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isParenthesizedExpression(node)
  ) {
    node = node.expression;
  }
  return node;
};

/** The EVENTS dictionary: member name -> declared event-name string. */
const eventDictionary = (src: string): Map<string, string> => {
  const out = new Map<string, string>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "EVENTS" &&
      node.initializer
    ) {
      const init = unwrap(node.initializer);
      if (ts.isObjectLiteralExpression(init)) {
        for (const prop of init.properties) {
          if (
            ts.isPropertyAssignment(prop) &&
            ts.isIdentifier(prop.name) &&
            ts.isStringLiteral(prop.initializer)
          ) {
            out.set(prop.name.text, prop.initializer.text);
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(CONST, src));
  return out;
};

/** The `[EVENTS.X]` references of one named interface. */
const interfaceRefs = (src: string, name: string): string[] => {
  const refs: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === name) {
      for (const member of node.members) {
        const ref = eventRefOf(member.name);
        if (ref !== null) refs.push(ref);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(TYPE, src));
  return refs.sort();
};

/** The `[EVENTS.X]` references of one named variable's object literal. */
const objectRefs = (src: string, name: string): string[] => {
  const refs: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === name &&
      node.initializer
    ) {
      const init = unwrap(node.initializer);
      if (ts.isObjectLiteralExpression(init)) {
        for (const prop of init.properties) {
          const ref = eventRefOf(prop.name);
          if (ref !== null) refs.push(ref);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(CONST, src));
  return refs.sort();
};

/** Every disagreement between the three declarations, as report lines. Pure over
 *  the two sources so the controls can inject a broken copy. */
const violations = (constSrc: string, typeSrc: string): string[] => {
  const problems: string[] = [];
  const dictionary = [...eventDictionary(constSrc).keys()].sort();
  const payloads = interfaceRefs(typeSrc, "EventPayloadMap");
  const policies = objectRefs(constSrc, "EVENT_POLICY");
  const voidFlags = objectRefs(constSrc, "VOID_EVENT_FLAGS");

  // Non-vacuity: an empty or tiny parse must not pass as "no disagreement".
  if (dictionary.length < MIN_EVENTS) {
    problems.push(`only ${dictionary.length} events parsed from EVENTS`);
  }
  if (payloads.length === 0) problems.push("no EventPayloadMap arms parsed");
  if (policies.length === 0) problems.push("no EVENT_POLICY entries parsed");
  if (voidFlags.length === 0) problems.push("no VOID_EVENT_FLAGS entries parsed");

  for (const event of dictionary) {
    if (!payloads.includes(event)) {
      problems.push(`EVENTS.${event} has no EventPayloadMap arm`);
    }
  }
  for (const event of payloads) {
    if (!dictionary.includes(event)) {
      problems.push(`EventPayloadMap.${event} is not an EVENTS member`);
    }
  }
  for (const event of policies) {
    if (!dictionary.includes(event)) {
      problems.push(`EVENT_POLICY.${event} is not an EVENTS member`);
    }
  }
  for (const event of voidFlags) {
    if (!dictionary.includes(event)) {
      problems.push(`VOID_EVENT_FLAGS.${event} is not an EVENTS member`);
    }
  }
  return problems;
};

describe("event payload contract", () => {
  it("parses the real dictionary and agrees with the runtime object", () => {
    const parsed = eventDictionary(read(CONST));
    // The runtime import is the same file, so this only proves the parser read
    // the dictionary correctly - which is what makes the type-side comparison
    // below trustworthy.
    expect([...parsed.keys()].sort()).toEqual(Object.keys(EVENTS).sort());
    expect([...parsed.values()].sort()).toEqual(
      (Object.values(EVENTS) as string[]).sort(),
    );
    expect(parsed.size).toBeGreaterThanOrEqual(MIN_EVENTS);
  });

  it("declares one payload arm per event and a core-only policy subset", () => {
    expect(violations(read(CONST), read(TYPE))).toEqual([]);
  });

  it("draws the capability whitelist from the dictionary", () => {
    const names = Object.values(EVENTS) as string[];
    expect(LAYER_API_CAPABILITIES.events.length).toBe(8);
    expect(
      LAYER_API_CAPABILITIES.events.filter(event => !names.includes(event)),
    ).toEqual([]);
  });

  it("turns RED on an event added without its payload arm", () => {
    const source = lf(read(CONST));
    const injected = source.replace(
      '  LAYER_FILTER_CHANGED: "foliplus:layer:filter-changed",\n} as const;',
      '  LAYER_FILTER_CHANGED: "foliplus:layer:filter-changed",\n  PROBE_EVENT: "foliplus:probe:probe",\n} as const;',
    );
    expect(injected).not.toBe(source);
    expect(violations(injected, lf(read(TYPE)))).toContain(
      "EVENTS.PROBE_EVENT has no EventPayloadMap arm",
    );
    expect(violations(injected, read(TYPE))).toContain(
      "EVENTS.PROBE_EVENT has no EventPayloadMap arm",
    );
  });

  it("turns RED on a payload arm for an event the dictionary does not have", () => {
    const source = lf(read(TYPE));
    const injected = source.replace(
      "  [EVENTS.LAYER_SHOWN_CHANGED]: LayerMapPresencePayload;\n",
      "  [EVENTS.LAYER_SHOWN_CHANGED]: LayerMapPresencePayload;\n  [EVENTS.PROBE_EVENT]: unknown;\n",
    );
    expect(injected).not.toBe(source);
    expect(violations(lf(read(CONST)), injected)).toContain(
      "EventPayloadMap.PROBE_EVENT is not an EVENTS member",
    );
  });

  it("turns RED on a dropped payload arm or policy entry", () => {
    const source = lf(read(TYPE));
    const droppedPayload = source.replace(
      "  [EVENTS.LAYER_SHOWN_CHANGED]: LayerMapPresencePayload;\n",
      "",
    );
    expect(droppedPayload).not.toBe(source);
    expect(violations(lf(read(CONST)), droppedPayload)).toContain(
      "EVENTS.LAYER_SHOWN_CHANGED has no EventPayloadMap arm",
    );
    const constSource = lf(read(CONST));
    const roguePolicy = constSource.replace(
      "  [EVENTS.MODE_CHANGED]: { kind: EVENT_POLICY_KIND.NOTIFICATION },\n",
      "  [EVENTS.MODE_CHANGED]: { kind: EVENT_POLICY_KIND.NOTIFICATION },\n  [EVENTS.PROBE_EVENT]: { kind: EVENT_POLICY_KIND.TERMINAL },\n",
    );
    expect(roguePolicy).not.toBe(constSource);
    expect(violations(roguePolicy, lf(read(TYPE)))).toContain(
      "EVENT_POLICY.PROBE_EVENT is not an EVENTS member",
    );
  });

  it("turns RED when the VOID_EVENT_FLAGS table is emptied (anti-vacuity)", () => {
    // The anti-vacuity guard must have teeth: emptying the only void-flag row
    // would silently drop the "void payload" contract, so it must be reported
    // rather than passing as "no disagreement".
    const source = lf(read(CONST));
    const injected = source.replace("  [EVENTS.CONTROL_OVERLAY_CLEAR]: true,\n", "");
    expect(injected).not.toBe(source);
    expect(violations(injected, lf(read(TYPE)))).toContain(
      "no VOID_EVENT_FLAGS entries parsed",
    );
  });

  it("the compile-time closure formula has teeth (type-level RED)", () => {
    type EventName = (typeof EVENTS)[keyof typeof EVENTS];
    type Closed<M> = Exclude<EventName, keyof M> extends never ? true : never;
    type NoExtras<M> = Exclude<keyof M, EventName> extends never ? true : never;
    const isClosed: Closed<Record<EventName, unknown>> = true;
    expect(isClosed).toBe(true);
    // @ts-expect-error - a map missing one event is not closed
    const isMissing: Closed<
      Omit<Record<EventName, unknown>, (typeof EVENTS)["LAYER_SHOWN_CHANGED"]>
    > = true;
    expect(isMissing).toBe(true);
    // @ts-expect-error - a map with a key EVENTS does not name is not closed
    const extra: NoExtras<Record<EventName, unknown> & { "foliplus:probe": unknown }> =
      true;
    expect(extra).toBe(true);
  });

  it("does not pass vacuously on empty sources", () => {
    expect(violations("", "")).not.toEqual([]);
  });
});

/** Both closure assertions are still applied in the dictionary module:
 *  the teeth test proves the formula, this proves the formula is used. */
const closureProblems = (source: string): string[] => {
  const code = codeOnly(source).replace(/\s+/g, " ");
  const problems: string[] = [];
  if (
    !/const EVERY_EVENT_HAS_PAYLOAD: Exclude<EventName, keyof EventPayloadMap> extends never \? true : never = true;/.test(
      code,
    )
  ) {
    problems.push("every event has a payload assertion is missing");
  }
  if (
    !/const EVERY_PAYLOAD_IS_AN_EVENT: Exclude<keyof EventPayloadMap, EventName> extends never \? true : never = true;/.test(
      code,
    )
  ) {
    problems.push("every payload is an event assertion is missing");
  }
  if (!/void EVERY_EVENT_HAS_PAYLOAD;/.test(code)) {
    problems.push("first assertion is not kept alive");
  }
  if (!/void EVERY_PAYLOAD_IS_AN_EVENT;/.test(code)) {
    problems.push("second assertion is not kept alive");
  }
  return problems;
};

it("applies both closure assertions in the dictionary module", () => {
  expect(closureProblems(read(CONST))).toEqual([]);
});

it("turns RED when an assertion is deleted or unkept", () => {
  const source = read(CONST);
  const withoutPayload = source.replace(/const EVERY_EVENT_HAS_PAYLOAD[^;]*;/, "");
  expect(withoutPayload).not.toBe(source);
  expect(closureProblems(withoutPayload)).toContain(
    "every event has a payload assertion is missing",
  );
  const unkept = source.replace("void EVERY_PAYLOAD_IS_AN_EVENT;", "");
  expect(unkept).not.toBe(source);
  expect(closureProblems(unkept)).toContain("second assertion is not kept alive");
});

it("is not satisfied by the formula quoted in a comment", () => {
  const source = read(CONST);
  const quoted = source.replace(
    /const EVERY_EVENT_HAS_PAYLOAD[^;]*;/,
    "// const EVERY_EVENT_HAS_PAYLOAD: Exclude<EventName, keyof EventPayloadMap> extends never ? true : never = true;",
  );
  expect(quoted).not.toBe(source);
  expect(closureProblems(quoted)).toContain(
    "every event has a payload assertion is missing",
  );
});

/** Every EVENTS key has at least one real emitter, and every declared matrix
 *  emitter is a real emit. The old whole-file `EVENTS.X` text scan counted the
 *  payload arms and the subscriptions too, so a never-emitted event still
 *  "had a publisher"; the matrix + AST emit scan below is the empirical check. */
const deadEventProblems = (
  keys: readonly string[],
  observed: ReadonlyMap<string, ReadonlySet<string>>,
): string[] => {
  const problems: string[] = [];
  for (const key of keys) {
    const files = observed.get(key);
    if (!files || files.size === 0) {
      problems.push(`${key}: event has no real emitter`);
    }
  }
  return problems;
};

const staleEmitterProblems = (
  rows: readonly EventDeclaration[],
  observed: ReadonlyMap<string, ReadonlySet<string>>,
): string[] => {
  const problems: string[] = [];
  for (const row of rows) {
    for (const emit of row.emitters) {
      if (!observed.get(row.member)?.has(emit.file)) {
        problems.push(`${emit.file}: stale ${row.member} emitter (no emit remains)`);
      }
    }
  }
  return problems;
};

const staleEntryProblems = (rows: readonly EventDeclaration[]): string[] => {
  const problems: string[] = [];
  for (const row of rows) {
    if (!new RegExp(`\\b${row.entry.symbol}\\b`).test(read(row.entry.file))) {
      problems.push(`${row.entry.file}: entry symbol ${row.entry.symbol} not found`);
    }
    const verifier = `test/js/guard/${row.verifier}.test.ts`;
    // The verifier consumes the one matrix (which names the event), so a row
    // cannot point at a guard that does not read its declaration.
    if (!/\beventMatrix\b/.test(read(verifier))) {
      problems.push(`${verifier}: does not consume the event matrix`);
    }
  }
  return problems;
};

/** The repo-relative path of an absolute production path (forward slashes,
 *  matching the matrix's `entry.file` spelling). */
const relOf = (abs: string): string => relative(ROOT, abs).split("\\").join("/");

/** The literal property name of an object-literal element, or null for a
 *  spread or a computed key (a `[EVENTS.X]` name is not a literal payload key). */
const literalKeyOf = (prop: ts.ObjectLiteralElementLike): string | null => {
  const name = prop.name;
  if (!name) return null;
  if (ts.isIdentifier(name)) return name.text;
  if (ts.isStringLiteral(name)) return name.text;
  return null;
};

/** Every object literal in one source whose property names include every one
 *  of `keys`. Shorthand (`{ version }`) and string-literal (`{ "version": x }`)
 *  names both count; a computed key never names a payload key. */
const objectsWithKeys = (
  file: string,
  src: string,
  keys: ReadonlySet<string>,
): readonly { readonly line: number }[] => {
  const hits: { line: number }[] = [];
  const sf = parse(file, src);
  const visit = (node: ts.Node): void => {
    if (ts.isObjectLiteralExpression(node)) {
      const names = new Set<string>();
      for (const prop of node.properties) {
        const key = literalKeyOf(prop);
        if (key !== null) names.add(key);
      }
      if ([...keys].every(key => names.has(key))) {
        hits.push({
          line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
};

/** The RED axis for a declared `payloadKeys`: every object literal carrying the
 *  payload-identity keys must be built by the row's authority file. A payload
 *  identity constructed elsewhere is a divergent object the authority does not
 *  own, and a row whose authority no longer builds it is a stale declaration.
 *  Pure over the file list + read so the controls can inject a rogue build.
 *  Fail-closed: a declaration without the authority build is always reported. */
const payloadSiteProblems = (
  rows: readonly EventDeclaration[],
  files: readonly string[],
  readFile: (rel: string) => string,
): string[] => {
  const problems: string[] = [];
  for (const row of rows) {
    if (!row.payloadKeys) continue;
    if (row.payloadKeys.length === 0) {
      problems.push(`${row.member}: payloadKeys is empty (vacuity)`);
      continue;
    }
    const keys = new Set(row.payloadKeys);
    const spelled = row.payloadKeys.map(key => `\\b${key}\\b`);
    let authorityBuilds = 0;
    for (const file of files) {
      const src = lf(readFile(file));
      // Cheap pre-filter: a file that does not spell every identity key cannot
      // carry the object; the AST below stays the authority for the real check.
      if (!spelled.every(pattern => new RegExp(pattern).test(src))) continue;
      for (const hit of objectsWithKeys(file, src, keys)) {
        if (file === row.entry.file) authorityBuilds++;
        else {
          problems.push(
            `${file}:${hit.line}: ${row.member} payloadKeys object outside authority`,
          );
        }
      }
    }
    if (authorityBuilds === 0) {
      problems.push(
        `${row.member}: authority ${row.entry.file} builds no ${row.payloadKeys.join("/")} payload object (stale payloadKeys)`,
      );
    }
  }
  return problems;
};

describe("event declaration matrix", () => {
  const observed = collectEventEmits();

  it("covers every EVENTS member with exactly one matrix row", () => {
    expect(matrixCoverageProblems(EVENT_MATRIX)).toEqual([]);
  });

  it("gives every event a real emitter (the dead-event check)", () => {
    const keys = [...eventDictionary(read(CONST)).keys()];
    expect(keys.length).toBeGreaterThanOrEqual(MIN_EVENTS);
    expect(observed.size).toBeGreaterThan(0);
    expect(deadEventProblems(keys, observed)).toEqual([]);
  });

  it("keeps every declared matrix emitter real (no stale entry)", () => {
    expect(staleEmitterProblems(EVENT_MATRIX, observed)).toEqual([]);
  });

  it("keeps every entry symbol present and its verifier referencing the event", () => {
    expect(staleEntryProblems(EVENT_MATRIX)).toEqual([]);
  });

  it("RED: a missing or duplicate matrix row is reported", () => {
    const isMissing = EVENT_MATRIX.filter(row => row.member !== "LAYER_VIEW_CHANGED");
    expect(matrixCoverageProblems(isMissing)).toContain(
      "LAYER_VIEW_CHANGED: matrix row missing",
    );
    const ghost = [...EVENT_MATRIX, { ...EVENT_MATRIX[0], member: "PROBE_EVENT" }];
    expect(matrixCoverageProblems(ghost)).toContain(
      "PROBE_EVENT: matrix row is not an EVENTS member",
    );
    const duplicated = [...EVENT_MATRIX, EVENT_MATRIX[0]];
    expect(matrixCoverageProblems(duplicated)).toContain(
      `${EVENT_MATRIX[0].member}: matrix row duplicated 2 times`,
    );
  });

  it("RED: a dead event and a stale emitter are reported", () => {
    expect(deadEventProblems(["ORPHAN"], new Map())).toContain(
      "ORPHAN: event has no real emitter",
    );
    const stale = new Map<string, Set<string>>();
    stale.set(
      "LAYER_VIEW_CHANGED",
      new Set(["foliplus/js/core/layer/runtime/viewChange.ts"]),
    );
    expect(
      staleEmitterProblems(
        EVENT_MATRIX.filter(row => row.member === "LAYER_VIEW_CHANGED"),
        stale,
      ),
    ).toEqual([]);
    expect(staleEmitterProblems(EVENT_MATRIX, new Map())).toContain(
      `${EVENT_MATRIX[0].emitters[0].file}: stale ${EVENT_MATRIX[0].member} emitter (no emit remains)`,
    );
  });

  it("RED: a deleted entry symbol is reported", () => {
    const rows = [
      {
        ...EVENT_MATRIX[0],
        entry: { file: EVENT_MATRIX[0].entry.file, symbol: "NOPE" },
      },
    ];
    expect(staleEntryProblems(rows)).toContain(
      `${EVENT_MATRIX[0].entry.file}: entry symbol NOPE not found`,
    );
  });

  it("builds every declared payloadKeys object inside its own authority", () => {
    // Anti-vacuity: if the matrix stopped declaring payloadKeys, the site scan
    // below would pass trivially, so the axis itself must be declared.
    expect(EVENT_MATRIX.some(row => row.payloadKeys)).toBe(true);
    const files = [...walkProductionTs(resolve(ROOT, "foliplus/js"))].map(relOf);
    expect(files.length).toBeGreaterThan(400);
    expect(payloadSiteProblems(EVENT_MATRIX, files, read)).toEqual([]);
  });

  it("RED: a payloadKeys object built outside the authority is reported", () => {
    const outside = "foliplus/js/core/layer/runtime/probe.ts";
    const authority = "foliplus/js/core/layer/runtime/viewChange.ts";
    const probeRead = (rel: string): string => {
      if (rel === outside) return "const p = { version: 1, changes: [] };";
      if (rel === authority) return read(authority);
      return "";
    };
    const rows = EVENT_MATRIX.filter(row => row.member === "LAYER_VIEW_CHANGED");
    expect(payloadSiteProblems(rows, [outside, authority], probeRead)).toContain(
      `${outside}:1: LAYER_VIEW_CHANGED payloadKeys object outside authority`,
    );
  });

  it("RED: an empty payloadKeys and a vanished authority build are reported", () => {
    const row = EVENT_MATRIX.find(r => r.member === "LAYER_VIEW_CHANGED")!;
    expect(payloadSiteProblems([{ ...row, payloadKeys: [] }], [], () => "")).toContain(
      "LAYER_VIEW_CHANGED: payloadKeys is empty (vacuity)",
    );
    const authority = "foliplus/js/core/layer/runtime/viewChange.ts";
    expect(payloadSiteProblems([row], [authority], () => "")).toContain(
      `${row.member}: authority ${authority} builds no version/changes payload object (stale payloadKeys)`,
    );
  });
});
