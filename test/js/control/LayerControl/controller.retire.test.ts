// test/js/control/LayerControl/controller.retire.test.ts - isRetired asks entry
// identity, not a permanent id ban: the same id may come back as a new entry.
import { asDouble } from "#test/fixture.js";
import {
  createLayerControllerFixture,
  teardownLayerControllerFixture,
} from "./controller.fixture.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LayerController } from "#control/LayerControl/controller.js";

describe("LayerController isRetired", () => {
  let manager: LayerController;

  beforeEach(() => {
    ({ manager } = createLayerControllerFixture());
  });

  afterEach(() => {
    teardownLayerControllerFixture(manager);
  });

  /** The private predicate every notify asks before touching its entry. The
   *  cast is the test convention for a private member (see controller.repair). */
  const isRetired = (id: string, entry: unknown): boolean =>
    asDouble<{ isRetired(id: string, entry: unknown): boolean }>(manager).isRetired(
      id,
      entry,
    );
  const entryOf = (id: string): unknown =>
    (
      manager as unknown as { layerRegistry: { get(id: string): unknown } }
    ).layerRegistry.get(id);

  it("retires an entry by identity, not by a permanent id ban", () => {
    const first = entryOf("overlay1");
    expect(first).toBeDefined();
    expect(isRetired("overlay1", first)).toBe(false);

    manager.unregisterLayer("overlay1");
    expect(isRetired("overlay1", first)).toBe(true);

    manager.registerLayer({ id: "overlay1", name: "Points", role: "overlay" });
    const second = entryOf("overlay1");
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
    // The id is live again: the old entry stays retired, its replacement does not.
    expect(isRetired("overlay1", first)).toBe(true);
    expect(isRetired("overlay1", second)).toBe(false);
  });

  it("retires every entry once the control is destroyed", () => {
    const entry = entryOf("overlay1");
    expect(isRetired("overlay1", entry)).toBe(false);
    manager.destroy();
    expect(isRetired("overlay1", entry)).toBe(true);
  });

  it("the destroyed flag alone retires an entry the registry still answers", () => {
    const entry = entryOf("overlay1");
    // destroy() also clears the registry, so the test above cannot tell the
    // flag term from the identity term. Pin the flag's own term while the
    // registry still maps the id, so each half of the predicate is observable.
    manager.isDestroyed = true;
    try {
      expect(isRetired("overlay1", entry)).toBe(true);
    } finally {
      manager.isDestroyed = false;
    }
  });
});
