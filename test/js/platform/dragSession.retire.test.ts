// test/js/platform/dragSession.retire.test.ts — a live drag strongly owns its retire callback.
import { afterEach, describe, expect, it, vi } from "vitest";
import { beginDragSession } from "#platform/dragSession.js";

type Retire = (event: Event) => void;

// The retire slot is internal; discover its symbol instead of importing it.
const retireOf = (session: object): Retire | null => {
  const key = Reflect.ownKeys(session).find(k => typeof k === "symbol");
  if (typeof key !== "symbol") throw new Error("retire slot missing");
  return Reflect.get(session, key) as Retire | null;
};

// The mock keeps only WeakRefs to what dragSession registers. A strong array of
// the callbacks would keep the very object this test is trying to let GC claim.
const { refs } = vi.hoisted(() => ({
  refs: [] as Array<WeakRef<Retire>>,
}));

vi.mock("#platform/gesture.js", async () => {
  const actual =
    await vi.importActual<typeof import("#platform/gesture.js")>(
      "#platform/gesture.js",
    );
  return {
    ...actual,
    onGestureRetire: (retire: Retire) => {
      refs.push(new WeakRef(retire));
      return () => {};
    },
  };
});

/** V8 keeps a freshly dropped object alive until the job ends; turn the loop
 *  between GCs so the WeakRef is actually eligible to clear. */
const forceGc = async (): Promise<void> => {
  const gc = (globalThis as unknown as { gc?: () => void }).gc;
  await new Promise<void>(resolve => setImmediate(resolve));
  for (let i = 0; i < 5; i += 1) {
    gc!();
    await new Promise<void>(resolve => setImmediate(resolve));
  }
};

const hasGc = typeof (globalThis as unknown as { gc?: () => void }).gc === "function";
const gcDescribe = hasGc ? describe : describe.skip;

afterEach(() => {
  refs.length = 0;
});

describe("dragSession retire ownership", () => {
  it("holds the callback on the live session and clears it on end", () => {
    const session = beginDragSession(() => {});
    expect(typeof retireOf(session)).toBe("function");
    expect(refs).toHaveLength(1);

    session.end();

    expect(retireOf(session)).toBeNull();
    // Idempotent: a second end must not resurrect the holder.
    session.end();
    expect(retireOf(session)).toBeNull();
  });
});

gcDescribe("dragSession retire lifetime under GC", () => {
  it("keeps the registered callback alive while the session is live", async () => {
    const session = beginDragSession(() => {});
    expect(refs).toHaveLength(1);

    await forceGc();

    // gesture.ts stores only a WeakRef. Without the session's own strong slot
    // this deref is undefined and the blur interrupt silently stops working.
    expect(refs[0].deref()).toBeDefined();

    // Ending the drag clears the strong slot: no callback survives the end.
    session.end();
    await forceGc();
    expect(refs[0].deref()).toBeUndefined();
  });
});
