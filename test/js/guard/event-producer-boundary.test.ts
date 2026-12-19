// test/js/guard/event-producer-boundary.test.ts
// Component-owned events and custom wire names may only be produced through
// the owner capability. The guard scans real production sources with the
// TypeScript AST (not a whole-file grep), keeps an exact allowlist for the
// B4b state-derived migration still in flight, and proves each rule can fail.
import { walkProductionTs } from "./shared/source-scan.js";
import { readFileSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const REPO_ROOT = process.cwd();
const JS_ROOT = resolve(REPO_ROOT, "foliplus", "js");
const CONST_FILE = "foliplus/js/core/event/const.ts";
const EVENT_BUS_FILE = "foliplus/js/core/event/eventBus.ts";
const relOf = (file: string): string => relative(REPO_ROOT, file).split(sep).join("/");
const read = (rel: string): string => readFileSync(resolve(REPO_ROOT, rel), "utf8");

const parse = (file: string, src: string): ts.SourceFile =>
  ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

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
const COMPONENT_OWNED = new Set([
  "BEFORE_EXPORT",
  "AFTER_EXPORT",
  "LAYER_OVERLAY_CLEAR",
]);

/** Symbols that are the raw bus write surface. `EVENTS`, payload types and
 *  the read façade are deliberately absent. */
const RAW_SYMBOLS = new Set([
  "publish",
  "SettledOperation",
  "EventBus",
  "ensureEvents",
]);

const isCoreEventModule = (spec: string): boolean =>
  spec === "#core/event/index.js" ||
  spec === "#core/event/eventBus.js" ||
  spec.endsWith("/core/event/index.js");

const isRawImport = (node: ts.ImportDeclaration): string[] => {
  if (!node.moduleSpecifier || !ts.isStringLiteral(node.moduleSpecifier)) return [];
  if (!isCoreEventModule(node.moduleSpecifier.text)) return [];
  const bindings = node.importClause?.namedBindings;
  if (!bindings || !ts.isNamedImports(bindings)) return [];
  return bindings.elements
    .map(element => (element.propertyName ?? element.name).text)
    .filter(name => RAW_SYMBOLS.has(name));
};

const rawImportsIn = (src: string, file = "Probe.ts"): Map<string, string[]> => {
  const sf = parse(file, src);
  const out = new Map<string, string[]>();
  for (const statement of sf.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const symbols = isRawImport(statement);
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

/** Exact B4b debt: a file may keep a raw import until its state-derived
 *  producer moves to core. Each entry is a real file with a raw import; when
 *  the migration removes it, this list must shrink in the same change. */
const B4B_REASON = "state-derived event migration (B4b) still owns this raw bus import";
const RAW_IMPORT_ALLOWLIST: ReadonlyArray<{ file: string; reason: string }> = [
  {
    file: "foliplus/js/BaseControl.ts",
    reason: "core lifecycle: CONTROL_ATTACHED/origin stays core-owned",
  },
  {
    file: "foliplus/js/control/HeatmapControl/manager/composition.ts",
    reason: B4B_REASON,
  },
  { file: "foliplus/js/control/HeatmapControl/manager/core.ts", reason: B4B_REASON },
  { file: "foliplus/js/control/HeatmapControl/manager/state.ts", reason: B4B_REASON },
  { file: "foliplus/js/control/HeatmapControl/manager/type.ts", reason: B4B_REASON },
  { file: "foliplus/js/control/HeatmapControl/render/canvas.ts", reason: B4B_REASON },
  { file: "foliplus/js/control/HeatmapControl/render/init.ts", reason: B4B_REASON },
  {
    file: "foliplus/js/control/HeatmapControl/render/lifecycle.ts",
    reason: B4B_REASON,
  },
  { file: "foliplus/js/control/HeatmapControl/ui/control.ts", reason: B4B_REASON },
  { file: "foliplus/js/control/HeatmapControl/ui/field.ts", reason: B4B_REASON },
  { file: "foliplus/js/control/HeatmapControl/ui/scan.ts", reason: B4B_REASON },
  { file: "foliplus/js/control/LayerControl/controller.ts", reason: B4B_REASON },
  {
    file: "foliplus/js/control/LayerControl/domain/attribution.ts",
    reason: B4B_REASON,
  },
  { file: "foliplus/js/control/LayerControl/domain/count.ts", reason: B4B_REASON },
  {
    file: "foliplus/js/control/LayerControl/domain/filterHost.ts",
    reason: B4B_REASON,
  },
  {
    file: "foliplus/js/control/LayerControl/domain/orderCommand.ts",
    reason: B4B_REASON,
  },
  {
    file: "foliplus/js/control/LayerControl/domain/presence/register.ts",
    reason: B4B_REASON,
  },
  {
    file: "foliplus/js/control/LayerControl/domain/presence/retire.ts",
    reason: B4B_REASON,
  },
  { file: "foliplus/js/control/LayerControl/label/index.ts", reason: B4B_REASON },
  { file: "foliplus/js/control/LayerControl/ui/apply.ts", reason: B4B_REASON },
  { file: "foliplus/js/control/LayerControl/ui/index.ts", reason: B4B_REASON },
  { file: "foliplus/js/control/LayerControl/ui/lifecycle.ts", reason: B4B_REASON },
  {
    file: "foliplus/js/control/LayerControl/ui/style/opacity.ts",
    reason: B4B_REASON,
  },
  {
    file: "foliplus/js/control/LayerControl/ui/style/styleBag.ts",
    reason: B4B_REASON,
  },
  { file: "foliplus/js/control/LayerControl/ui/surface.ts", reason: B4B_REASON },
  { file: "foliplus/js/control/MeasureControl/manager/index.ts", reason: B4B_REASON },
  { file: "foliplus/js/control/MeasureControl/manager/label.ts", reason: B4B_REASON },
  { file: "foliplus/js/control/MeasureControl/manager/type.ts", reason: B4B_REASON },
  { file: "foliplus/js/control/MeasureControl/store.ts", reason: B4B_REASON },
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

const production = (): { files: string[]; rawImports: Map<string, string[]> } => {
  const files = walkProductionTs(JS_ROOT).map(relOf);
  const rawImports = new Map<string, string[]>();
  for (const file of files) {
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

  it("has no raw emitter for component-owned or custom wire events", () => {
    const problems = files.flatMap(file => rawEmitsIn(read(file), file));
    expect(problems).toEqual([]);
  });

  it("constructs the EventBus only in its owner", () => {
    const problems = files.flatMap(file => newBusIn(read(file), file));
    expect(problems).toEqual([]);
  });

  it("RED: a raw component-owned emit is detected", () => {
    const rogue = [
      'import { EVENTS, publish } from "#core/event/index.js";',
      "const bus = {} as never;",
      'publish(bus, EVENTS.BEFORE_EXPORT, { component: "Probe" });',
    ].join("\n");
    expect(rawEmitsIn(rogue)).toContain(
      "Probe.ts:publish raw-emits component-owned BEFORE_EXPORT",
    );
    expect(rawEmitsIn(read("foliplus/js/core/event/producer.ts"))).toEqual([]);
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

  it("RED: a stale allowlist entry is detected", () => {
    expect(
      allowlistProblems(new Set(), [
        { file: "foliplus/js/control/Gone.ts", reason: "migration pending" },
      ]),
    ).toEqual([
      "foliplus/js/control/Gone.ts: stale allowlist entry (no raw import remains)",
    ]);
  });
});
