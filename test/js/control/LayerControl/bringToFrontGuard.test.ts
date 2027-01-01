// test/js/control/LayerControl/bringToFrontGuard.test.ts - the shared patch's multi-holder lifecycle.
//
// The patch is a module-level refcount over L.Path.prototype.bringToFront: the
// first acquire wraps it, the last dispose restores it. Each holder owns an
// idempotent dispose closure, so a duplicate or late dispose can never lower
// another holder's reference, and a foreign patch installed meanwhile is never
// clobbered. This file covers interleaved holders, nesting through a throw,
// repeat cycles, duplicate/late disposes, foreign patches and the no-leak pin.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withBringToFrontPatch } from "#control/LayerControl/bringToFrontGuard.js";

type Disposer = () => void;

describe("bringToFrontGuard multi-holder lifecycle", () => {
  let proto: any;
  let base: any;
  /** Disposers acquired in the current test; afterEach drains them so a failed
   *  assertion cannot leave the refcount installed for the next test. */
  let held: Disposer[] = [];

  const hold = (): Disposer => {
    const { dispose } = withBringToFrontPatch(() => {});
    held.push(dispose);
    return dispose;
  };

  beforeEach(() => {
    proto = window.L.Path.prototype;
    base = proto.bringToFront;
    held = [];
  });

  afterEach(() => {
    for (const dispose of held.splice(0).reverse()) dispose();
    const restored = proto.bringToFront === base;
    // A test may have parked a foreign function on the prototype; restore the
    // captured original regardless, so the next test starts clean.
    proto.bringToFront = base;
    // Do not hide a refcount that never reached zero behind the forced restore.
    expect(restored, "the refcount did not return the original bringToFront").toBe(
      true,
    );
  });

  it("keeps one shared wrapper across holders and restores only at the last dispose", () => {
    const first = hold();
    const afterFirst = proto.bringToFront;
    expect(afterFirst).not.toBe(base);
    hold();
    // Idempotent patch: the second holder reuses the same wrapper function.
    expect(proto.bringToFront).toBe(afterFirst);
    first();
    expect(proto.bringToFront).toBe(afterFirst); // first holder gone, second alive
  });

  it("three holders stay patched through interleaved disposes", () => {
    const a = hold();
    const b = hold();
    const c = hold();
    const patched = proto.bringToFront;
    expect(patched).not.toBe(base);
    b(); // dispose middle holder
    expect(proto.bringToFront).toBe(patched);
    a(); // dispose first holder
    expect(proto.bringToFront).toBe(patched);
    c(); // last holder
    expect(proto.bringToFront).toBe(base);
  });

  it("a throwing build disposes only its own reference", () => {
    hold();
    const patched = proto.bringToFront;
    expect(() =>
      withBringToFrontPatch(() => {
        throw new Error("second build boom");
      }),
    ).toThrow("second build boom");
    // The surviving holder keeps the patch; the throw did not restore early.
    expect(proto.bringToFront).toBe(patched);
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
    // Both references were disposed: no leftover patch.
    expect(proto.bringToFront).toBe(base);
  });

  it("repeated paired cycles always return to the original", () => {
    for (let i = 0; i < 3; i += 1) {
      const dispose = hold();
      expect(proto.bringToFront).not.toBe(base);
      dispose();
      expect(proto.bringToFront).toBe(base);
    }
  });

  it("a duplicate dispose from one holder is idempotent and keeps the other", () => {
    const first = hold();
    const second = hold();
    first();
    first(); // duplicate dispose from the same holder
    expect(proto.bringToFront).not.toBe(base); // second holder still patched
    second();
    expect(proto.bringToFront).toBe(base);
  });

  it("a late dispose after a catch does not steal a newer holder's patch", () => {
    // The build registered its dispose, then threw: the wrapper's catch
    // disposes it, and teardown later disposes the same closure again.
    const early = hold();
    early(); // catch dispose
    hold(); // a newer holder (another map's control) installs again
    const patched = proto.bringToFront;
    early(); // late dispose from the failed build's teardown
    expect(proto.bringToFront).toBe(patched);
  });

  it("preserves a foreign patch installed while the guard held the prototype", () => {
    const dispose = hold();
    const foreign = function foreignPatch(this: unknown) {
      return this;
    };
    proto.bringToFront = foreign;
    dispose();
    expect(proto.bringToFront).toBe(foreign);
    proto.bringToFront = base; // clean for afterEach
  });

  it("nested holders dispose independently in either order", () => {
    const outer = hold();
    const inner = hold();
    outer();
    expect(proto.bringToFront).not.toBe(base);
    inner();
    expect(proto.bringToFront).toBe(base);

    const againOuter = hold();
    const againInner = hold();
    againInner();
    expect(proto.bringToFront).not.toBe(base);
    againOuter();
    expect(proto.bringToFront).toBe(base);
  });

  it("leaves the refcount at rest, so a fresh pair still restores", () => {
    // Runs after the matrix: if any earlier scenario leaked a reference, this
    // install would push the count above one and the dispose would leave the
    // patch installed.
    const dispose = hold();
    dispose();
    expect(proto.bringToFront).toBe(base);
  });
});
