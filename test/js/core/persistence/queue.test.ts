// test/js/core/persistence/queue — ordered owner updates, debounce, the
// synchronous path and the retry/terminal-failure policy.
import { afterEach, describe, expect, it, vi } from "vitest";
import { persistenceKernelOf } from "#core/persistence/index.js";

const numberCodec = {
  parse: (raw: unknown): number => raw as number,
  serialize: (value: number): unknown => value,
};

/** A storage fake whose next `failures` writes are rejected; counters stay
 *  observable across a test's retries. */
const flakyStorage = (failures = 0) => {
  let remaining = failures;
  const store = new Map<string, unknown>();
  const counts = { writes: 0 };
  const port = {
    read: (): unknown => null,
    write: (key: string, value: unknown): boolean => {
      counts.writes += 1;
      if (remaining > 0) {
        remaining -= 1;
        return false;
      }
      store.set(key, structuredClone(value));
      return true;
    },
    remove: (): boolean => true,
  };
  return {
    port,
    store,
    counts,
    fail: (count: number): void => {
      remaining = count;
    },
  };
};

const openValue = (
  storage: ReturnType<typeof flakyStorage>,
  options: {
    debounceMs?: number;
    retryDelaysMs?: number[];
    onFailure?: (f: any) => void;
  } = {},
) => {
  const tag = {};
  const handle = persistenceKernelOf(
    {},
    {
      storage: storage.port,
      debounceMs: options.debounceMs ?? 5,
      retryDelaysMs: options.retryDelaysMs ?? [10, 20],
      ...(options.onFailure ? { onFailure: options.onFailure } : {}),
    },
  ).registerRecord<{ value: number; other: number }>({ key: "probe", version: 1 });
  return { handle, domain: handle.domain("value", numberCodec, tag), tag };
};

