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
});
