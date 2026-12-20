// test/js/core/persistence/pathOwnership — path-scoped writes and ownership.
//
// A patch declares the field paths it may write; another handle owning the
// same path (or an ancestor/descendant) is isolated and reported. Ownership is
// released with the handle, and a no-op patch never dirties the record.
import { describe, expect, it } from "vitest";
import { persistenceKernelOf } from "#core/persistence/index.js";

type Tree = Record<string, unknown>;

const treeCodec = {
  parse: (raw: unknown): Tree | undefined =>
    raw !== null && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Tree)
      : undefined,
  serialize: (value: Tree): unknown => value,
};

const memoryStorage = () => {
  const store = new Map<string, unknown>();
  return {
    store,
    port: {
      read: (key: string) => store.get(key),
      write: (key: string, value: unknown) => {
        store.set(key, value);
        return true;
      },
      remove: (key: string) => store.delete(key),
    },
  };
};

const open = () => {
  const { port, store } = memoryStorage();
  const record = persistenceKernelOf({}, { storage: port }).registerRecord<{
    intent: Tree;
  }>({
    key: "tree",
    version: 1,
  });
  return { record, store };
};

describe("persistence path ownership", () => {
  it("composes disjoint paths of two owners over the latest value", () => {
    const { record } = open();
    const a = record.domain("intent", treeCodec);
    const b = record.domain("intent", treeCodec);
    a.patch([["left"]], doc => ({ ...doc, left: 1 }));
    b.patch([["right"]], doc => ({ ...doc, right: 2 }));
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toEqual({ left: 1, right: 2 });
  });

  it("rejects a write to an owned descendant", () => {
    const { record } = open();
    const a = record.domain("intent", treeCodec);
    const b = record.domain("intent", treeCodec);
    a.patch([["layers", "L0", "filter"]], doc => ({
      ...doc,
      layers: { L0: { filter: 1 } },
    }));
    expect(record.flush()).toBe(true);
    b.patch([["layers", "L0"]], doc => ({ ...doc, layers: { L0: { filter: 2 } } }));
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toEqual({ layers: { L0: { filter: 1 } } });
  });

  it("rejects a write to an owned ancestor", () => {
    const { record } = open();
    const a = record.domain("intent", treeCodec);
    const b = record.domain("intent", treeCodec);
    a.patch([["layers"]], doc => ({ ...doc, layers: { L0: { filter: 1 } } }));
    expect(record.flush()).toBe(true);
    b.patch([["layers", "L0", "filter"]], doc => ({
      ...doc,
      layers: { L0: { filter: 2 } },
    }));
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toEqual({ layers: { L0: { filter: 1 } } });
  });

  it("releases ownership when the handle disposes", () => {
    const { record } = open();
    const a = record.domain("intent", treeCodec);
    const b = record.domain("intent", treeCodec);
    a.patch([["slot"]], doc => ({ ...doc, slot: 1 }));
    expect(record.flush()).toBe(true);
    a.dispose();
    b.patch([["slot"]], doc => ({ ...doc, slot: 2 }));
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toEqual({ slot: 2 });
  });

  it("a no-op patch does not dirty the record", () => {
    const { record, store } = open();
    const a = record.domain("intent", treeCodec);
    a.patch([["slot"]], doc => ({ ...doc, slot: 1 }));
    expect(record.flush()).toBe(true);
    const writes = record.stats().writes;
    a.patch([["slot"]], doc => doc);
    expect(record.flush()).toBe(true);
    expect(record.stats().writes).toBe(writes);
    expect(store.get("tree")).toEqual({ version: 1, intent: { slot: 1 } });
  });

  it("replace narrows only the overlapping pending paths", () => {
    const { record } = open();
    const a = record.domain("intent", treeCodec);
    a.patch([["left"]], doc => ({ ...doc, left: 1 }));
    a.patch([["right"]], doc => ({ ...doc, right: 2 }));
    a.patch([["left"]], doc => ({ ...doc, left: 3 }), "replace");
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toEqual({ left: 3, right: 2 });
  });

  it("rejects a prototype path", () => {
    const { record } = open();
    const a = record.domain("intent", treeCodec);
    a.patch([["__proto__"]], doc => ({ ...doc, polluted: true }));
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toBeUndefined();
  });

  it("reports owned paths and clears them on drop", () => {
    const { record } = open();
    const a = record.domain("intent", treeCodec);
    a.patch([["left"]], doc => ({ ...doc, left: 1 }));
    expect(record.flush()).toBe(true);
    expect(record.stats().ownedPaths).toBe(1);
    record.drop();
    expect(record.stats().ownedPaths).toBe(0);
  });

  it("shares one owner across handles of a writer tag and releases at the last", () => {
    const { record } = open();
    const tag = {};
    const a = record.domain("intent", treeCodec, tag);
    const b = record.domain("intent", treeCodec, tag);
    a.patch([["slot"]], doc => ({ ...doc, slot: 1 }));
    expect(record.flush()).toBe(true);
    a.dispose();
    // b still holds the owner, so another writer cannot take the path yet.
    const c = record.domain("intent", treeCodec);
    c.patch([["slot"]], doc => ({ ...doc, slot: 2 }));
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toEqual({ slot: 1 });
    b.dispose();
    c.patch([["slot"]], doc => ({ ...doc, slot: 3 }));
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toEqual({ slot: 3 });
  });

  it("applies a transaction patch and claims its path", () => {
    const { record } = open();
    const tag = {};
    expect(
      record.transaction(tx => {
        tx.domain("intent", treeCodec, tag).patch([["slot"]], doc => ({
          ...doc,
          slot: 1,
        }));
      }),
    ).toBe(true);
    expect(record.read()?.intent).toEqual({ slot: 1 });
    expect(record.stats().ownedPaths).toBe(1);
  });

  it("rolls back a transaction's value and ownership on a throw", () => {
    const { record } = open();
    const tag = {};
    expect(
      record.transaction(tx => {
        tx.domain("intent", treeCodec, tag).patch([["slot"]], doc => ({
          ...doc,
          slot: 1,
        }));
        throw new Error("boom");
      }),
    ).toBe(false);
    expect(record.read()?.intent).toBeUndefined();
    expect(record.stats().ownedPaths).toBe(0);
  });

  it("rolls back a transaction when one staged path is rejected", () => {
    const { record } = open();
    const tag = {};
    expect(
      record.transaction(tx => {
        tx.domain("intent", treeCodec, tag).patch([["ok"]], doc => ({
          ...doc,
          ok: 1,
        }));
        tx.domain("intent", treeCodec, tag).patch([["__proto__"]], doc => doc);
      }),
    ).toBe(false);
    expect(record.read()?.intent).toBeUndefined();
    expect(record.stats().ownedPaths).toBe(0);
  });

  it("rejects a whole-domain transaction write on a multi-owner domain", () => {
    const { record } = open();
    record.domain("intent", treeCodec);
    record.domain("intent", treeCodec);
    expect(
      record.transaction(tx => {
        tx.domain("intent", treeCodec, {}).submit(doc => ({ ...doc, slot: 1 }));
      }),
    ).toBe(false);
  });

  it("queues nested writes and ignores nested flushes", () => {
    const { record } = open();
    const a = record.domain("intent", treeCodec);
    let nestedFlush: boolean | undefined;
    let seenInside: unknown;
    a.patch([["slot"]], doc => {
      seenInside = doc;
      nestedFlush = record.flush();
      a.patch([["later"]], inner => ({ ...inner, later: 2 }));
      return { ...doc, slot: 1 };
    });
    expect(record.flush()).toBe(true);
    expect(nestedFlush).toBe(false);
    expect(record.flush()).toBe(true);
    expect(seenInside).toBeUndefined();
    expect(record.read()?.intent).toEqual({ slot: 1, later: 2 });
  });

  it("a released path can be reclaimed at any depth", () => {
    const { record } = open();
    const a = record.domain("intent", treeCodec);
    a.patch([["layers", "L0", "filter"]], doc => ({
      ...doc,
      layers: { L0: { filter: 1 } },
    }));
    expect(record.flush()).toBe(true);
    a.dispose();
    const b = record.domain("intent", treeCodec);
    b.patch([["layers", "L0"]], doc => ({
      ...doc,
      layers: { ...(doc?.layers as object | undefined), L0: { filter: 2 } },
    }));
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toEqual({ layers: { L0: { filter: 2 } } });
  });

  it("a released handle neither writes nor releases another owner's paths", () => {
    const { record } = open();
    const a = record.domain("intent", treeCodec);
    a.patch([["slot"]], doc => ({ ...doc, slot: 1 }));
    expect(record.flush()).toBe(true);
    a.dispose();
    const b = record.domain("intent", treeCodec);
    b.patch([["slot"]], doc => ({ ...doc, slot: 2 }));
    expect(record.flush()).toBe(true);
    a.patch([["slot"]], doc => ({ ...doc, slot: 3 }));
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toEqual({ slot: 2 });
    expect(record.stats().ownedPaths).toBe(1);
  });

  it("keeps an ancestor's other children when a patch declares both", () => {
    const { record } = open();
    const a = record.domain("intent", treeCodec);
    a.patch([["a"], ["a", "b"]], () => ({ a: { b: 2, c: 3 } }));
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toEqual({ a: { b: 2, c: 3 } });
  });

  it("rejects a patch that declares no path", () => {
    const { record } = open();
    const a = record.domain("intent", treeCodec);
    a.patch([], () => ({ hacked: true }));
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toBeUndefined();
    expect(record.stats().ownedPaths).toBe(0);
  });

  it("drops a released owner's queued patch even while another owner holds the codec", () => {
    const { record } = open();
    const a = record.domain("intent", treeCodec);
    const b = record.domain("intent", treeCodec);
    a.patch([["slot"]], doc => ({ ...doc, slot: 1 }));
    a.dispose();
    b.patch([["kept"]], doc => ({ ...doc, kept: 2 }));
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toEqual({ kept: 2 });
  });
});
