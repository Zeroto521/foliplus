// test/js/core/persistence/record — the in-memory authority behind one
// registered record, exercised through the kernel's public capability.
//
// These tests target the authority's edge transitions rather than the happy
// path (kernel.test.ts owns that): epoch invalidation of captured updates, the
// codec/owner lifecycle, reducer isolation, and the rollback bookkeeping a
// failed transaction leaves behind.
import { describe, expect, it, vi } from "vitest";
import { persistenceKernelOf } from "#core/persistence/index.js";

/** Minimal in-memory port: JSON-shaped store, three boolean-returning methods. */
const memoryStorage = (seed: Record<string, unknown> = {}) => {
  const store = new Map<string, unknown>(Object.entries(seed));
  return {
    store,
    port: {
      read: (key: string): unknown =>
        store.has(key) ? structuredClone(store.get(key)) : null,
      write: (key: string, value: unknown): boolean => {
        store.set(key, structuredClone(value));
        return true;
      },
      remove: (key: string): boolean => store.delete(key),
    },
  };
};

const numberCodec = {
  parse: (raw: unknown): number => raw as number,
  serialize: (value: number): unknown => value,
};

describe("record authority", () => {
  it("discards a pending update when the record is dropped", () => {
    vi.useFakeTimers();
    try {
      const { port, store } = memoryStorage();
      const handle = persistenceKernelOf(
        {},
        { storage: port, debounceMs: 10 },
      ).registerRecord<{ value: number }>({ key: "probe", version: 1 });
      const domain = handle.domain("value", numberCodec);
      const applied = vi.fn(() => 1);
      domain.submit(applied);
      handle.delete();
      vi.advanceTimersByTime(10);
      // The drop clears the pending queue, so the already-scheduled flush
      // finds nothing to apply and writes nothing. (The epoch check itself is
      // pinned by the drop-inside-a-reducer test below, where the op is still
      // in the local batch when the epoch moves.)
      expect(applied).not.toHaveBeenCalled();
      expect(store.has("probe")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("skips a pending update whose domain lost its codec", () => {
    const { port, store } = memoryStorage();
    const handle = persistenceKernelOf({}, { storage: port }).registerRecord<{
      value: number;
    }>({ key: "probe", version: 1 });
    const domain = handle.domain("value", numberCodec);
    domain.submit(() => 1);
    // The last owner unloads the codec; the queued update can no longer apply.
    domain.dispose();
    expect(handle.flush()).toBe(true);
    expect(store.has("probe")).toBe(false);
    expect(handle.read()).toBeNull();
  });

  it("a drop from inside a reducer discards the rest of that flush", () => {
    const { port, store } = memoryStorage();
    const handle = persistenceKernelOf({}, { storage: port }).registerRecord<{
      value: number;
      other: number;
    }>({ key: "probe", version: 1 });
    const domain = handle.domain("value", numberCodec);
    const later = vi.fn((value: number | undefined) => (value ?? 0) + 2);
    // A second domain keeps the two updates in separate pending entries: the
    // drop runs inside the first one's reducer, before the second applies.
    domain.submit(() => {
      handle.delete();
      return 1;
    });
    handle.domain("other", numberCodec).submit(later);
    handle.flush();
    expect(later).not.toHaveBeenCalled();
    // The first reducer still changed the authority, so the flush that ran the
    // drop wrote it afterwards; the discarded update never contributed.
    expect(store.get("probe")).toEqual({ version: 1, value: 1 });
    expect(handle.read()).toEqual({ version: 1, value: 1 });
  });

  it("isolates a throwing reducer without reverting or swallowing its neighbours", () => {
    const { port } = memoryStorage();
    const failures: Array<{ message: string; event?: string; attempts: number }> = [];
    const handle = persistenceKernelOf(
      {},
      {
        storage: port,
        onFailure: failure =>
          failures.push({
            message: failure.error.message,
            event: failure.event,
            attempts: failure.attempts,
          }),
      },
    ).registerRecord<{ value: number }>({
      key: "probe",
      version: 1,
      failureEvent: "RECORD_WRITE_FAILED",
    });
    const domain = handle.domain("value", numberCodec);
    domain.submit(() => 1);
    handle.flush();
    domain.submit(value => (value ?? 0) + 2);
    domain.submit(() => {
      throw new Error("boom");
    });
    domain.submit(value => (value ?? 0) + 3);
    handle.flush();
    expect(handle.read()!.value).toBe(6);
    expect(failures).toEqual([
      {
        message: "[PersistenceRecord] persistence reducer failed for value: boom",
        event: "RECORD_WRITE_FAILED",
        attempts: 1,
      },
    ]);
  });

  it("a reducer that returns the same value changes nothing and writes nothing", () => {
    const { port, store } = memoryStorage();
    const handle = persistenceKernelOf({}, { storage: port }).registerRecord<{
      value: number;
    }>({ key: "probe", version: 1 });
    const domain = handle.domain("value", numberCodec);
    domain.submit(() => 1);
    handle.flush();
    // Identity (same reference) updates are not changes: no dirty state, no
    // second write, and the authority keeps its value.
    domain.submit(value => value);
    expect(handle.flush()).toBe(true);
    expect(handle.read()).toEqual({ version: 1, value: 1 });
    expect(store.get("probe")).toEqual({ version: 1, value: 1 });
  });

  it("reports a non-Error reducer throw without a cause", () => {
    const { port } = memoryStorage();
    const failures: Error[] = [];
    const handle = persistenceKernelOf(
      {},
      { storage: port, onFailure: failure => failures.push(failure.error) },
    ).registerRecord<{ value: number }>({ key: "probe", version: 1 });
    const domain = handle.domain("value", numberCodec);
    domain.submit(() => {
      // eslint-disable-next-line no-throw-literal -- pinning the non-Error catch path
      throw "plain string";
    });
    handle.flush();
    expect(failures).toHaveLength(1);
    expect(failures[0]!.message).toBe(
      "[PersistenceRecord] persistence reducer failed for value",
    );
    expect(failures[0]!.cause).toBeUndefined();
  });

  it("keeps working when the owner's failure hook throws", () => {
    const { port } = memoryStorage();
    const handle = persistenceKernelOf(
      {},
      {
        storage: port,
        onFailure: () => {
          throw new Error("broken hook");
        },
      },
    ).registerRecord<{ value: number }>({ key: "probe", version: 1 });
    const domain = handle.domain("value", numberCodec);
    domain.submit(() => 1);
    handle.flush();
    domain.submit(value => (value ?? 0) + 2);
    handle.flush();
    // The hook's throw never reaches the record: the update still landed.
    expect(handle.read()!.value).toBe(3);
  });

  it("keeps a domain dirty before the transaction dirty after its rollback", () => {
    const { port, store } = memoryStorage();
    const handle = persistenceKernelOf({}, { storage: port }).registerRecord<{
      a: number;
      b: number;
    }>({ key: "probe", version: 1 });
    handle.domain("a", numberCodec).submit(() => 1);
    handle.flush();
    expect(
      handle.transaction(tx => {
        tx.domain("a", numberCodec, {}).submit(() => 99);
        tx.domain("b", numberCodec, {}).submit(() => {
          throw new Error("rollback");
        });
      }),
    ).toBe(false);
    // `a` was dirty before the transaction, so the rollback keeps it dirty;
    // `b` only became dirty inside it, so the rollback clears it.
    expect(handle.read()).toEqual({ version: 1, a: 1 });
    expect(handle.flush()).toBe(true);
    expect(store.get("probe")).toEqual({ version: 1, a: 1 });
  });

  it("keeps a domain that was already dirty when the transaction began", () => {
    // The transaction's read-merge flush cannot write here, so the pending
    // update stays dirty across the snapshot: the rollback must keep it.
    vi.useFakeTimers();
    try {
      const store = new Map<string, unknown>();
      let isAccepting = false;
      const port = {
        read: (key: string): unknown =>
          store.has(key) ? structuredClone(store.get(key)) : null,
        write: (key: string, value: unknown): boolean => {
          if (!isAccepting) return false;
          store.set(key, structuredClone(value));
          return true;
        },
        remove: (key: string): boolean => store.delete(key),
      };
      const handle = persistenceKernelOf({}, { storage: port }).registerRecord<{
        a: number;
        b: number;
      }>({ key: "probe", version: 1 });
      const tag = {};
      handle.domain("a", numberCodec, tag).submit(() => 1);
      expect(
        handle.transaction(tx => {
          tx.domain("a", numberCodec, tag).submit(() => 99);
          tx.domain("b", numberCodec, {}).submit(() => {
            throw new Error("rollback");
          });
        }),
      ).toBe(false);
      // `a`'s pre-transaction update is still the authority and still dirty.
      expect(handle.read()).toEqual({ version: 1, a: 1 });
      isAccepting = true;
      expect(handle.flush()).toBe(true);
      expect(store.get("probe")).toEqual({ version: 1, a: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("backs up a domain first registered inside a transaction reducer", () => {
    const { port, store } = memoryStorage();
    const failures: string[] = [];
    const handle = persistenceKernelOf(
      {},
      { storage: port, onFailure: failure => failures.push(failure.error.message) },
    ).registerRecord<{ a: number; b: number }>({ key: "probe", version: 1 });
    const tag = {};
    handle.domain("a", numberCodec, tag).submit(() => 1);
    handle.flush();
    expect(
      handle.transaction(tx => {
        tx.domain("a", numberCodec, tag).submit(() => {
          // Registers and stages `b` while the transaction is already
          // applying, so `b` has no snapshot when the apply loop reaches it.
          tx.domain("b", numberCodec, {}).submit(() => {
            throw new Error("b failed");
          });
          return 2;
        });
      }),
    ).toBe(false);
    // The rollback restored `b` to the value the lazy snapshot saw (nothing):
    // without that snapshot `b` would keep a value the transaction never
    // committed.
    expect(handle.read()).toEqual({ version: 1, a: 1 });
    expect(failures).toEqual([
      "[PersistenceKernel] persistence transaction failed: b failed",
    ]);
    expect(handle.flush()).toBe(true);
    expect(store.get("probe")).toEqual({ version: 1, a: 1 });
    // A later owner can still write `b` cleanly.
    handle.domain("b", numberCodec).submit(() => 5);
    expect(handle.flush()).toBe(true);
    expect(store.get("probe")).toEqual({ version: 1, a: 1, b: 5 });
  });

  it("counts an unreadable leftover domain as state when storage is already empty", () => {
    const seeded = { version: 1, opaque: { kept: true } };
    const { port, store } = memoryStorage({ probe: seeded });
    const handle = persistenceKernelOf({}, { storage: port }).registerRecord({
      key: "probe",
      version: 1,
    });
    // Remove the stored key behind the record's back: storage.remove now
    // reports false, so only the loaded raw domain can make the drop succeed.
    store.delete("probe");
    expect(handle.delete()).toBe(true);
    expect(handle.read()).toBeNull();
  });

  it("counts a never-written value as state when the drop cannot remove anything", () => {
    // The write is rejected, so nothing reached storage and remove reports
    // false; the in-memory authority held a value, so the drop still succeeds.
    vi.useFakeTimers();
    try {
      const store = new Map<string, unknown>();
      const port = {
        read: (): unknown => null,
        write: (): boolean => false,
        remove: (key: string): boolean => store.delete(key),
      };
      const handle = persistenceKernelOf({}, { storage: port }).registerRecord<{
        value: number;
      }>({ key: "probe", version: 1 });
      expect(handle.domain("value", numberCodec).submitSync(() => 5)).toBe(false);
      expect(handle.delete()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("skips a staged update whose domain an earlier reducer disposed", () => {
    // A reducer is supposed to be pure, but nothing stops it from disposing
    // its own domain handle. That unloads the codec mid-transaction, so the
    // next staged entry for the domain must be skipped instead of crashing,
    // and the envelope keeps the raw value captured at dispose time.
    const { port, store } = memoryStorage();
    const handle = persistenceKernelOf({}, { storage: port }).registerRecord<{
      value: number;
    }>({ key: "probe", version: 1 });
    const tag = {};
    const owner = handle.domain("value", numberCodec, tag);
    owner.submit(() => 1);
    handle.flush();
    expect(
      handle.transaction(tx => {
        tx.domain("value", numberCodec, tag).submit(value => {
          owner.dispose();
          return (value ?? 0) + 1;
        });
        tx.domain("value", numberCodec, tag).submit(value => (value ?? 0) + 10);
      }),
    ).toBe(true);
    // The dispose serialized the authority (1) before the second staged
    // update could apply, so the committed envelope is 1, not 12.
    expect(store.get("probe")).toEqual({ version: 1, value: 1 });
    expect(handle.read()).toEqual({ version: 1, value: 1 });
  });

  it("seals the authority root so a read cannot mutate it behind the kernel", () => {
    const { port, store } = memoryStorage();
    const handle = persistenceKernelOf({}, { storage: port }).registerRecord<{
      list: number[];
    }>({ key: "probe", version: 1 });
    const domain = handle.domain("list", {
      parse: (raw: unknown): number[] | undefined =>
        Array.isArray(raw) ? (raw as number[]) : undefined,
      serialize: (value: number[]): unknown => value,
    });
    domain.submit(() => [1]);
    expect(handle.flush()).toBe(true);
    const view = domain.read()!;
    // The read is the authority itself (zero copy, stable identity), so its
    // root is frozen: an accidental push cannot change the document without a
    // dirty mark.
    expect(Object.isFrozen(view)).toBe(true);
    expect(() => view.push(2)).toThrow(TypeError);
    domain.submit(list => [...(list ?? []), 3]);
    expect(handle.flush()).toBe(true);
    expect(store.get("probe")).toEqual({ version: 1, list: [1, 3] });
    // The record-level envelope is an observation with the same boundary.
    expect(Object.isFrozen(handle.read())).toBe(true);
  });

  it("never lets a codec throw out of teardown", () => {
    const { port } = memoryStorage();
    const failures: string[] = [];
    const handle = persistenceKernelOf(
      {},
      { storage: port, onFailure: failure => failures.push(failure.error.message) },
    ).registerRecord<{ value: number }>({ key: "probe", version: 1 });
    let calls = 0;
    const domain = handle.domain("value", {
      parse: (raw: unknown): number => raw as number,
      serialize: (value: number): unknown => {
        calls += 1;
        if (calls > 1) throw new Error("teardown boom");
        return value;
      },
    });
    domain.submit(() => 1);
    expect(handle.flush()).toBe(true);
    // The last release serializes the live value back to raw. A refusing
    // codec is reported and the handle still unloads: teardown never throws.
    domain.dispose();
    expect(failures).toEqual([
      "[PersistenceRecord] persistence serialize failed for value: teardown boom",
    ]);
  });

  it("does not run a codec for a domain whose record is already gone", () => {
    const { port } = memoryStorage();
    const serialized: number[] = [];
    const handle = persistenceKernelOf({}, { storage: port }).registerRecord<{
      value: number;
    }>({ key: "probe", version: 1 });
    const domain = handle.domain("value", {
      parse: (raw: unknown): number => raw as number,
      serialize: (value: number): number => {
        serialized.push(value);
        return value;
      },
    });
    domain.submit(() => 1);
    expect(handle.flush()).toBe(true);
    handle.dispose();
    // The record is torn down: a late handle release must not run owner code
    // again (nothing could ever write its result).
    domain.dispose();
    expect(serialized).toEqual([1]);
  });

  it("seals plain and null-prototype roots but leaves class instances alone", () => {
    const { port } = memoryStorage();
    const identity = {
      parse: (raw: unknown): unknown => raw,
      serialize: (value: unknown): unknown => value,
    };
    const handle = persistenceKernelOf({}, { storage: port }).registerRecord<{
      plain: unknown;
      bare: unknown;
      exotic: unknown;
    }>({ key: "probe", version: 1 });
    const plain = handle.domain("plain", identity);
    const bare = handle.domain("bare", identity);
    const exotic = handle.domain("exotic", identity);
    plain.submit(() => ({ a: 1 }));
    bare.submit(() => Object.assign(Object.create(null) as object, { a: 1 }));
    exotic.submit(() => new Map([["a", 1]]));
    expect(handle.flush()).toBe(true);
    expect(Object.isFrozen(plain.read())).toBe(true);
    // A null-prototype root is still plain data: it is sealed too.
    expect(Object.isFrozen(bare.read())).toBe(true);
    // A class instance is not plain data: the kernel never freezes an owner's
    // object (its internal state must stay writable).
    expect(Object.isFrozen(exotic.read())).toBe(false);
  });

  // Documented-but-unreachable defensive branches. The two record.ts lookups
  // are labeled at the source (`// type-enforced:` + `/* v8 ignore next */`);
  // the rest stay documented here because the v8-ignore guard caps one file at
  // three directives and the remaining branches are not from this change.
  // - record.ts:460 (`disposeDomain` early return): the only caller is a
  //   domain handle's own dispose (kernel.ts:220), which guards a second call
  //   with its `disposed` flag, and a handle always registered its domain, so
  //   neither `domain === undefined` nor `owners === 0` can happen.
  // - record.ts:901 (`writeRecordState` empty-dirty early return): its only
  //   production caller is queue.ts:142, which checks `dirty.size` first.
});
