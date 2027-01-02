// test/js/core/persistence/kernel — the generic registry: one read per record,
// typed domain capabilities, raw passthrough and per-map isolation.
import { asInvalidInput } from "#test/fixture.js";
import { describe, expect, it, vi } from "vitest";
import { type DomainHandle, persistenceKernelOf } from "#core/persistence/index.js";

/** One record's storage fake with observable I/O counters. It clones on the
 *  boundary exactly like JSON storage, so a test that passes by reference
 *  proves the kernel did not deep-copy on its own. */
const memoryStorage = (seed: Record<string, unknown> = {}) => {
  const store = new Map<string, unknown>(Object.entries(seed));
  const counts = { reads: 0, writes: 0, removes: 0 };
  const port = {
    read: (key: string): unknown => {
      counts.reads += 1;
      return store.has(key) ? structuredClone(store.get(key)) : null;
    },
    write: (key: string, value: unknown): boolean => {
      counts.writes += 1;
      store.set(key, structuredClone(value));
      return true;
    },
    remove: (key: string): boolean => {
      counts.removes += 1;
      return store.delete(key);
    },
  };
  return { port, store, counts };
};

const identityCodec = {
  parse: (raw: unknown): unknown => raw,
  serialize: (value: unknown): unknown => value,
};

const numberCodec = {
  parse: (raw: unknown): number => raw as number,
  serialize: (value: number): unknown => value,
};

const treeCodec = {
  parse: (raw: unknown): Record<string, unknown> | undefined =>
    raw !== null && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : undefined,
  serialize: (value: Record<string, unknown>): unknown => value,
};

