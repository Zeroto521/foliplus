// test/js/guard/transient-boundary — a transient layer is a paint above the
// ladder, never a member. This guard drives the real controller and pins every
// surface a member owns (order doc, persistence, panel view, public reads,
// events) to stay untouched by a transient registration, and to converge when
// the paint leaves. The source half pins the controller's public read methods
// to the one queryEntry gate — a future edit that reads the registry directly
// would silently re-expose a transient entry, and the aspect tests would still
// be green.
import {
  createLayerControllerFixture,
  teardownLayerControllerFixture,
} from "../control/LayerControl/controller.fixture.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EVENTS } from "#core/event/index.js";
import type { LayerController } from "#control/LayerControl/controller.js";

const CONTROLLER_SOURCE = readFileSync(
  resolve("foliplus/js/control/LayerControl/controller.ts"),
  "utf8",
);

/** The source slice of one controller method, found by its declaration and
 *  closed by brace matching — text-based, but independent of line numbers and
 *  of how much sits between the declaration and its body. */
const methodBody = (source: string, name: string): string => {
  const marker = `  ${name}(`;
  const privateMarker = `  private ${name}(`;
  const start = Math.max(source.indexOf(marker), source.indexOf(privateMarker));
  expect(start, `controller method ${name} not found`).toBeGreaterThanOrEqual(0);
  const open = source.indexOf("{", start);
  expect(open, `controller method ${name} has no body`).toBeGreaterThanOrEqual(0);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}") {
      depth--;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  throw new Error(`controller method ${name} body is unbalanced`);
};

/** Every direct registry read in the controller, attributed to the class member
 *  whose body holds it. A method that reads the registry directly can see a
 *  transient entry; each such method must be listed in ALLOWED_DIRECT_READS
 *  with the reason its read cannot leak one.
 *
 *  Parsed through the TypeScript AST, not lines: a read wrapped across lines
 *  (`this.layerRegistry\n  .get(id)`) or reached through a local alias
 *  (`const reg = this.layerRegistry; reg.get(id)`) is the same read and must
 *  not slip past a line scanner. */
const directRegistryReads = (
  source: string,
): Array<{ method: string; line: number }> => {
  const file = ts.createSourceFile(
    "controller.ts",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const reads: Array<{ method: string; line: number }> = [];

  const isRegistryExpression = (node: ts.Expression): boolean => {
    if (ts.isPropertyAccessExpression(node)) {
      return (
        node.name.text === "layerRegistry" &&
        node.expression.kind === ts.SyntaxKind.ThisKeyword
      );
    }
    return false;
  };

  const aliasNames = (body: ts.Node): Set<string> => {
    const aliases = new Set<string>();
    const walk = (node: ts.Node): void => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer &&
        isRegistryExpression(node.initializer)
      ) {
        aliases.add(node.name.text);
      }
      ts.forEachChild(node, walk);
    };
    walk(body);
    return aliases;
  };

  const readNames = (node: ts.Expression, aliases: Set<string>): boolean => {
    if (isRegistryExpression(node)) return true;
    return ts.isIdentifier(node) && aliases.has(node.text);
  };

  const isRegistryGet = (call: ts.CallExpression, aliases: Set<string>): boolean => {
    const callee = call.expression;
    if (!ts.isPropertyAccessExpression(callee)) return false;
    if (callee.name.text !== "get") return false;
    return readNames(callee.expression, aliases);
  };

  const scanMember = (member: ts.ClassElement): void => {
    const named = "name" in member ? (member.name as ts.Node | undefined) : undefined;
    const method =
      named && ts.isIdentifier(named)
        ? named.text
        : ts.isConstructorDeclaration(member)
          ? "constructor"
          : "<anonymous>";
    const body = (member as ts.FunctionLikeDeclaration).body;
    if (!body) return;
    const aliases = aliasNames(body);
    const walk = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && isRegistryGet(node, aliases)) {
        reads.push({
          method,
          line: file.getLineAndCharacterOfPosition(node.getStart()).line + 1,
        });
      }
      ts.forEachChild(node, walk);
    };
    walk(body);
  };

  const walkClass = (node: ts.Node): void => {
    if (ts.isClassDeclaration(node)) {
      for (const member of node.members) scanMember(member);
      return;
    }
    ts.forEachChild(node, walkClass);
  };
  ts.forEachChild(file, walkClass);
  return reads;
};

