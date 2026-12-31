// test/js/guard/event-producer-boundary.test.ts
// Component-owned events and custom wire names may only be produced through
// the owner capability. The guard scans real production sources with the
// TypeScript AST (not a whole-file grep), keeps an exact allowlist for the
// state-derived migration still in flight, and proves each rule can fail.
import { sourceFile } from "./kit/ast.js";
import { COMPONENT_EVENT_MEMBERS, EVENT_MATRIX } from "./kit/eventMatrix.js";
import { maskComments, walkProductionTs } from "./kit/sourceScan.js";
import { readFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const REPO_ROOT = process.cwd();
const JS_ROOT = resolve(REPO_ROOT, "foliplus", "js");
const CONST_FILE = "foliplus/js/core/event/const.ts";
const EVENT_BUS_FILE = "foliplus/js/core/event/eventBus.ts";
const relOf = (file: string): string => relative(REPO_ROOT, file).split(sep).join("/");
const read = (rel: string): string => readFileSync(resolve(REPO_ROOT, rel), "utf8");

const parse = (file: string, src: string): ts.SourceFile => sourceFile(file, src);

/** Event member name -> wire value, read from the one EVENTS dictionary. */
const eventValues = (): Map<string, string> => {
  const sf = parse(CONST_FILE, read(CONST_FILE));
  const out = new Map<string, string>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "EVENTS" &&
      node.initializer
    ) {
      let init = node.initializer;
      while (ts.isAsExpression(init) || ts.isSatisfiesExpression(init)) {
        init = init.expression;
      }
      if (!ts.isObjectLiteralExpression(init)) return;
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
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
};

const EVENTS = eventValues();
const EVENT_VALUE_TO_MEMBER = new Map([...EVENTS].map(([k, v]) => [v, k]));

/** Component-owned events come from the one matrix, which derives the
 *  authority split from EVENT_POLICY (no second AST extraction here). */
const COMPONENT_OWNED = new Set(COMPONENT_EVENT_MEMBERS);

/** Symbols that are the raw bus write surface. `EVENTS`, payload types and
 *  the read façade are deliberately absent. */
const RAW_SYMBOLS = new Set([
  "publish",
  "SettledOperation",
  "EventBus",
  "ensureEvents",
]);

const isCoreEventModule = (spec: string, file: string): boolean => {
  if (spec === "#core/event/index.js" || spec === "#core/event/eventBus.js") {
    return true;
  }
  if (
    spec.endsWith("/core/event/index.js") ||
    spec.endsWith("/core/event/eventBus.js")
  ) {
    return true;
  }
  // Resolve a relative import against the importing file's directory so a
  // `../event/index.js` path is recognised as the core event module. The
  // previous exact-string check left the lifecycle mode registry (mode.ts,
  // `../event/index.js`) invisible to this guard.
  if (spec.startsWith(".")) {
    const resolved = resolve(REPO_ROOT, dirname(file), spec).split(sep).join("/");
    return (
      resolved.endsWith("/core/event/index.js") ||
      resolved.endsWith("/core/event/eventBus.js")
    );
  }
  return false;
};

const isRawImport = (node: ts.ImportDeclaration, file: string): string[] => {
  if (!node.moduleSpecifier || !ts.isStringLiteral(node.moduleSpecifier)) return [];
  if (!isCoreEventModule(node.moduleSpecifier.text, file)) return [];
  const bindings = node.importClause?.namedBindings;
  if (!bindings || !ts.isNamedImports(bindings)) return [];
  // A type-only binding is erased before runtime and cannot write the bus.
  if (node.importClause?.isTypeOnly) return [];
  return bindings.elements
    .filter(element => !element.isTypeOnly)
    .map(element => (element.propertyName ?? element.name).text)
    .filter(name => RAW_SYMBOLS.has(name));
};

const rawImportsIn = (src: string, file = "Probe.ts"): Map<string, string[]> => {
  const sf = parse(file, src);
  const out = new Map<string, string[]>();
  for (const statement of sf.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const symbols = isRawImport(statement, file);
    if (symbols.length > 0) out.set(file, symbols);
  }
  return out;
};

/** The event expression a raw dispatch call carries, if it can be resolved. */
const eventOf = (arg: ts.Expression | undefined): string | null => {
  if (!arg) return null;
  if (
    ts.isPropertyAccessExpression(arg) &&
    ts.isIdentifier(arg.expression) &&
    arg.expression.text === "EVENTS"
  ) {
    return arg.name.text;
  }
  if (ts.isStringLiteral(arg)) return EVENT_VALUE_TO_MEMBER.get(arg.text) ?? arg.text;
  return null;
};

/** Raw dispatch calls: free `publish(bus, event, ...)` and the bus/operation
 *  methods `emit`/`publish`/`emitSettled`/`emitSuperseding*`. */
const rawEmitsIn = (src: string, file = "Probe.ts"): string[] => {
  const sf = parse(file, src);
  const problems: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      let event: ts.Expression | undefined;
      let label = "";
      if (ts.isIdentifier(callee) && callee.text === "publish") {
        label = "publish";
        event = node.arguments[1];
      } else if (ts.isPropertyAccessExpression(callee)) {
        const method = callee.name.text;
        if (
          [
            "publish",
            "emit",
            "emitSettled",
            "emitSuperseding",
            "emitSupersedingSettled",
          ].includes(method)
        ) {
          label = method;
          event = node.arguments[0];
        }
      }
      if (label) {
        const name = eventOf(event);
        if (name && COMPONENT_OWNED.has(name)) {
          problems.push(`${file}:${label} raw-emits component-owned ${name}`);
        } else if (name && !EVENTS.has(name) && name.includes(":")) {
          problems.push(`${file}:${label} raw-emits custom wire name ${name}`);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return problems;
};

/** The four core payloads that name their component. */
const COMPONENT_PAYLOAD_EVENTS = new Set([
  "MODE_CHANGED",
  "EXPORT_STARTED",
  "EXPORT_FINISHED",
  "CONTROL_ATTACHED",
]);
/** The one resolver every component payload must come from. */
const COMPONENT_NAME_HELPER = "componentNameOf";

/** One dispatch of a component-carrying event: file + event member name. */
interface ComponentPayloadSite {
  readonly file: string;
  readonly event: string;
}

/** Strip the type-only wrappers a payload may carry. */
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

/** Local names bound to a componentNameOf(...) result in one source. An alias
 *  still carries the helper's value; a literal does not. */
const helperBoundNames = (sf: ts.SourceFile): Set<string> => {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer
    ) {
      const init = unwrap(node.initializer);
      if (
        ts.isCallExpression(init) &&
        ts.isIdentifier(init.expression) &&
        init.expression.text === COMPONENT_NAME_HELPER
      ) {
        names.add(node.name.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return names;
};

/** The event member a dispatch call carries, or null: `publish(bus, EVENTS.X, …)`
 *  and `<bus|operation|producer>.{emit,publish,produce}(EVENTS.X, …)`. */
const dispatchedEventOf = (node: ts.CallExpression): string | null => {
  const callee = node.expression;
  let event: ts.Node | undefined;
  if (ts.isIdentifier(callee) && callee.text === "publish") {
    event = node.arguments[1];
  } else if (
    ts.isPropertyAccessExpression(callee) &&
    ["emit", "publish", "produce"].includes(callee.name.text)
  ) {
    event = node.arguments[0];
  }
  if (!event) return null;
  const unwrapped = unwrap(event as ts.Expression);
  return ts.isPropertyAccessExpression(unwrapped) &&
    ts.isIdentifier(unwrapped.expression) &&
    unwrapped.expression.text === "EVENTS"
    ? unwrapped.name.text
    : null;
};

/** The payload object literal of a dispatch, if it has one. */
const payloadObjectOf = (
  node: ts.CallExpression,
): ts.ObjectLiteralExpression | null => {
  for (const arg of node.arguments) {
    const unwrapped = unwrap(arg);
    if (ts.isObjectLiteralExpression(unwrapped)) return unwrapped;
  }
  return null;
};

/** Every component-carrying dispatch in one source. */
const componentPayloadSitesIn = (src: string, file: string): ComponentPayloadSite[] => {
  const sf = parse(file, src);
  const sites: ComponentPayloadSite[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const event = dispatchedEventOf(node);
      if (event && COMPONENT_PAYLOAD_EVENTS.has(event) && payloadObjectOf(node)) {
        sites.push({ file, event });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return sites;
};

/** Component-carrying dispatches whose payload component does not come from
 *  the one helper. */
const componentPayloadProblemsIn = (src: string, file = "Probe.ts"): string[] => {
  const sf = parse(file, src);
  const bound = helperBoundNames(sf);
  const problems: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const event = dispatchedEventOf(node);
      if (event && COMPONENT_PAYLOAD_EVENTS.has(event)) {
        const payload = payloadObjectOf(node);
        if (!payload) {
          problems.push(`${file}:${event} has no payload object`);
        } else {
          let component:
            ts.PropertyAssignment | ts.ShorthandPropertyAssignment | undefined;
          for (const prop of payload.properties) {
            if (
              (ts.isPropertyAssignment(prop) ||
                ts.isShorthandPropertyAssignment(prop)) &&
              prop.name.getText(sf) === "component"
            ) {
              component = prop;
              break;
            }
          }
          if (!component) {
            problems.push(`${file}:${event} payload has no component`);
          } else if (ts.isShorthandPropertyAssignment(component)) {
            problems.push(
              `${file}:${event} component must come from ${COMPONENT_NAME_HELPER}`,
            );
          } else if (!isHelperValue(component.initializer, bound)) {
            problems.push(
              `${file}:${event} component must come from ${COMPONENT_NAME_HELPER}`,
            );
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return problems;
};

/** Whether one payload value is the helper's result (directly or via a local
 *  alias). */
const isHelperValue = (expr: ts.Expression, bound: ReadonlySet<string>): boolean => {
  const value = unwrap(expr);
  if (ts.isIdentifier(value)) return bound.has(value.text);
  return (
    ts.isCallExpression(value) &&
    ts.isIdentifier(value.expression) &&
    value.expression.text === COMPONENT_NAME_HELPER
  );
};

const newBusIn = (src: string, file = "Probe.ts"): string[] => {
  const sf = parse(file, src);
  const problems: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "EventBus" &&
      file !== EVENT_BUS_FILE
    ) {
      problems.push(`${file}: constructs the raw EventBus`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return problems;
};

/** Exact migration debt: a file may keep a raw import until its state-derived
 *  producer moves to core. Each entry is a real file with a raw import; when
 *  the migration removes it, this list must shrink in the same change. */
const MIGRATION_DEBT_REASON =
  "state-derived event migration still owns this raw bus import";
const RAW_IMPORT_ALLOWLIST: ReadonlyArray<{ file: string; reason: string }> = [
  {
    file: "foliplus/js/core/layer/runtime/filterRuntime.ts",
    reason: "core filter runtime: the only LAYER_FILTER_CHANGED emitter",
  },
  {
    file: "foliplus/js/BaseControl.ts",
    reason: "core lifecycle: CONTROL_ATTACHED/origin stays core-owned",
  },
  {
    file: "foliplus/js/core/lifecycle/mode.ts",
    reason: "core mode registry: the only MODE_CHANGED emitter (relative import)",
  },
  {
    file: "foliplus/js/core/layer/runtime/viewChange.ts",
    reason: "core view channel: the only LAYER_VIEW_CHANGED emitter",
  },
  {
    file: "foliplus/js/core/layer/runtime/contentChange.ts",
    reason: "core content channel: the only LAYER_CONTENT_CHANGED emitter",
  },
  {
    file: "foliplus/js/core/layer/runtime/styleCommit.ts",
    reason: "core style funnel: the only LAYER_STYLE_CHANGED emitter",
  },
  {
    file: "foliplus/js/control/HeatmapControl/render/canvas.ts",
    reason: MIGRATION_DEBT_REASON,
  },
  {
    file: "foliplus/js/control/HeatmapControl/render/init.ts",
    reason: MIGRATION_DEBT_REASON,
  },
  {
    file: "foliplus/js/control/HeatmapControl/render/lifecycle.ts",
    reason: MIGRATION_DEBT_REASON,
  },
  {
    file: "foliplus/js/control/HeatmapControl/ui/control.ts",
    reason: MIGRATION_DEBT_REASON,
  },
  {
    file: "foliplus/js/control/HeatmapControl/ui/field.ts",
    reason: MIGRATION_DEBT_REASON,
  },
  {
    file: "foliplus/js/control/HeatmapControl/ui/scan.ts",
    reason: MIGRATION_DEBT_REASON,
  },
  {
    file: "foliplus/js/control/LayerControl/controller.ts",
    reason:
      "lifecycle operations construct SettledOperation and resolve the bus; the layer-set emit itself is the core change channel",
  },
  {
    file: "foliplus/js/control/LayerControl/label/index.ts",
    reason: MIGRATION_DEBT_REASON,
  },
  {
    file: "foliplus/js/control/LayerControl/ui/index.ts",
    reason: MIGRATION_DEBT_REASON,
  },
  {
    file: "foliplus/js/control/LayerControl/ui/lifecycle.ts",
    reason: MIGRATION_DEBT_REASON,
  },
  {
    file: "foliplus/js/control/MeasureControl/manager/index.ts",
    reason: MIGRATION_DEBT_REASON,
  },
];

const allowlistProblems = (
  observed: ReadonlySet<string>,
  allowlist: ReadonlyArray<{ file: string; reason: string }>,
): string[] => {
  const problems: string[] = [];
  const listed = new Set<string>();
  for (const entry of allowlist) {
    if (!entry.reason.trim()) problems.push(`${entry.file}: allowlist reason is empty`);
    if (listed.has(entry.file)) {
      problems.push(`${entry.file}: duplicate allowlist entry`);
    }
    listed.add(entry.file);
    if (!observed.has(entry.file)) {
      problems.push(`${entry.file}: stale allowlist entry (no raw import remains)`);
    }
  }
  for (const file of observed) {
    if (!listed.has(file)) {
      problems.push(`${file}: raw event import is not allowlisted`);
    }
  }
  return problems;
};

/** `EVENTS.X` claims from every `ownerEvents` array in production sources. */
const ownerClaimsIn = (src: string, file: string): string[] => {
  const sf = parse(file, src);
  const claims: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isPropertyAssignment(node) &&
      node.name.getText(sf) === "ownerEvents" &&
      ts.isArrayLiteralExpression(node.initializer)
    ) {
      for (const element of node.initializer.elements) {
        if (!ts.isObjectLiteralExpression(element)) continue;
        for (const prop of element.properties) {
          if (
            ts.isPropertyAssignment(prop) &&
            prop.name.getText(sf) === "name" &&
            ts.isPropertyAccessExpression(prop.initializer) &&
            ts.isIdentifier(prop.initializer.expression) &&
            prop.initializer.expression.text === "EVENTS"
          ) {
            claims.push(prop.initializer.name.text);
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return claims;
};

const ownerClaimProblems = (
  claims: ReadonlyMap<string, readonly string[]>,
): string[] => {
  const problems: string[] = [];
  for (const event of COMPONENT_OWNED) {
    const files = claims.get(event) ?? [];
    if (files.length !== 1) {
      problems.push(`${event}: claimed ${files.length} times, expected exactly 1`);
    }
  }
  for (const event of claims.keys()) {
    if (!COMPONENT_OWNED.has(event)) {
      problems.push(`${event}: core-owned event cannot be claimed by an owner`);
    }
  }
  return problems;
};

/** Files whose throwable messages must go through their logger. */
const LOGGED_ERROR_FILES = [
  "foliplus/js/BaseControl.ts",
  "foliplus/js/core/controlIdentity.ts",
  "foliplus/js/core/event/eventBus.ts",
  "foliplus/js/core/event/producer.ts",
  "foliplus/js/core/lifecycle/defineControl.ts",
  "foliplus/js/control/ExportControl/index.ts",
  "foliplus/js/control/LayerControl/index.ts",
] as const;

const LOGGED_ERROR_ALLOWLIST: ReadonlyArray<{ file: string; line: number }> = [];

/** Bare `new Error("...")` and `console.*` bypasses in the owner/event path. */
const loggedErrorProblemsIn = (src: string, file: string): string[] => {
  const sf = parse(file, src);
  const problems: string[] = [];
  const lineOf = (node: ts.Node): number =>
    sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const visit = (node: ts.Node): void => {
    if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      ["Error", "TypeError"].includes(node.expression.text)
    ) {
      const first = node.arguments?.[0];
      const throughLog =
        first !== undefined &&
        ts.isCallExpression(first) &&
        ts.isPropertyAccessExpression(first.expression) &&
        first.expression.name.text === "msg" &&
        (ts.isIdentifier(first.expression.expression) ||
          ts.isPropertyAccessExpression(first.expression.expression));
      if (!throughLog) {
        problems.push(`${file}:${lineOf(node)}: bare ${node.expression.text}`);
      }
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const isConsole =
        (ts.isIdentifier(callee) && callee.text === "console") ||
        (ts.isPropertyAccessExpression(callee) &&
          ts.isIdentifier(callee.expression) &&
          callee.expression.text === "console");
      if (isConsole) problems.push(`${file}:${lineOf(node)}: console bypass`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return problems;
};

const loggedErrorAllowlistProblems = (observed: ReadonlySet<string>): string[] => {
  const problems: string[] = [];
  const listed = new Set<string>();
  for (const entry of LOGGED_ERROR_ALLOWLIST) {
    const key = `${entry.file}:${entry.line}`;
    if (listed.has(key)) problems.push(`${key}: duplicate logged-error allowance`);
    listed.add(key);
    if (!observed.has(key)) problems.push(`${key}: stale logged-error allowance`);
  }
  for (const key of observed) {
    if (!listed.has(key)) problems.push(`${key}: unlogged error allowance needed`);
  }
  return problems;
};

const production = (): { files: string[]; rawImports: Map<string, string[]> } => {
  const files = walkProductionTs(JS_ROOT).map(relOf);
  const rawImports = new Map<string, string[]>();
  for (const file of files) {
    // The core/event module is the bus itself and owns the raw symbols: a
    // relative import inside it (subscription.ts -> ./eventBus.js) is not an
    // external raw-import violation.
    if (file.startsWith("foliplus/js/core/event/")) continue;
    for (const [observed, symbols] of rawImportsIn(read(file), file)) {
      rawImports.set(observed, symbols);
    }
  }
  return { files, rawImports };
};

describe("event producer boundary", () => {
  const { files, rawImports } = production();
  const observed = new Set(rawImports.keys());

  it("really scans the production tree", () => {
    expect(files.length).toBeGreaterThan(100);
    expect(files).toContain(CONST_FILE);
    expect(EVENTS.size).toBeGreaterThan(10);
  });

  it("keeps the raw-import debt exact and shrinking", () => {
    expect(rawImports.size).toBeGreaterThan(0);
    expect(allowlistProblems(observed, RAW_IMPORT_ALLOWLIST)).toEqual([]);
  });

  it("allowlists every raw-importing matrix emitter (matrix is the allowlist authority)", () => {
    const listed = new Set(RAW_IMPORT_ALLOWLIST.map(entry => entry.file));
    const problems: string[] = [];
    for (const row of EVENT_MATRIX) {
      for (const emit of row.emitters) {
        // A file may emit an event through a channel that never needs a raw bus
        // import (it uses the producer or type-only bindings); only when the
        // file does import raw symbols must the allowlist cover it.
        if (rawImports.has(emit.file) && !listed.has(emit.file)) {
          problems.push(
            `${emit.file}: matrix emitter is not in the raw-import allowlist`,
          );
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it("has no raw emitter for component-owned or custom wire events", () => {
    const problems = files.flatMap(file => rawEmitsIn(read(file), file));
    expect(problems).toEqual([]);
  });

  it("derives every component payload through the one helper", () => {
    const sites = files.flatMap(file => componentPayloadSitesIn(read(file), file));
    // Exact pin: a new dispatch site, or a silently skipped one, is a reviewed
    // change. Four dispatches carry a component today.
    expect(sites.map(site => `${site.file}:${site.event}`).sort()).toEqual([
      "foliplus/js/BaseControl.ts:CONTROL_ATTACHED",
      "foliplus/js/control/ExportControl/session.ts:EXPORT_FINISHED",
      "foliplus/js/control/ExportControl/session.ts:EXPORT_STARTED",
      "foliplus/js/core/lifecycle/mode.ts:MODE_CHANGED",
    ]);
    const problems = files.flatMap(file =>
      componentPayloadProblemsIn(read(file), file),
    );
    expect(problems).toEqual([]);
  });

  it("constructs the EventBus only in its owner", () => {
    const problems = files.flatMap(file => newBusIn(read(file), file));
    expect(problems).toEqual([]);
  });

  it("claims every component-owned event exactly once from ownerEntries", () => {
    const claims = new Map<string, string[]>();
    for (const file of files) {
      for (const event of ownerClaimsIn(read(file), file)) {
        claims.set(event, [...(claims.get(event) ?? []), file]);
      }
    }
    expect(ownerClaimProblems(claims)).toEqual([]);
    expect(claims.size).toBe(COMPONENT_OWNED.size);
  });

  it("declares the core owner authority at component entries, not in a manifest", () => {
    const users = files.filter(file =>
      /\bcoreOwnerNamespace\s*\(/.test(maskComments(read(file))),
    );
    expect(users).toHaveLength(8);
    for (const file of users) {
      expect(file).toMatch(/^foliplus\/js\/control\/[A-Za-z]+Control\/index\.ts$/);
    }
    const legacy = files.filter(file =>
      /\b(?:BUILTIN_OWNER_MANIFEST|isBuiltinOwner)\b/.test(read(file)),
    );
    expect(legacy).toEqual([]);
  });

  it("keeps every throwable message and console call on the owner/event path logged", () => {
    const observed = new Set<string>();
    const problems: string[] = [];
    for (const file of LOGGED_ERROR_FILES) {
      for (const problem of loggedErrorProblemsIn(read(file), file)) {
        const [key] = problem.split(": ");
        observed.add(key);
        problems.push(problem);
      }
    }
    expect(loggedErrorAllowlistProblems(observed)).toEqual([]);
    expect(problems).toEqual([]);
  });

  it("RED: a raw component-owned emit is detected", () => {
    const rogue = [
      'import { EVENTS, publish } from "#core/event/index.js";',
      "const bus = {} as never;",
      'publish(bus, EVENTS.EXPORT_STARTED, { component: "Probe" });',
    ].join("\n");
    expect(rawEmitsIn(rogue)).toContain(
      "Probe.ts:publish raw-emits component-owned EXPORT_STARTED",
    );
    expect(rawEmitsIn(read("foliplus/js/core/event/producer.ts"))).toEqual([]);
  });

  it("RED: a component payload that bypasses the helper is detected", () => {
    const bypasses = [
      'publish(bus, EVENTS.MODE_CHANGED, { component: "MeasureControl", mode: null });',
      "publish(bus, EVENTS.CONTROL_ATTACHED, { component: this.constructor.name });",
      "operation.produce(EVENTS.EXPORT_FINISHED, { component: CONFIG.name });",
      "publish(bus, EVENTS.MODE_CHANGED, { component, mode });",
      "publish(bus, EVENTS.EXPORT_STARTED, {});",
    ];
    for (const rogue of bypasses) {
      expect(componentPayloadProblemsIn(rogue), rogue).not.toEqual([]);
    }
    expect(
      componentPayloadProblemsIn(
        [
          "const owner = componentNameOf(component);",
          "publish(bus, EVENTS.MODE_CHANGED, { component: owner, mode });",
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it("RED: a raw custom wire emit is detected", () => {
    const rogue = 'bus.publish("com.acme.probe:ready", { ok: true });';
    expect(rawEmitsIn(rogue)).toContain(
      "Probe.ts:publish raw-emits custom wire name com.acme.probe:ready",
    );
  });

  it("RED: an unlisted raw import is detected", () => {
    const rogue = 'import { publish } from "#core/event/index.js";';
    const rogues = rawImportsIn(rogue);
    expect(allowlistProblems(new Set(rogues.keys()), [])).toEqual([
      "Probe.ts: raw event import is not allowlisted",
    ]);
  });

  it("does not count a type-only binding as a raw import", () => {
    expect(
      rawImportsIn('import type { SettledOperation } from "#core/event/index.js";')
        .size,
    ).toBe(0);
    expect(
      rawImportsIn('import { type EventBus } from "#core/event/index.js";').size,
    ).toBe(0);
    expect([
      ...rawImportsIn(
        'import { type EventBus, SettledOperation } from "#core/event/index.js";',
      ).values(),
    ]).toEqual([["SettledOperation"]]);
  });

  it("RED: a stale allowlist entry is detected", () => {
    expect(
      allowlistProblems(new Set(), [
        { file: "foliplus/js/control/Gone.ts", reason: "migration pending" },
      ]),
    ).toEqual([
      "foliplus/js/control/Gone.ts: stale allowlist entry (no raw import remains)",
    ]);
  });

  it("RED: a missing or duplicated owner claim is detected", () => {
    const missing = new Map(
      [...COMPONENT_OWNED]
        .filter((_event, index) => index > 0)
        .map(event => [event, ["a.ts"]]),
    );
    expect(ownerClaimProblems(missing).some(p => /claimed 0 times/.test(p))).toBe(true);
    const duplicated = new Map(
      [...COMPONENT_OWNED].map(event => [event, ["a.ts", "b.ts"]]),
    );
    expect(ownerClaimProblems(duplicated)).toContain(
      `${[...COMPONENT_OWNED][0]}: claimed 2 times, expected exactly 1`,
    );
  });

  it("RED: a bare error and a console call are detected", () => {
    const rogue = ['throw new Error("boom");', 'console.warn("leak");'].join("\n");
    expect(loggedErrorProblemsIn(rogue, "Probe.ts")).toEqual([
      "Probe.ts:1: bare Error",
      "Probe.ts:2: console bypass",
    ]);
  });
});
