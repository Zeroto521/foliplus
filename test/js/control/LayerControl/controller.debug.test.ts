// test/js/control/LayerControl/controller.debug — the map.foliplus.debug read-only surface.
import { initFixture } from "./ui/fixture.js";
import { beforeEach, describe, expect, it } from "vitest";
import { EVENTS } from "#core/event/index.js";
import { COMMAND_TYPES, EFFECT_ORDER } from "#core/layer/index.js";

/** Force one real apply: the same nodes as a fresh object, so the no-op gate
 *  cannot swallow it and a version is always allocated. */
const reapply = (manager: any): void => {
  manager.applyCommand({
    type: COMMAND_TYPES.REAPPLY,
    doc: { nodes: { ...manager.orderDoc.nodes } },
    opts: { persist: false, force: true },
  });
};

/** The same doc reference without force: applyOrder's no-op gate, no ports. */
const noopReapply = (manager: any): void => {
  manager.applyCommand({
    type: COMMAND_TYPES.REAPPLY,
    doc: manager.orderDoc,
    opts: { persist: false },
  });
};

describe("map.foliplus.debug", () => {
  beforeEach(() => window.localStorage.clear());

  it("mounts a frozen three-key surface on a LayerControl map", () => {
    const { map } = initFixture({});
    const debug = map.foliplus!.debug!;
    expect(debug).toBeDefined();
    expect(Object.keys(debug)).toEqual(["doc", "lastApply", "viewVersion"]);
    expect(Object.isFrozen(debug)).toBe(true);
  });

  it("records the applied command, the effect plan and the published version", () => {
    const { manager, map } = initFixture({
      data: [{ id: "overlay1", name: "Polygons", role: "overlay" }],
    });
    const debug = map.foliplus!.debug!;
    // Construction registers layers, so a record may already exist; the apply
    // below must replace it.
    const before = debug.lastApply();
    const versions: number[] = [];
    map.foliplus!.events.on(
      EVENTS.LAYER_VIEW_CHANGED,
      ({ version }: { version: number }) => versions.push(version),
    );

    reapply(manager);

    const record = debug.lastApply()!;
    expect(record).not.toBe(before);
    expect(Object.keys(record)).toEqual(["command", "effects", "revision", "ms"]);
    expect(record.command).toBe(COMMAND_TYPES.REAPPLY);
    // Identity, not equality: the record shares the one effect vocabulary.
    expect(record.effects).toBe(EFFECT_ORDER);
    expect(record.revision).toBe(debug.viewVersion());
    expect(record.ms).toBeGreaterThanOrEqual(0);
    expect(versions).toEqual([debug.viewVersion()]);
    // The record is frozen: the surface reports, a reader cannot rewrite history.
    expect(Object.isFrozen(record)).toBe(true);
    expect(() => {
      (record as unknown as { revision: number }).revision = 0;
    }).toThrow(TypeError);
    // The effect plan is the shared frozen vocabulary, not a per-call copy.
    expect(Object.isFrozen(record.effects)).toBe(true);
  });

  it("reads the live doc and keeps the last real apply across a no-op", () => {
    const { manager, map } = initFixture({});
    const debug = map.foliplus!.debug!;
    const doc = debug.doc();
    expect(debug.doc()).toBe(doc);

    const recordBefore = debug.lastApply();
    const versionBefore = debug.viewVersion();
    noopReapply(manager);
    expect(debug.viewVersion()).toBe(versionBefore);
    expect(debug.lastApply()).toBe(recordBefore);
    expect(debug.doc()).toBe(doc);

    reapply(manager);
    const applied = debug.doc();
    expect(applied).not.toBe(doc);
    // The surface hands out the controller's own doc, not a copy of it.
    expect(applied).toBe((manager as unknown as { orderDoc: unknown }).orderDoc);
    expect(debug.lastApply()).not.toBe(recordBefore);
  });

  it("unmounts on destroy", () => {
    const { manager, map } = initFixture({});
    expect(map.foliplus!.debug).toBeDefined();
    manager.destroy();
    expect(map.foliplus!.debug).toBeUndefined();
  });
});