/** The methods allowed to read the registry directly. Every read is either
 *  internal plumbing that must resolve transient ids (the ledger itself, the
 *  registration/teardown paths, the pricing pass) or a ladder-only projection
 *  whose caller never receives a transient id. A public read surface belongs
 *  behind `queryEntry` instead. */
const ALLOWED_DIRECT_READS: Record<string, string> = {
  init: "factory slotOf prices a transient through the same ledger",
  rebuildPublicView: "ladder view only; transient ids are not in the doc",
  folderNameOf: "folder projection over ladder entries",
  folderKeyOf: "folder projection over ladder entries",
  getLayerType: "type projection for a ladder row",
  invalidateType: "cache invalidation for a ladder row",
  refreshCount: "row-count refresh for a ladder row",
  registerLayer: "registration decides the ledger before either path",
  queryEntry: "the gate itself: turns a transient id into null",
  isRetired: "identity check against the retiring entry",
  bringLayerToFront: "reorder target is a ladder row",
  reorderLayer: "reorder targets are ladder rows",
  visibilityQueryOf: "visibility query only answers for ladder rows",
  unregisterLayer: "teardown must know which ledger owns the id",
  announceRetirement: "retirement identity check",
  deleteLayer: "delete resolves the ledger before degrading to unregister",
  moveLayerToFolder: "folder move target is a ladder row",
  moveLayerToRootAt: "folder move target is a ladder row",
  hasGenericFields: "filter menu probe for a ladder row",
  ensureFilterFeatures: "filter feature build for a ladder row",
  hasFilterableFields: "filter menu probe for a ladder row",
  commitFilter: "filter commit for a ladder row",
  leavesOf: "filter leaf walk for a ladder row",
  nodeRoleOf: "doc node to role projection",
  stepRow: "roving-focus step over rendered rows",
};

const storageSnapshot = (): Array<[string, string | null]> =>
  Array.from({ length: window.localStorage.length }, (_, i) =>
    window.localStorage.key(i),
  )
    .sort()
    .map(key => [key!, window.localStorage.getItem(key!)]);