describe("persistence queue", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("coalesces consecutive updates of one owner and flushes them once", () => {
    vi.useFakeTimers();
    const storage = flakyStorage();
    const { handle, domain } = openValue(storage);
    domain.submit(value => (value ?? 0) + 1);
    domain.submit(value => (value ?? 0) + 1);
    expect(handle.stats().pending).toBe(1);
    expect(storage.counts.writes).toBe(0);
    vi.advanceTimersByTime(5);
    expect(storage.counts.writes).toBe(1);
    expect(handle.read()!.value).toBe(2);
    expect(handle.stats()).toMatchObject({ serializes: 1, writes: 1, pending: 0 });
  });

  it("rejects whole-domain updates across owners", () => {
    vi.useFakeTimers();
    const storage = flakyStorage();
    const failures: string[] = [];
    const { handle, domain: first } = openValue(storage, {
      onFailure: failure => failures.push(failure.error.message),
    });
    first.submit(value => (value ?? 0) + 1);
    const second = handle.domain("value", numberCodec);
    // A second owner makes the domain whole-domain-write-free: every entry
    // point throws synchronously instead of silently reporting later.
    expect(() => second.submit(value => (value ?? 0) + 10)).toThrow(/multi-owner/);
    expect(() => second.submitReplace(value => (value ?? 0) + 20)).toThrow(
      /multi-owner/,
    );
    expect(() => second.submitSync(value => (value ?? 0) + 30)).toThrow(/multi-owner/);
    expect(handle.stats().pending).toBe(1);
    vi.advanceTimersByTime(5);
    // The queued whole-domain write was accepted while single-owner, but the
    // second owner registered before it applied: the apply-time backstop
    // rejects it instead of letting it overwrite the new owner's future writes.
    expect(handle.read()?.value).toBeUndefined();
    expect(failures).toEqual([
      "[PersistenceRecord] persistence whole-domain write rejected for value: [PersistenceRecord] a multi-owner domain only accepts path writes",
    ]);
  });

  it("submitReplace collapses an owner's absolute patches to the last one", () => {
    const storage = flakyStorage();
    const { handle, domain } = openValue(storage);
    const applied: string[] = [];
    domain.submitReplace(value => {
      applied.push("first");
      return (value ?? 0) + 1;
    });
    domain.submitReplace(value => {
      applied.push("second");
      return (value ?? 0) + 10;
    });
    expect(handle.stats().pending).toBe(1);
    handle.flush();
    expect(applied).toEqual(["second"]);
    expect(handle.read()!.value).toBe(10);
  });

  it("keeps the submission order across domains", () => {
    vi.useFakeTimers();
    const storage = flakyStorage();
    const { handle, domain } = openValue(storage);
    const other = handle.domain("other", numberCodec);
    const log: string[] = [];
    domain.submit(value => {
      log.push("value-1");
      return (value ?? 0) + 1;
    });
    other.submit(value => {
      log.push("other-1");
      return (value ?? 0) + 1;
    });
    domain.submit(value => {
      log.push("value-2");
      return (value ?? 0) + 1;
    });
    vi.advanceTimersByTime(5);
    expect(log).toEqual(["value-1", "other-1", "value-2"]);
  });

  it("writes once per flush for every dirty domain", () => {
    const storage = flakyStorage();
    const { handle, domain } = openValue(storage);
    domain.submit(() => 1);
    handle.domain("other", numberCodec).submit(() => 2);
    expect(handle.flush()).toBe(true);
    expect(storage.counts.writes).toBe(1);
    expect(handle.read()).toEqual({ version: 1, value: 1, other: 2 });
    // Idempotent: nothing dirty, nothing written.
    expect(handle.flush()).toBe(true);
    expect(storage.counts.writes).toBe(1);
  });

  it("applies pending updates before a synchronous submit", () => {
    const storage = flakyStorage();
    const { domain } = openValue(storage);
    const seen: Array<number | undefined> = [];
    domain.submit(value => (value ?? 0) + 1);
    expect(
      domain.submitSync(value => {
        seen.push(value);
        return (value ?? 0) + 10;
      }),
    ).toBe(true);
    expect(seen).toEqual([1]);
    expect(storage.counts.writes).toBe(1);
  });

  it("retries a rejected write with backoff and keeps the authority", () => {
    vi.useFakeTimers();
    const storage = flakyStorage(2);
    const { handle, domain } = openValue(storage);
    domain.submit(() => 1);
    vi.advanceTimersByTime(5);
    expect(storage.counts.writes).toBe(1);
    expect(handle.read()!.value).toBe(1);
    vi.advanceTimersByTime(10);
    expect(storage.counts.writes).toBe(2);
    vi.advanceTimersByTime(20);
    expect(storage.counts.writes).toBe(3);
    expect(storage.store.get("probe")).toEqual({ version: 1, value: 1 });
    expect(handle.stats()).toMatchObject({ failures: 2, retries: 2 });
  });

  it("writes the latest authority on retry, not the payload of the failed attempt", () => {
    vi.useFakeTimers();
    const storage = flakyStorage(1);
    const { domain } = openValue(storage);
    domain.submit(() => 1);
    vi.advanceTimersByTime(5); // first write is rejected
    // A newer update lands while the write is retrying: the retry serializes
    // the authority it finds then, never a stale payload captured earlier.
    domain.submit(value => (value ?? 0) + 1);
    vi.advanceTimersByTime(10);
    expect(storage.store.get("probe")).toEqual({ version: 1, value: 2 });
  });

  it("reports one terminal failure, does not block later writes, and retries on manual flush", () => {
    vi.useFakeTimers();
    const storage = flakyStorage(99);
    const failures: any[] = [];
    const { handle, domain } = openValue(storage, {
      onFailure: failure => failures.push(failure),
    });
    domain.submit(() => 1);
    vi.advanceTimersByTime(5);
    vi.advanceTimersByTime(10);
    vi.advanceTimersByTime(20);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ key: "probe", attempts: 3 });
    expect(handle.read()!.value).toBe(1);
    // A later update gets a fresh budget and succeeds once storage recovers.
    storage.fail(0);
    domain.submit(value => (value ?? 0) + 1);
    vi.advanceTimersByTime(5);
    expect(storage.store.get("probe")).toEqual({ version: 1, value: 2 });
    // Manual flush after a terminal failure is also allowed to retry.
    storage.fail(1);
    domain.submit(value => (value ?? 0) + 1);
    vi.advanceTimersByTime(5);
    expect(handle.flush()).toBe(true);
    expect(storage.store.get("probe")).toEqual({ version: 1, value: 3 });
  });

  it("pins the accepted I6 retry schedule: 100ms, 1s, 10s, at most three retries", () => {
    vi.useFakeTimers();
    const storage = flakyStorage(99);
    const failures: any[] = [];
    const handle = persistenceKernelOf(
      {},
      {
        storage: storage.port,
        debounceMs: 100,
        onFailure: failure => failures.push(failure),
      },
    ).registerRecord<{ value: number }>({ key: "probe", version: 1 });
    const domain = handle.domain("value", numberCodec);
    domain.submit(() => 1);
    vi.advanceTimersByTime(100); // debounce -> first write fails
    expect(storage.counts.writes).toBe(1);
    vi.advanceTimersByTime(100); // retry 1
    expect(storage.counts.writes).toBe(2);
    vi.advanceTimersByTime(1000); // retry 2
    expect(storage.counts.writes).toBe(3);
    vi.advanceTimersByTime(10000); // retry 3 -> terminal
    expect(storage.counts.writes).toBe(4);
    vi.advanceTimersByTime(60000); // no fourth retry
    expect(storage.counts.writes).toBe(4);
    expect(failures).toHaveLength(1);
    expect(failures[0].attempts).toBe(4); // one initial write + three retries
    expect(handle.stats().retries).toBe(3);
  });

  it("a failing manual flush restarts the retry budget instead of staying terminal", () => {
    // After the terminal failure a manual flush is the owner's one way back:
    // it must reset the budget even when that write also fails, so the record
    // keeps retrying instead of being parked forever.
    vi.useFakeTimers();
    const storage = flakyStorage(99);
    const { handle, domain } = openValue(storage);
    domain.submit(() => 1);
    vi.advanceTimersByTime(5); // initial write fails
    vi.advanceTimersByTime(10); // retry 1
    vi.advanceTimersByTime(20); // retry 2 -> terminal
    expect(storage.counts.writes).toBe(3);
    expect(handle.flush()).toBe(false);
    expect(storage.counts.writes).toBe(4);
    // The restarted budget schedules the first retry again.
    vi.advanceTimersByTime(10);
    expect(storage.counts.writes).toBe(5);
  });

  it("a re-entrant failure hook keeps the retry chain bounded and parks the record", () => {
    // The terminal failure is reported just before the record is parked. An
    // owner hook that flushes synchronously re-enters the queue while the
    // outer call is still un-terminal: the inner manual flush restarts the
    // budget and schedules one retry, then the outer call parks the record.
    // The retry chain must stay bounded and end parked, not loop.
    vi.useFakeTimers();
    const storage = flakyStorage(99);
    let flushedFromHook = false;
    const handle = persistenceKernelOf(
      {},
      {
        storage: storage.port,
        debounceMs: 5,
        retryDelaysMs: [10, 20],
        onFailure: () => {
          if (flushedFromHook) return;
          flushedFromHook = true;
          handle.flush();
        },
      },
    ).registerRecord<{ value: number }>({ key: "probe", version: 1 });
    const domain = handle.domain("value", numberCodec);
    domain.submit(() => 1);
    vi.advanceTimersByTime(5); // initial write fails
    vi.advanceTimersByTime(10); // retry 1 fails
    vi.advanceTimersByTime(20); // retry 2 fails -> hook reflushes -> terminal
    expect(storage.counts.writes).toBe(4);
    expect(flushedFromHook).toBe(true);
    // The retry the inner flush scheduled still runs, and its own budget is
    // the fresh one, so it backs off once more before the record is parked.
    vi.advanceTimersByTime(10);
    expect(storage.counts.writes).toBe(5);
    vi.advanceTimersByTime(20);
    expect(storage.counts.writes).toBe(6);
    vi.advanceTimersByTime(1000);
    expect(storage.counts.writes).toBe(6);
    expect(handle.read()!.value).toBe(1);
  });

  it("a transaction after the terminal failure still runs and retries once", () => {
    // The transaction's read-merge flush is not owner-driven, so it starts
    // while the record is parked: it must not schedule a retry on its own.
    // Only its final manual flush restarts the budget.
    vi.useFakeTimers();
    const storage = flakyStorage(99);
    const { handle, domain, tag } = openValue(storage);
    domain.submit(() => 1);
    vi.advanceTimersByTime(5); // initial write fails
    vi.advanceTimersByTime(10); // retry 1 fails
    vi.advanceTimersByTime(20); // retry 2 fails -> terminal
    expect(storage.counts.writes).toBe(3);
    expect(
      handle.transaction(tx => {
        tx.domain("value", numberCodec, tag).submit(value => (value ?? 0) + 1);
      }),
    ).toBe(false);
    // The read-merge flush and the final flush each tried once; the authority
    // kept the staged update even though neither write landed.
    expect(storage.counts.writes).toBe(5);
    expect(handle.read()!.value).toBe(2);
    // Exactly one retry is pending, scheduled by the manual final flush; the
    // fresh budget then backs off once more and parks the record.
    vi.advanceTimersByTime(10);
    expect(storage.counts.writes).toBe(6);
    vi.advanceTimersByTime(20);
    expect(storage.counts.writes).toBe(7);
    vi.advanceTimersByTime(1000);
    expect(storage.counts.writes).toBe(7);
  });

  it("isolates one throwing reducer inside a merged owner update", () => {
    const storage = flakyStorage();
    const failures: any[] = [];
    const { handle, domain } = openValue(storage, {
      onFailure: failure => failures.push(failure),
    });
    domain.submit(() => 1);
    handle.flush();
    domain.submit(() => {
      throw new Error("boom");
    });
    domain.submit(value => (value ?? 0) + 2);
    handle.flush();
    expect(handle.read()!.value).toBe(3);
    expect(failures).toHaveLength(1);
    expect(failures[0].error.message).toMatch(/reducer failed for value/);
  });

  it("routes a throwing codec into the write-failure retry path", () => {
    vi.useFakeTimers();
    const storage = flakyStorage();
    let isRefusing = true;
    const codec = {
      parse: (raw: unknown): number => raw as number,
      serialize: (value: number): unknown => {
        if (isRefusing) throw new Error("codec boom");
        return value;
      },
    };
    const handle = persistenceKernelOf(
      {},
      { storage: storage.port, debounceMs: 5, retryDelaysMs: [10, 20] },
    ).registerRecord<{ value: number }>({ key: "probe", version: 1 });
    const domain = handle.domain("value", codec);
    domain.submit(() => 1);
    // A codec that refuses its own authority is a failed write, not an
    // exception out of the timer: the retry chain is armed and the authority
    // is untouched.
    vi.advanceTimersByTime(5);
    expect(storage.counts.writes).toBe(0);
    expect(handle.stats().retries).toBe(1);
    expect(handle.read()!.value).toBe(1);
    isRefusing = false;
    vi.advanceTimersByTime(10);
    expect(storage.store.get("probe")).toEqual({ version: 1, value: 1 });
  });

  it("reports the codec's own error as the terminal write failure", () => {
    vi.useFakeTimers();
    const storage = flakyStorage();
    const failures: any[] = [];
    const codec = {
      parse: (raw: unknown): number => raw as number,
      serialize: (): unknown => {
        throw new Error("codec boom");
      },
    };
    const handle = persistenceKernelOf(
      {},
      {
        storage: storage.port,
        debounceMs: 5,
        retryDelaysMs: [10, 20],
        onFailure: failure => failures.push(failure),
      },
    ).registerRecord<{ value: number }>({ key: "probe", version: 1 });
    handle.domain("value", codec).submit(() => 1);
    vi.advanceTimersByTime(5); // first write
    vi.advanceTimersByTime(10); // retry 1
    vi.advanceTimersByTime(20); // retry 2 -> terminal
    expect(failures).toHaveLength(1);
    expect(failures[0].error.message).toBe(
      "[PersistenceRecord] persistence write failed after retries: codec boom",
    );
    expect(failures[0].attempts).toBe(3);
  });
});
