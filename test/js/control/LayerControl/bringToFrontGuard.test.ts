// test/js/control/LayerControl/bringToFrontGuard.test.ts - the shared patch's multi-holder lifecycle.
//
// The patch is a module-level refcount over L.Path.prototype.bringToFront: the
// first install wraps it, the last release restores it. The existing tests in
// controller.test.ts cover one/two holders and a throwing build; this file
// covers interleaved holders, nesting through a throw, repeat cycles and the
// documented limit of a duplicate release.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  uninstallBringToFrontPatch,
  withBringToFrontPatch,
} from "#control/LayerControl/bringToFrontGuard.js";

describe("bringToFrontGuard multi-holder lifecycle", () => {
  let proto: any;
  let base: any;

  beforeEach(() => {
    proto = window.L.Path.prototype;
    base = proto.bringToFront;
  });

  afterEach(() => {
    // Leave the module refcount at zero even when an assertion failed, then
    // restore the prototype the module captured.
    uninstallBringToFrontPatch();
    uninstallBringToFrontPatch();
    uninstallBringToFrontPatch();
    proto.bringToFront = base;
  });

  it("keeps one shared wrapper across holders and restores only at the last release", () => {
    withBringToFrontPatch(() => {});
    const afterFirst = proto.bringToFront;
    expect(afterFirst).not.toBe(base);
    withBringToFrontPatch(() => {});
    // Idempotent patch: the second holder reuses the same wrapper function.
    expect(proto.bringToFront).toBe(afterFirst);
    uninstallBringToFrontPatch();
    expect(proto.bringToFront).toBe(afterFirst); // first holder gone, second alive
    uninstallBringToFrontPatch();
    expect(proto.bringToFront).toBe(base);
  });

  it("three holders stay patched through interleaved releases", () => {
    withBringToFrontPatch(() => {});
    withBringToFrontPatch(() => {});
    withBringToFrontPatch(() => {});
    const patched = proto.bringToFront;
    expect(patched).not.toBe(base);
    uninstallBringToFrontPatch(); // release middle holder
    expect(proto.bringToFront).toBe(patched);
    uninstallBringToFrontPatch(); // release first holder
    expect(proto.bringToFront).toBe(patched);
    uninstallBringToFrontPatch(); // last holder
    expect(proto.bringToFront).toBe(base);
  });

  it("a throwing build releases only its own reference", () => {
    withBringToFrontPatch(() => {});
    const patched = proto.bringToFront;
    expect(() =>
      withBringToFrontPatch(() => {
        throw new Error("second build boom");
      }),
    ).toThrow("second build boom");
    // The surviving holder keeps the patch; the throw did not restore early.
    expect(proto.bringToFront).toBe(patched);
    uninstallBringToFrontPatch();
    expect(proto.bringToFront).toBe(base);
  });

  it("balances nested installs when the inner build throws", () => {
    const outer = (): void => {
      withBringToFrontPatch(() => {
        withBringToFrontPatch(() => {
          throw new Error("inner boom");
        });
      });
    };
    expect(outer).toThrow("inner boom");
    // Both references were released: no leftover patch.
    expect(proto.bringToFront).toBe(base);
  });

  it("repeated paired cycles always return to the original", () => {
    for (let i = 0; i < 3; i += 1) {
      withBringToFrontPatch(() => {});
      expect(proto.bringToFront).not.toBe(base);
      uninstallBringToFrontPatch();
      expect(proto.bringToFront).toBe(base);
    }
  });

  it("an extra release at zero is a no-op and does not steal a foreign patch", () => {
    const foreign = function foreignPatch(this: unknown) {
      return this;
    };
    proto.bringToFront = foreign;
    try {
      uninstallBringToFrontPatch();
      uninstallBringToFrontPatch();
      expect(proto.bringToFront).toBe(foreign); // still the foreign patch
    } finally {
      proto.bringToFront = base;
    }
  });

  it("a duplicate release from one holder restores early for the other (known limit)", () => {
    // Contract: each holder releases exactly once. The refcount cannot
    // attribute a release to an owner, so a double release lowers it twice.
    // This test records the consequence; it is not a desired behaviour.
    withBringToFrontPatch(() => {});
    withBringToFrontPatch(() => {});
    uninstallBringToFrontPatch();
    uninstallBringToFrontPatch(); // duplicate release from the first holder
    expect(proto.bringToFront).toBe(base);
    // The second holder's later release is a no-op at zero.
    uninstallBringToFrontPatch();
    expect(proto.bringToFront).toBe(base);
  });
});
