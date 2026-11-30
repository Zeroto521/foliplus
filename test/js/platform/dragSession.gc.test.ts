// test/js/platform/dragSession.gc.test.ts — a blurred drag survives forced GC.
import { afterEach, describe, expect, it, vi } from "vitest";
import { beginDragSession } from "#platform/dragSession.js";

const live: Array<{ end: () => void }> = [];
const hasGc = typeof (globalThis as unknown as { gc?: () => void }).gc === "function";
const gcDescribe = hasGc ? describe : describe.skip;

const forceGc = async (): Promise<void> => {
  const gc = (globalThis as unknown as { gc?: () => void }).gc;
  await new Promise<void>(resolve => setImmediate(resolve));
  for (let i = 0; i < 5; i += 1) {
    gc!();
    await new Promise<void>(resolve => setImmediate(resolve));
  }
};

afterEach(() => {
  for (const session of live.splice(0)) session.end();
});

gcDescribe("dragSession interrupt after GC", () => {
  it("still ends on blur after the callback could have been collected", async () => {
    const onEnd = vi.fn();
    const session = beginDragSession(onEnd);
    live.push(session);

    await forceGc();
    window.dispatchEvent(new Event("blur"));

    expect(session.active).toBe(false);
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it("stays idempotent when several interrupts follow one GC", async () => {
    const onEnd = vi.fn();
    const session = beginDragSession(onEnd);
    live.push(session);

    await forceGc();
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("blur"));
    document.dispatchEvent(new Event("visibilitychange"));

    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(session.active).toBe(false);
  });

  it("holds no registration after an explicit end following GC", async () => {
    const onEnd = vi.fn();
    const session = beginDragSession(onEnd);
    live.push(session);

    await forceGc();
    session.end();
    window.dispatchEvent(new Event("blur"));

    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(session.active).toBe(false);
  });
});
