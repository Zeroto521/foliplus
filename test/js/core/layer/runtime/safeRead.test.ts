// test/js/core/layer/runtime/safeRead — one guarded read for hostile third-party objects.
import { describe, expect, it } from "vitest";
import { safeRead } from "#core/layer/runtime/safeRead.js";

describe("safeRead", () => {
  it("returns the value of a healthy read", () => {
    expect(safeRead(() => 42)).toBe(42);
    expect(safeRead(() => "x")).toBe("x");
  });

  it("keeps falsy values: they are answers, not failures", () => {
    expect(safeRead(() => 0)).toBe(0);
    expect(safeRead(() => "")).toBe("");
    expect(safeRead(() => false)).toBe(false);
    expect(safeRead(() => undefined)).toBeUndefined();
  });

  it("answers undefined when a hostile getter throws", () => {
    const hostile = new Proxy(
      {},
      {
        get() {
          throw new Error("getter boom");
        },
      },
    );
    expect(safeRead(() => (hostile as { x?: number }).x)).toBeUndefined();
  });

  it("swallows a non-Error throw too", () => {
    // A hostile getter can throw anything; safeRead catches the throw, not
    // just Error instances, so the test has to throw a non-Error on purpose.
    const hostile = (): number => {
      // eslint-disable-next-line no-throw-literal -- pinning the non-Error catch path
      throw "string boom";
    };
    expect(safeRead(hostile)).toBeUndefined();
  });

  it("calls the read exactly once", () => {
    let calls = 0;
    safeRead(() => {
      calls += 1;
      return 1;
    });
    expect(calls).toBe(1);
  });
});