describe("persistence kernel", () => {
  it("reads one record once and gates it on the one envelope version", () => {
    const map = {};
    const { port, counts } = memoryStorage({
      probe: { version: 2, order: { nodes: {} }, ui: { isPanelOpen: true } },
    });
    const handle = persistenceKernelOf(map, { storage: port }).registerRecord<{
      order: unknown;
      ui: unknown;
    }>({ key: "probe", version: 2 });
    expect(counts.reads).toBe(1);
    expect(handle.read()).toEqual({
      version: 2,
      order: { nodes: {} },
      ui: { isPanelOpen: true },
    });
    for (let i = 0; i < 100; i += 1) handle.read();
    // Hot reads are the in-memory authority: never another storage read.
    expect(counts.reads).toBe(1);
    persistenceKernelOf(map).registerRecord({ key: "probe", version: 2 });
    expect(counts.reads).toBe(1);
  });

  it("treats another version as absent and refuses a conflicting re-registration", () => {
    const { port } = memoryStorage({ probe: { version: 1, order: { nodes: {} } } });
    const handle = persistenceKernelOf({}, { storage: port }).registerRecord({
      key: "probe",
      version: 2,
    });
    expect(handle.read()).toBeNull();
    const map = {};
    const kernel = persistenceKernelOf(map, { storage: port });
    kernel.registerRecord({ key: "conflict", version: 2 });
    expect(() => kernel.registerRecord({ key: "conflict", version: 3 })).toThrow(
      /^\[PersistenceKernel\] record "conflict" is already registered at version 2/,
    );
  });

  it("parses a registered domain once and shares the codec between owners", () => {
    const { port } = memoryStorage({
      probe: { version: 1, intent: { renamedNames: {} } },
    });
    const handle = persistenceKernelOf({}, { storage: port }).registerRecord<{
      intent: unknown;
    }>({ key: "probe", version: 1 });
    const parse = vi.fn((raw: unknown) => raw);
    const codec = { parse, serialize: (value: unknown) => value };
    const first = handle.domain("intent", codec);
    expect(parse).toHaveBeenCalledTimes(1);
    const second = handle.domain("intent", codec);
    expect(parse).toHaveBeenCalledTimes(1);
    expect(second.read()).toBe(first.read());
    expect(() => handle.domain("intent", { ...codec })).toThrow(/codec conflict/);
  });

  it("carries an unregistered domain verbatim without deep-copying it", () => {
    const { port, store } = memoryStorage({
      probe: { version: 2, ui: { foldedRoles: { overlay: true } }, intent: { n: 1 } },
    });
    const seen: unknown[] = [];
    const capture = {
      ...port,
      write: (key: string, value: unknown) => {
        seen.push(value);
        return port.write(key, value);
      },
    };
    const kernel = persistenceKernelOf({}, { storage: capture });
    const handle = kernel.registerRecord<{ intent: unknown; ui: unknown }>({
      key: "probe",
      version: 2,
    });
    const loadedUi = handle.read()!.ui;
    handle.domain("intent", identityCodec).submit(() => ({ n: 2 }));
    expect(handle.flush()).toBe(true);
    const envelope = seen[0] as Record<string, unknown>;
    // Raw passthrough is a reference: the kernel never clones a slice it does
    // not own.
    expect(envelope.ui).toBe(loadedUi);
    expect(store.get("probe")).toEqual({
      version: 2,
      ui: { foldedRoles: { overlay: true } },
      intent: { n: 2 },
    });
  });

  it("drops an unparsable slice and counts the miss instead of throwing", () => {
    const { port } = memoryStorage({ probe: { version: 1, intent: { bad: true } } });
    const handle = persistenceKernelOf({}, { storage: port }).registerRecord<{
      intent: unknown;
      other: unknown;
    }>({ key: "probe", version: 1 });
    const intent = handle.domain("intent", {
      parse: () => undefined,
      serialize: (value: unknown) => value,
    });
    expect(intent.read()).toBeUndefined();
    expect(handle.stats().parseMisses).toBe(1);
    handle.domain("other", identityCodec).submit(() => "kept");
    expect(handle.flush()).toBe(true);
    expect(handle.read()).toEqual({ version: 1, other: "kept" });
  });

  it("unloads the last owner's codec but keeps its slice opaque", () => {
    const raw = { renamedNames: { a: "b" } };
    const { port, store } = memoryStorage({ probe: { version: 1, intent: raw } });
    const handle = persistenceKernelOf({}, { storage: port }).registerRecord<{
      intent: unknown;
      ui: unknown;
    }>({ key: "probe", version: 1 });
    const parse = vi.fn((value: unknown): unknown => value);
    const codec = { parse, serialize: (value: unknown): unknown => value };
    const owner = handle.domain("intent", codec);
    expect(parse).toHaveBeenCalledTimes(1);
    owner.dispose();
    expect(owner.read()).toBeUndefined();
    // Another domain writes: the unloaded slice is still carried verbatim.
    handle.domain("ui", identityCodec).submit(() => ({ isPanelOpen: true }));
    expect(handle.flush()).toBe(true);
    expect((store.get("probe") as Record<string, unknown>).intent).toEqual(raw);
    // A later owner parses the preserved slice again, exactly once.
    const again = handle.domain("intent", codec);
    expect(parse).toHaveBeenCalledTimes(2);
    expect(again.read()).toEqual(raw);
  });

  it("commits a transaction atomically and rolls back a throwing one", () => {
    const { port, store } = memoryStorage({
      probe: { version: 1, order: { rank: 1 }, intent: { n: 1 } },
    });
    const handle = persistenceKernelOf({}, { storage: port }).registerRecord<{
      order: { rank: number };
      intent: { n: number };
    }>({ key: "probe", version: 1 });
    const orderCodec = {
      parse: (value: unknown) => value as { rank: number },
      serialize: (value: { rank: number }) => value,
    };
    const intentCodec = {
      parse: (value: unknown) => value as { n: number },
      serialize: (value: { n: number }) => value,
    };
    expect(
      handle.transaction(tx => {
        tx.domain("order", orderCodec, {}).submit(doc => ({
          rank: (doc?.rank ?? 0) + 10,
        }));
        tx.domain("intent", intentCodec, {}).submit(doc => ({ n: (doc?.n ?? 0) + 10 }));
      }),
    ).toBe(true);
    expect(handle.read()).toEqual({
      version: 1,
      order: { rank: 11 },
      intent: { n: 11 },
    });
    const before = store.get("probe");
    expect(
      handle.transaction(tx => {
        tx.domain("order", orderCodec, {}).submit(() => ({ rank: 99 }));
        tx.domain("intent", intentCodec, {}).submit(() => {
          throw new Error("boom");
        });
      }),
    ).toBe(false);
    expect(handle.read()).toEqual({
      version: 1,
      order: { rank: 11 },
      intent: { n: 11 },
    });
    expect(store.get("probe")).toEqual(before);
  });

  it("a transaction needs an object writer tag", () => {
    const { port } = memoryStorage();
    const handle = persistenceKernelOf({}, { storage: port }).registerRecord<{
      value: number;
    }>({ key: "tx-tag", version: 1 });
    for (const tag of [null, "tag", 7]) {
      expect(
        handle.transaction(tx => {
          tx.domain(
            "value",
            numberCodec,
            asInvalidInput<Parameters<typeof tx.domain>[2]>(tag),
          );
        }),
        String(tag),
      ).toBe(false);
    }
  });

  it("rejects a whole-domain transaction write once a second owner joins", () => {
    const { port } = memoryStorage();
    const handle = persistenceKernelOf({}, { storage: port }).registerRecord<{
      value: number;
    }>({ key: "tx-owner", version: 1 });
    const tag = {};
    let survivor: DomainHandle<number> | undefined;
    expect(
      handle.transaction(tx => {
        tx.domain("value", numberCodec, tag).submit(() => 1);
        // A second writer registers before the staged write commits: the
        // whole-domain entry is no longer legal and the transaction rolls back.
        survivor = handle.domain("value", numberCodec, {});
      }),
    ).toBe(false);
    expect(handle.read()?.value).toBeUndefined();
    // The handle registered inside the failed transaction keeps its codec: a
    // rollback must not unbind a slice a live owner is still writing.
    expect(survivor!.submitSync(() => 7)).toBe(true);
    expect(handle.read()?.value).toBe(7);
  });

  it("keeps a stored __proto__ domain as an ordinary envelope member", () => {
    // JSON.parse makes "__proto__" an own data property; a plain-object
    // envelope would turn reading or writing that domain into a prototype
    // write and silently drop the slice.
    const stored = JSON.parse(
      '{"version":1,"__proto__":{"polluted":true},"ui":{"open":true}}',
    ) as Record<string, unknown>;
    const store = new Map<string, unknown>([["probe", stored]]);
    const written: Record<string, unknown>[] = [];
    const port = {
      read: (key: string): unknown => store.get(key) ?? null,
      write: (key: string, value: unknown): boolean => {
        written.push(value as Record<string, unknown>);
        store.set(key, value);
        return true;
      },
      remove: (key: string): boolean => store.delete(key),
    };
    const handle = persistenceKernelOf({}, { storage: port }).registerRecord<{
      ui: unknown;
    }>({ key: "probe", version: 1 });
    const read = handle.read()!;
    expect(Object.getPrototypeOf(read)).toBeNull();
    expect(Object.getOwnPropertyDescriptor(read, "__proto__")?.value).toEqual({
      polluted: true,
    });
    handle.domain("ui", identityCodec).submit(() => ({ open: false }));
    expect(handle.flush()).toBe(true);
    const envelope = written[0]!;
    expect(Object.getPrototypeOf(envelope)).toBeNull();
    expect(Object.getOwnPropertyDescriptor(envelope, "__proto__")?.value).toEqual({
      polluted: true,
    });
    expect(Object.getOwnPropertyDescriptor(envelope, "ui")?.value).toEqual({
      open: false,
    });
  });

  it("restores a transaction's first codec binding so a stored raw survives", () => {
    const { port, store } = memoryStorage({
      probe: { version: 1, kept: { a: 1 } },
    });
    const handle = persistenceKernelOf({}, { storage: port }).registerRecord<{
      kept: { a: number };
      other: number;
    }>({ key: "probe", version: 1 });
    const keptCodec = {
      parse: (raw: unknown) => raw as { a: number },
      serialize: (value: { a: number }) => value,
    };
    expect(
      handle.transaction(tx => {
        tx.domain("kept", keptCodec, {}).submit(doc => doc);
        tx.domain("other", numberCodec, {}).submit(() => {
          throw new Error("abort");
        });
      }),
    ).toBe(false);
    // The codec bound by the failed transaction is unloaded again: the stored
    // raw is still the authority, so the next write carries it verbatim.
    handle.domain("other", numberCodec).submit(() => 2);
    expect(handle.flush()).toBe(true);
    expect(store.get("probe")).toEqual({ version: 1, kept: { a: 1 }, other: 2 });
  });

  it("keeps a codec a failed transaction bound when a live handle owns it", () => {
    const { port, store } = memoryStorage({
      probe: { version: 1, kept: { a: 1 } },
    });
    const handle = persistenceKernelOf({}, { storage: port }).registerRecord<{
      kept: { a: number };
    }>({ key: "probe", version: 1 });
    const keptCodec = {
      parse: (raw: unknown) => raw as { a: number },
      serialize: (value: { a: number }) => value,
    };
    let survivor: DomainHandle<{ a: number }> | undefined;
    expect(
      handle.transaction(tx => {
        // Binds the codec to the stored raw slice...
        tx.domain("kept", keptCodec, {}).submit(doc => doc);
        // ...then a live owner joins before the transaction is rejected.
        survivor = handle.domain("kept", keptCodec, {});
        throw new Error("abort");
      }),
    ).toBe(false);
    // The rollback cannot unload the codec under the live owner: it restores
    // the raw and rebuilds the authority from it instead.
    expect(survivor!.read()).toEqual({ a: 1 });
    expect(survivor!.submitSync(value => ({ a: (value?.a ?? 0) + 1 }))).toBe(true);
    expect(store.get("probe")).toEqual({ version: 1, kept: { a: 2 } });
    survivor!.dispose();
  });

  it("rebinds a codec-less slice for a live handle without inventing a raw", () => {
    const { port } = memoryStorage();
    const handle = persistenceKernelOf({}, { storage: port }).registerRecord<{
      kept: { a: number };
    }>({ key: "probe", version: 1 });
    const keptCodec = {
      parse: (raw: unknown) => raw as { a: number },
      serialize: (value: { a: number }) => value,
    };
    // The first owner unloads with nothing left: codec null, raw undefined.
    handle.domain("kept", keptCodec).dispose();
    let survivor: DomainHandle<{ a: number }> | undefined;
    expect(
      handle.transaction(tx => {
        tx.domain("kept", keptCodec, {}).submit(doc => doc);
        survivor = handle.domain("kept", keptCodec, {});
        throw new Error("abort");
      }),
    ).toBe(false);
    // There is no raw to rebuild from, and the owner still keeps a codec.
    expect(survivor!.read()).toBeUndefined();
    expect(survivor!.submitSync(() => ({ a: 1 }))).toBe(true);
    expect(handle.read()?.kept).toEqual({ a: 1 });
    survivor!.dispose();
  });

  it("restores the record's presence when a transaction rolls back", () => {
    const { port } = memoryStorage();
    const handle = persistenceKernelOf({}, { storage: port }).registerRecord<{
      value: number;
      other: number;
    }>({ key: "probe", version: 1 });
    expect(handle.read()).toBeNull();
    expect(
      handle.transaction(tx => {
        tx.domain("value", numberCodec, {}).submit(() => 1);
        tx.domain("other", numberCodec, {}).submit(() => {
          throw new Error("abort");
        });
      }),
    ).toBe(false);
    // The staged value was rolled back, so nothing is present: a read is null,
    // never an envelope with only its version member.
    expect(handle.read()).toBeNull();
  });

  it("rejects an unmergeable transaction path and keeps a no-op one clean", () => {
    const { port, counts } = memoryStorage();
    const handle = persistenceKernelOf({}, { storage: port }).registerRecord<{
      value: Record<string, unknown>;
    }>({ key: "tx-paths", version: 1 });
    const tag = {};
    const domain = handle.domain("value", treeCodec, tag);
    domain.patch([["a"]], () => ({ a: { b: 1 } }));
    expect(handle.flush()).toBe(true);
    const writes = counts.writes;
    // A candidate whose parent is a scalar is a rejection, not a coercion.
    expect(
      handle.transaction(tx => {
        tx.domain("value", treeCodec, tag).patch([["a", "b", "c"]], () => ({
          a: { b: 1 },
        }));
      }),
    ).toBe(false);
    // A patch that changes nothing does not dirty (or write) the record again.
    expect(
      handle.transaction(tx => {
        tx.domain("value", treeCodec, tag).patch([["a"]], doc => doc ?? {});
      }),
    ).toBe(true);
    expect(counts.writes).toBe(writes);
  });

  it("drops the record, discards captured updates and keeps the registration", () => {
    vi.useFakeTimers();
    try {
      const { port, store } = memoryStorage();
      const handle = persistenceKernelOf(
        {},
        { storage: port, debounceMs: 10 },
      ).registerRecord<{ value: number }>({ key: "probe", version: 1 });
      const domain = handle.domain("value", numberCodec);
      domain.submit(() => 1);
      domain.submit(() => 2);
      expect(handle.delete()).toBe(true);
      expect(store.has("probe")).toBe(false);
      vi.advanceTimersByTime(100);
      expect(store.has("probe")).toBe(false);
      expect(handle.read()).toBeNull();
      expect(domain.read()).toBeUndefined();
      domain.dispose();
      const fresh = handle.domain("value", numberCodec);
      fresh.submit(() => 7);
      expect(handle.flush()).toBe(true);
      expect(store.get("probe")).toEqual({ version: 1, value: 7 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a live handle's owner identity across a drop", () => {
    const map = {};
    const { port, store } = memoryStorage();
    const handle = persistenceKernelOf(map, { storage: port }).registerRecord<{
      value: number;
    }>({ key: "probe", version: 1 });
    const tag = {};
    const before = handle.domain("value", numberCodec, tag);
    expect(before.submitSync(() => 1)).toBe(true);
    expect(handle.delete()).toBe(true);
    // A second handle for the same writer joins the surviving owner instead of
    // minting a second one: both keep writing the whole domain.
    const after = handle.domain("value", numberCodec, tag);
    expect(after.submitSync(() => 2)).toBe(true);
    expect(before.submitSync(() => 3)).toBe(true);
    expect(store.get("probe")).toEqual({ version: 1, value: 3 });
  });

  it("keeps multi-owner protection across a drop", () => {
    const { port } = memoryStorage();
    const handle = persistenceKernelOf({}, { storage: port }).registerRecord<{
      value: Record<string, unknown>;
    }>({ key: "probe", version: 1 });
    const first = handle.domain("value", treeCodec, {});
    const second = handle.domain("value", treeCodec, {});
    handle.delete();
    // The two live handles are still two owners: whole-domain writes stay
    // refused even though the record content is gone.
    expect(() => first.submit(() => ({ a: 1 }))).toThrow(/multi-owner/);
    expect(() => second.submitSync(() => ({ b: 2 }))).toThrow(/multi-owner/);
    // Path writes are still the legal form for a multi-owner domain.
    first.patch([["a"]], doc => ({ ...doc, a: 1 }));
    second.patch([["b"]], doc => ({ ...doc, b: 2 }));
    expect(handle.flush()).toBe(true);
    expect(handle.read()).toEqual({ version: 1, value: { a: 1, b: 2 } });
  });

  it("unloads the codec only after the last handle of a dropped record disposes", () => {
    const { port } = memoryStorage();
    const handle = persistenceKernelOf({}, { storage: port }).registerRecord<{
      value: number;
    }>({ key: "probe", version: 1 });
    const serialized: number[] = [];
    const codec = {
      parse: (raw: unknown): number => raw as number,
      serialize: (value: number): number => {
        serialized.push(value);
        return value;
      },
    };
    const tag = {};
    const first = handle.domain("value", codec, tag);
    const second = handle.domain("value", codec, tag);
    handle.delete();
    expect(second.submitSync(() => 5)).toBe(true);
    // The one storage write serialized the live value.
    expect(serialized).toEqual([5]);
    first.dispose();
    // The shared owner still has one handle: the codec stays loaded.
    expect(serialized).toEqual([5]);
    second.dispose();
    // The last release serializes the live value back to raw exactly once.
    expect(serialized).toEqual([5, 5]);
  });

  it("flushes on the last record dispose and unregisters it", () => {
    const map = {};
    const { port, store } = memoryStorage();
    const first = persistenceKernelOf(map, { storage: port }).registerRecord<{
      value: number;
    }>({ key: "probe", version: 1 });
    const second = persistenceKernelOf(map).registerRecord<{ value: number }>({
      key: "probe",
      version: 1,
    });
    first.domain("value", numberCodec).submit(() => 3);
    first.dispose();
    expect(store.has("probe")).toBe(false);
    second.dispose();
    expect(store.get("probe")).toEqual({ version: 1, value: 3 });
    const third = persistenceKernelOf(map).registerRecord<{ value: number }>({
      key: "probe",
      version: 1,
    });
    expect(third.read()).toEqual({ version: 1, value: 3 });
  });

  it("keeps one isolated kernel per map", () => {
    const first = memoryStorage();
    const second = memoryStorage();
    const a = persistenceKernelOf({}, { storage: first.port }).registerRecord<{
      value: number;
    }>({ key: "same", version: 1 });
    const b = persistenceKernelOf({}, { storage: second.port }).registerRecord<{
      value: number;
    }>({ key: "same", version: 1 });
    a.domain("value", numberCodec).submit(() => 1);
    a.flush();
    b.domain("value", numberCodec).submit(() => 2);
    b.flush();
    expect(first.store.get("same")).toEqual({ version: 1, value: 1 });
    expect(second.store.get("same")).toEqual({ version: 1, value: 2 });
  });

  it("reports a transaction body that throws and leaves the record untouched", () => {
    const { port, store } = memoryStorage();
    const failures: string[] = [];
    const handle = persistenceKernelOf(
      {},
      {
        storage: port,
        onFailure: failure => failures.push(failure.error.message),
      },
    ).registerRecord<{ intent: number }>({ key: "tx", version: 1 });
    expect(
      handle.transaction(() => {
        throw new Error("body boom");
      }),
    ).toBe(false);
    expect(failures).toEqual([
      "[PersistenceKernel] persistence transaction failed: body boom",
    ]);
    expect(store.has("tx")).toBe(false);
    // A transaction may open a domain that was never stored.
    expect(
      handle.transaction(tx => {
        tx.domain("intent", numberCodec, {}).submit(doc => (doc ?? 0) + 1);
      }),
    ).toBe(true);
    expect(store.get("tx")).toEqual({ version: 1, intent: 1 });
  });

  it("refuses a codec-less domain and the reserved envelope member", () => {
    const generic = persistenceKernelOf(
      {},
      { storage: memoryStorage().port },
    ).registerRecord({ key: "bad", version: 1 });
    expect(() =>
      generic.domain("x", asInvalidInput<Parameters<typeof generic.domain>[1]>({})),
    ).toThrow(/parse\/serialize/);
    const typed = persistenceKernelOf(
      {},
      { storage: memoryStorage().port },
    ).registerRecord<{ version: number }>({ key: "reserved", version: 1 });
    expect(() => typed.domain("version", numberCodec)).toThrow(/envelope member/);
  });

  it("refuses a record without a positive integer version", () => {
    const kernel = persistenceKernelOf({}, { storage: memoryStorage().port });
    expect(() => kernel.registerRecord({ key: "zero", version: 0 })).toThrow(
      /positive version/,
    );
    expect(() => kernel.registerRecord({ key: "fraction", version: 1.5 })).toThrow(
      /positive version/,
    );
  });

  it("isolates a throwing domain parser and counts the miss", () => {
    const { port } = memoryStorage({ probe: { version: 1, intent: { n: 1 } } });
    const boom = new Error("parse boom");
    const failures: { message: string; cause?: unknown }[] = [];
    const handle = persistenceKernelOf(
      {},
      {
        storage: port,
        onFailure: failure =>
          failures.push({
            message: failure.error.message,
            cause: failure.error.cause,
          }),
      },
    ).registerRecord<{ intent: number }>({ key: "probe", version: 1 });
    const domain = handle.domain("intent", {
      parse: () => {
        throw boom;
      },
      serialize: value => value,
    });
    expect(domain.read()).toBeUndefined();
    expect(failures).toEqual([
      {
        message: "[PersistenceRecord] persistence parse failed for intent: parse boom",
        cause: boom,
      },
    ]);
    expect(handle.stats().parseMisses).toBe(1);
  });

  it("a disposed record and domain answer inert instead of resurrecting a write", () => {
    const { port, store } = memoryStorage();
    const handle = persistenceKernelOf({}, { storage: port }).registerRecord<{
      value: number;
    }>({ key: "gone", version: 1 });
    const domain = handle.domain("value", numberCodec);
    domain.submit(() => 1);
    handle.flush();
    domain.dispose();
    handle.dispose();
    // A late owner (a teardown racing a timer) must not write again.
    domain.submit(() => 2);
    domain.submitReplace(() => 3);
    expect(domain.submitSync(() => 4)).toBe(true);
    domain.dispose();
    expect(handle.read()).toBeNull();
    expect(handle.flush()).toBe(false);
    expect(handle.delete()).toBe(false);
    expect(handle.transaction(() => {})).toBe(false);
    expect(() => handle.domain("value", numberCodec)).toThrow(/disposed/);
    // A second dispose is a no-op, not a second refcount release.
    handle.dispose();
    expect(handle.read()).toBeNull();
    expect(store.get("gone")).toEqual({ version: 1, value: 1 });
  });

  it("a domain stays inert when its record is disposed first", () => {
    const { port, store } = memoryStorage();
    const handle = persistenceKernelOf({}, { storage: port }).registerRecord<{
      value: number;
    }>({ key: "orphan", version: 1 });
    const domain = handle.domain("value", numberCodec);
    handle.dispose();
    // The handle is not disposed yet, but the record has no refs: every entry
    // point answers inert instead of resurrecting a write.
    domain.submit(() => 1);
    expect(domain.submitSync(() => 2)).toBe(true);
    domain.patch([["x"]], value => value);
    expect(domain.patchSync([["y"]], value => value)).toBe(true);
    expect(store.has("orphan")).toBe(false);
  });

  it("refuses a nested transaction and an empty record key", () => {
    const kernel = persistenceKernelOf({}, { storage: memoryStorage().port });
    const handle = kernel.registerRecord<{ value: number }>({
      key: "nested",
      version: 1,
    });
    expect(
      handle.transaction(() => {
        handle.transaction(() => {});
      }),
    ).toBe(false);
    expect(() => kernel.registerRecord({ key: "", version: 1 })).toThrow(/storage key/);
  });

  it("the first caller's options win for one map", () => {
    const first = memoryStorage();
    const second = memoryStorage();
    const owner = {};
    persistenceKernelOf(owner, { storage: first.port }).registerRecord({
      key: "one",
      version: 1,
    });
    persistenceKernelOf(owner, { storage: second.port }).registerRecord({
      key: "two",
      version: 1,
    });
    expect(first.counts.reads).toBe(2);
    expect(second.counts.reads).toBe(0);
  });

  it("R8: nothing interleaves between the one serialize and the one write", () => {
    // The storage wrapper sees the exact envelope immediately before the one
    // storage write. An owner reacting there can only enqueue after it: the
    // second write happens on the next flush, never inside the first.
    const map = {};
    const { port, store } = memoryStorage();
    const seen: unknown[] = [];

    // Declared as a function so the hook below can name the handle that is
    // minted after the kernel exists; it runs at write time, not at setup.
    function reactToWrite(): void {
      handle.submit(doc => (doc ?? 0) + 1);
    }

    const capture = {
      ...port,
      write: (key: string, value: unknown) => {
        seen.push(value);
        reactToWrite();
        return port.write(key, value);
      },
    };
    const record = persistenceKernelOf(map, { storage: capture }).registerRecord<{
      value: number;
    }>({ key: "r8", version: 1 });
    const handle = record.domain("value", numberCodec);
    handle.submit(() => 100);
    expect(record.flush()).toBe(true);
    expect(store.get("r8")).toEqual({ version: 1, value: 100 });
    expect(seen).toEqual([{ version: 1, value: 100 }]);
    // The hook's update was ordered after the write, not merged into it.
    expect(record.flush()).toBe(true);
    expect(store.get("r8")).toEqual({ version: 1, value: 101 });
    expect(seen).toEqual([
      { version: 1, value: 100 },
      { version: 1, value: 101 },
    ]);
    record.dispose();
  });

  it("R1/R2 + I1/I2: a multi-owner domain rejects whole-domain writes", () => {
    // The LayerDoc `intent` domain has two owners (the filter runtime and the
    // control). A whole-domain write from either cannot know the other owner's
    // pending field writes, so every whole-domain entry point rejects it
    // synchronously; path writes are the only legal form.
    const map = {};
    const { port } = memoryStorage();
    const record = persistenceKernelOf(map, { storage: port }).registerRecord<{
      intent: Record<string, unknown>;
    }>({ key: "layer_doc", version: 2 });
    const filterOwner = record.domain("intent", treeCodec);
    const controlOwner = record.domain("intent", treeCodec);
    expect(() => filterOwner.submit(doc => ({ ...doc, filter: 1 }))).toThrow(
      /^\[PersistenceKernel\] a multi-owner domain only accepts path writes/,
    );
    expect(() =>
      controlOwner.submitReplace(doc => ({ ...doc, isVisible: true })),
    ).toThrow(/multi-owner/);
    expect(() => filterOwner.submitSync(doc => ({ ...doc, filter: 2 }))).toThrow(
      /multi-owner/,
    );
    // Path writes remain available and compose across the two owners.
    filterOwner.patch([["filter"]], doc => ({ ...doc, filter: 1 }));
    controlOwner.patch([["isVisible"]], doc => ({ ...doc, isVisible: true }));
    expect(record.flush()).toBe(true);
    expect(record.read()).toEqual({
      version: 2,
      intent: { filter: 1, isVisible: true },
    });
    record.dispose();
  });

  it("a fresh map identity starts a fresh kernel with no pending write", () => {
    const { port, store } = memoryStorage();
    const map = {};
    const handle = persistenceKernelOf(map, {
      storage: port,
      debounceMs: 10,
    }).registerRecord<{ value: number }>({ key: "probe", version: 1 });
    const domain = handle.domain("value", numberCodec);
    domain.submit(() => 1);
    // The fixture isolates tests with a new map identity, not a production
    // reset hook: the next test gets a new kernel with no in-memory authority.
    const next = { ...map };
    const fresh = persistenceKernelOf(next, { storage: port }).registerRecord<{
      value: number;
    }>({ key: "probe", version: 1 });
    expect(fresh.read()).toBeNull();
    expect(fresh.stats().pending).toBe(0);
    // Public teardown of the old registration flushes and cancels its timer.
    handle.dispose();
    expect(store.get("probe")).toEqual({ version: 1, value: 1 });
    fresh.domain("value", numberCodec).submit(() => 2);
    expect(fresh.flush()).toBe(true);
    expect(store.get("probe")).toEqual({ version: 1, value: 2 });
  });

  it("owner capabilities do not cross a map identity", () => {
    const map = {};
    const { port } = memoryStorage();
    const oldHandle = persistenceKernelOf(map, { storage: port }).registerRecord<{
      value: number;
    }>({ key: "probe", version: 1 });
    const stale = oldHandle.domain("value", numberCodec);
    const next = { ...map };
    const freshHandle = persistenceKernelOf(next, { storage: port }).registerRecord<{
      value: number;
    }>({ key: "probe", version: 1 });
    // A handle the previous test left behind is not a second owner here.
    const fresh = freshHandle.domain("value", numberCodec);
    expect(fresh.submitSync(() => 1)).toBe(true);
    stale.dispose();
    fresh.dispose();
    oldHandle.dispose();
    freshHandle.dispose();
  });

  it("reports a non-Error transaction throw and tolerates a throwing hook", () => {
    const { port } = memoryStorage();
    const failures: Array<{ message: string; event?: string; cause?: unknown }> = [];
    const handle = persistenceKernelOf(
      {},
      {
        storage: port,
        onFailure: failure => {
          failures.push({
            message: failure.error.message,
            event: failure.event,
            cause: failure.error.cause,
          });
          throw new Error("broken hook");
        },
      },
    ).registerRecord<{ value: number }>({
      key: "tx",
      version: 1,
      failureEvent: "TX_FAILED",
    });
    expect(
      handle.transaction(tx => {
        tx.domain("value", numberCodec, {}).submit(() => {
          // eslint-disable-next-line no-throw-literal -- pinning the non-Error catch path
          throw "plain string";
        });
      }),
    ).toBe(false);
    expect(failures).toEqual([
      {
        message: "[PersistenceKernel] persistence transaction failed",
        event: "TX_FAILED",
        // The thrown non-Error is preserved as the failure's cause: the kernel
        // chains the original throw onto the reported Error (kernel.ts
        // `reportTransactionFailure`), so a caller can inspect what actually
        // failed even when it was not an Error instance.
        cause: "plain string",
      },
    ]);
    // The hook's own throw was swallowed: the record still answers.
    expect(handle.read()).toBeNull();
  });

  // Documented-but-unreachable defensive branches (nothing is ignored and no
  // `// v8 ignore` is used):
  // - kernel.ts:323's `slice === undefined` half: a record's domain map only
  //   ever grows (no `domains.delete` in record.ts or kernel.ts), so a staged
  //   domain always resolves. (The `slice.codec === null` half is reachable
  //   through a reducer that disposes its own domain; record.test.ts pins it.)
  //   The same reason makes both `snapshotDomain(...)!` calls resolve
  //   (kernel.ts:261, :264).
  // - kernel.ts:263-264 (lazy backup): `tx.domain(...).submit` writes a backup
  //   entry for its domain before staging (kernel.ts:294, :304) and `backup` is
  //   never cleared inside one transaction, so `!backup.has(domain)` cannot be
  //   true when a staged entry applies.
});