describe("a transient layer never crosses into the member surface", () => {
  let manager: LayerController;

  beforeEach(() => {
    ({ manager } = createLayerControllerFixture());
  });

  afterEach(() => {
    teardownLayerControllerFixture(manager);
  });

  it("publishes no row, no doc node, no event and no storage write", () => {
    const storageBefore = storageSnapshot();
    const rowsBefore = manager.view().rows.length;
    const docBefore = JSON.stringify(manager.orderDoc);
    const emitSpy = vi.spyOn(manager.events, "emitSettled");

    expect(
      manager.registerLayer({
        id: "paint",
        name: "Paint",
        role: "overlay",
        transient: true,
        layer: { options: {} },
      }),
    ).toBeNull();

    expect(manager.layerRegistry.transientSize).toBe(1);
    expect(manager.view().rows.map(row => row.id)).not.toContain("paint");
    expect(manager.view().rows).toHaveLength(rowsBefore);
    expect(JSON.stringify(manager.orderDoc)).toBe(docBefore);
    expect(manager.orderDoc.nodes["layer:paint"]).toBeUndefined();
    expect(storageSnapshot()).toEqual(storageBefore);
    expect(
      emitSpy.mock.calls.filter(
        ([name, payload]) =>
          (name === EVENTS.LAYER_CHANGE || name === EVENTS.LAYER_ITEM_ADDED) &&
          (payload as { id?: string })?.id === "paint",
      ),
    ).toEqual([]);
  });

  it("stays invisible to every public member read", () => {
    manager.registerLayer({
      id: "paint",
      name: "Paint",
      role: "overlay",
      transient: true,
      layer: { options: {} },
    });

    expect(manager.getLayer("paint")).toBeNull();
    expect(manager.getStyle("paint")).toBeNull();
    expect(manager.getFeatureCount("paint")).toBeNull();
    expect(manager.extractPoints("paint")).toEqual([]);
    expect(manager.reveal("paint")).toBe(false);
    expect(manager.dispatch({ kind: "visibility", id: "paint", visible: false })).toBe(
      false,
    );
    // The stored intent surface never learns the id either.
    expect(manager.intentVisible("paint")).toBe(true);
  });

  it("leaves nothing behind when the paint is unregistered", () => {
    manager.registerLayer({
      id: "paint",
      name: "Paint",
      role: "overlay",
      transient: true,
      layer: { options: {} },
    });
    const storageBefore = storageSnapshot();
    const emitSpy = vi.spyOn(manager.events, "emitSettled");

    expect(manager.unregisterLayer("paint")).toBe(true);

    expect(manager.layerRegistry.has("paint")).toBe(false);
    expect(manager.layerRegistry.transientSize).toBe(0);
    expect(storageSnapshot()).toEqual(storageBefore);
    expect(
      emitSpy.mock.calls.filter(([name]) =>
        [EVENTS.LAYER_CHANGE, EVENTS.LAYER_DELETED, EVENTS.LAYER_ITEM_REMOVED].includes(
          name as never,
        ),
      ),
    ).toEqual([]);
  });

  it("keeps the controller's public reads behind the one queryEntry gate", () => {
    // Every method that answers "a registered member" must ask queryEntry,
    // which is what turns a transient id into null. Reading layerRegistry
    // directly here is the drift this scan catches.
    for (const method of [
      "getLayer",
      "getStyle",
      "getFeatureCount",
      "forEachPoint",
      "setVisibleCore",
    ]) {
      expect(methodBody(CONTROLLER_SOURCE, method), method).toContain("queryEntry(");
    }
    // The member registration path hands a transient to its own branch before
    // any capability, doc or UI work.
    expect(methodBody(CONTROLLER_SOURCE, "registerLayer")).toContain(
      "return this.registerTransientLayer(opts);",
    );
  });

  it("allows no unlisted direct registry read in the controller", () => {
    // A method that reads the registry directly can see a transient entry. It
    // must be allowed here with its reason, so a new public read cannot slip
    // through by merely looking like the existing plumbing.
    const unlisted = directRegistryReads(CONTROLLER_SOURCE)
      .filter(read => !(read.method in ALLOWED_DIRECT_READS))
      .map(read => `${read.method || "<unattributed>"}:${read.line}`);
    expect(
      unlisted,
      "add the method to ALLOWED_DIRECT_READS with the reason its read cannot leak a transient",
    ).toEqual([]);
  });

  it("catches a read wrapped across lines and one through a local alias", () => {
    // Both bypass a line scanner: the AST scan must attribute them to their
    // member, so neither can hide behind formatting or a one-hop alias.
    const injected = CONTROLLER_SOURCE.replace(
      "  private queryEntry(",
      "  private wrappedRead(id: string) {\n    return this.layerRegistry\n      .get(id);\n  }\n\n  private aliasRead(id: string) {\n    const registry = this.layerRegistry;\n    return registry.get(id);\n  }\n\n  private queryEntry(",
    );
    expect(injected).not.toBe(CONTROLLER_SOURCE);
    const flagged = directRegistryReads(injected)
      .filter(read => !(read.method in ALLOWED_DIRECT_READS))
      .map(read => read.method)
      .sort();
    expect(flagged).toEqual(["aliasRead", "wrappedRead"]);
  });

  it("the direct-read allowlist is neither stale nor decorative", () => {
    const seen = new Set(
      directRegistryReads(CONTROLLER_SOURCE).map(read => read.method),
    );
    const stale = Object.keys(ALLOWED_DIRECT_READS).filter(method => !seen.has(method));
    expect(stale, "drop allowlist entries whose read is gone").toEqual([]);
    // Negative control: a freshly injected direct read must be reported, so the
    // scan cannot pass vacuously after a refactor of how methods are found.
    const injected = CONTROLLER_SOURCE.replace(
      "  private queryEntry(",
      "  private peeksRegistry(id: string) {\n    return this.layerRegistry.get(id);\n  }\n\n  private queryEntry(",
    );
    expect(injected).not.toBe(CONTROLLER_SOURCE);
    const flagged = directRegistryReads(injected).filter(
      read => !(read.method in ALLOWED_DIRECT_READS),
    );
    expect(flagged.map(read => read.method)).toContain("peeksRegistry");
  });
});
