// test/js/core/persistence/pathOwnership — path-scoped writes and ownership.
//
// A patch declares the field paths it may write; another handle owning the
// same path (or an ancestor/descendant) is isolated and reported. Ownership is
// released with the handle, and a no-op patch never dirties the record.
import { describe, expect, it } from "vitest";
import { type DomainHandle, persistenceKernelOf } from "#core/persistence/index.js";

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

const open = (onFailure?: (error: Error) => void) => {
  const { port, store } = memoryStorage();
  const kernel = persistenceKernelOf(
    {},
    {
      storage: port,
      ...(onFailure === undefined
        ? {}
        : { onFailure: (failure: { error: Error }) => onFailure(failure.error) }),
    },
  );
  const record = kernel.registerRecord<{
    intent: Tree;
    other: Tree;
  }>({ key: "tree", version: 1 });
  return { record, store, kernel };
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

  it("keeps a live owner's paths across a drop and releases them on dispose", () => {
    const { record } = open();
    const a = record.domain("intent", treeCodec);
    a.patch([["left"]], doc => ({ ...doc, left: 1 }));
    expect(record.flush()).toBe(true);
    expect(record.stats().ownedPaths).toBe(1);
    record.drop();
    // Path ownership is owner identity, not record content: the live handle
    // keeps its claim across the drop.
    expect(record.stats().ownedPaths).toBe(1);
    const b = record.domain("intent", treeCodec);
    b.patch([["left"]], doc => ({ ...doc, left: 2 }));
    expect(record.flush()).toBe(true);
    expect(record.read()).toBeNull();
    a.dispose();
    b.patch([["left"]], doc => ({ ...doc, left: 3 }));
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toEqual({ left: 3 });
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

  it("keeps the raw slice when a queued patch outlives its domain's codec", () => {
    const { record, store } = open();
    const a = record.domain("intent", treeCodec);
    a.submitSync(() => ({ kept: true }));
    a.patch([["slot"]], doc => ({ ...doc, slot: 1 }));
    // The last owner releases: the codec unloads and the value returns to raw.
    a.dispose();
    expect(record.flush()).toBe(true);
    // The queued patch never lands on the opaque slice, so a later owner
    // re-parses exactly the value the previous one left.
    expect(record.read()?.intent).toEqual({ kept: true });
    expect(store.get("tree")).toEqual({ version: 1, intent: { kept: true } });
    expect(record.stats().ownedPaths).toBe(0);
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

  it("rejects a write through a scalar parent instead of coercing it", () => {
    const failures: string[] = [];
    const { record } = open(error => failures.push(error.message));
    const a = record.domain("intent", treeCodec);
    a.patch([["p"]], () => ({ p: "text" }));
    expect(record.flush()).toBe(true);
    a.patch([["p", "q"]], () => ({ p: { q: 1 } }));
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toEqual({ p: "text" });
    // The candidate's parent chain is rejected too: a scalar is never coerced
    // into an object just because a deeper path was declared.
    a.patch([["x", "y"]], () => ({ p: "text", x: "scalar" }));
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toEqual({ p: "text" });
    expect(failures).toEqual([
      "[PersistenceRecord] persistence path write rejected for intent: [PersistenceRecord] a declared path cannot be written through a non-container parent",
      "[PersistenceRecord] persistence path write rejected for intent: [PersistenceRecord] a declared path cannot be written through a non-container parent",
    ]);
  });

  it("writes array indices and rejects a non-index segment under an array", () => {
    const { record } = open();
    const a = record.domain("intent", treeCodec);
    a.patch([["arr"]], () => ({ arr: [1, 2] }));
    expect(record.flush()).toBe(true);
    a.patch([["arr", "1"]], doc => ({ ...doc, arr: [0, 9] }));
    expect(record.flush()).toBe(true);
    // Only the declared index is written: index 0 keeps the authority's value.
    expect(record.read()?.intent).toEqual({ arr: [1, 9] });
    a.patch([["arr", "x"]], doc => ({ ...doc, arr: [0, 9, 3] }));
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toEqual({ arr: [1, 9] });
    // The authority's array parent only accepts indices, even when the
    // candidate describes an object at that path.
    a.patch([["arr", "x"]], () => ({ arr: { x: 1 } }));
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toEqual({ arr: [1, 9] });
  });

  it("keeps a stored value when the candidate omits its path, deleting only on explicit undefined", () => {
    const { record } = open();
    const a = record.domain("intent", treeCodec);
    a.patch([["kept"]], () => ({ kept: 1, other: 2 }));
    expect(record.flush()).toBe(true);
    // Only the declared path is written: `other` was never declared.
    expect(record.read()?.intent).toEqual({ kept: 1 });
    // A candidate without the declared key is not a delete: the old value stays.
    a.patch([["kept"]], () => ({ other: 2 }));
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toEqual({ kept: 1 });
    // Explicit undefined is the documented delete.
    a.patch([["kept"]], doc => ({ ...doc, kept: undefined }));
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toEqual({});
  });

  it("prunes empty ancestors bottom-up after a delete and keeps array length", () => {
    const { record } = open();
    const a = record.domain("intent", treeCodec);
    a.patch([["a", "b"]], () => ({ a: { b: 1 } }));
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toEqual({ a: { b: 1 } });
    a.patch([["a", "b"]], doc => ({ ...doc, a: { b: undefined } }));
    expect(record.flush()).toBe(true);
    // `a` became empty and is dropped; the domain root itself stays.
    expect(record.read()?.intent).toEqual({});
    // An array deletion sets the index to undefined without changing length.
    a.patch([["arr"]], () => ({ arr: [1, 2, 3] }));
    expect(record.flush()).toBe(true);
    a.patch([["arr", "1"]], doc => ({ ...doc, arr: [1, undefined, 3] }));
    expect(record.flush()).toBe(true);
    const arr = (record.read()?.intent as Tree).arr as unknown[];
    expect(arr).toHaveLength(3);
    expect(arr[1]).toBeUndefined();
  });

  it("a path reducer that clears the domain root is rejected, in the queue and in a transaction", () => {
    const failures: string[] = [];
    const { record } = open(error => failures.push(error.message));
    const a = record.domain("intent", treeCodec);
    a.patch([["slot"]], () => undefined);
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toBeUndefined();
    expect(failures).toEqual([
      "[PersistenceRecord] persistence path reducer cleared intent: [PersistenceRecord] a path reducer must return its domain, not undefined",
    ]);
    expect(
      record.transaction(tx => {
        tx.domain("intent", treeCodec, {}).patch([["slot"]], () => undefined);
      }),
    ).toBe(false);
    expect(record.read()?.intent).toBeUndefined();
  });

  it("deletes a key from a transaction path reducer and prunes its parent", () => {
    const { record } = open();
    const tag = {};
    const a = record.domain("intent", treeCodec, tag);
    a.patch([["a", "b"]], () => ({ a: { b: 1 } }));
    expect(record.flush()).toBe(true);
    expect(
      record.transaction(tx => {
        tx.domain("intent", treeCodec, tag).patch([["a", "b"]], doc => ({
          ...doc,
          a: { b: undefined },
        }));
      }),
    ).toBe(true);
    expect(record.read()?.intent).toEqual({});
  });

  it("claims only paths that changed and treats an equal candidate as a no-op", () => {
    const { record } = open();
    const a = record.domain("intent", treeCodec);
    a.submit(() => ({ left: 1, right: 0 }));
    expect(record.flush()).toBe(true);
    expect(record.stats().ownedPaths).toBe(0);
    const writes = record.stats().writes;
    // An equal new document is a no-op: no write, no new claim.
    a.patch([["left"]], () => ({ left: 1, right: 0 }));
    expect(record.flush()).toBe(true);
    expect(record.stats().writes).toBe(writes);
    expect(record.stats().ownedPaths).toBe(0);
    // Only the changed path of a multi-path patch is claimed: `right` did not
    // change, so another owner can still take it.
    a.patch([["left"], ["right"]], doc => ({ ...doc, left: 2 }));
    expect(record.flush()).toBe(true);
    expect(record.stats().ownedPaths).toBe(1);
    const b = record.domain("intent", treeCodec);
    b.patch([["right"]], doc => ({ ...doc, right: 3 }));
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toEqual({ left: 2, right: 3 });
  });

  it("rejects an exact same-path write from another owner", () => {
    const { record } = open();
    const a = record.domain("intent", treeCodec);
    const b = record.domain("intent", treeCodec);
    a.patch([["slot"]], () => ({ slot: 1 }));
    expect(record.flush()).toBe(true);
    b.patch([["slot"]], () => ({ slot: 2 }));
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toEqual({ slot: 1 });
  });

  it("creates a missing parent for a new layer id and refuses a path the candidate never creates", () => {
    const { record } = open();
    const a = record.domain("intent", treeCodec);
    const b = record.domain("intent", treeCodec);
    a.patch([["layers", "L0", "visible"]], () => ({
      layers: { L0: { visible: true } },
    }));
    expect(record.flush()).toBe(true);
    b.patch([["layers", "L5", "visible"]], doc => ({
      ...doc,
      layers: { ...(doc?.layers as object | undefined), L5: { visible: false } },
    }));
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toEqual({
      layers: { L0: { visible: true }, L5: { visible: false } },
    });
    // A typo that the reducer does not create is not written: no empty L6.
    b.patch([["layers", "L6", "visible"]], doc => doc);
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toEqual({
      layers: { L0: { visible: true }, L5: { visible: false } },
    });
  });

  it("lets one writer tag with two handles write the whole domain", () => {
    const { record } = open();
    const tag = {};
    const a = record.domain("intent", treeCodec, tag);
    const b = record.domain("intent", treeCodec, tag);
    a.submit(() => ({ whole: 1 }));
    b.patch([["slot"]], doc => ({ ...doc, slot: 2 }));
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toEqual({ whole: 1, slot: 2 });
  });

  it("rejects an empty path entry and a path with an empty segment", () => {
    const { record } = open();
    const a = record.domain("intent", treeCodec);
    a.patch([[]], () => ({ hacked: true }));
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toBeUndefined();
    a.patch([[""]], () => ({ hacked: true }));
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toBeUndefined();
    expect(record.stats().ownedPaths).toBe(0);
  });

  it("serializes a domain once per flush however many patches it holds", () => {
    const { record } = open();
    const a = record.domain("intent", treeCodec);
    a.patch([["left"]], doc => ({ ...doc, left: 1 }));
    a.patch([["right"]], doc => ({ ...doc, right: 2 }));
    const before = record.stats().serializes;
    expect(record.flush()).toBe(true);
    expect(record.stats().serializes).toBe(before + 1);
    expect(record.read()?.intent).toEqual({ left: 1, right: 2 });
  });

  it("narrows a partially overlapping replace instead of dropping the entry", () => {
    const { record } = open();
    const a = record.domain("intent", treeCodec);
    a.patch([["left"], ["right", "x", "y"]], doc => ({
      ...doc,
      left: 1,
      right: { x: { y: 2 } },
    }));
    // The new absolute patch overlaps `left` only: `right` is kept, `left` is
    // dropped, and the kept entry is narrowed rather than replayed.
    a.patch([["left", "deep"]], doc => ({ ...doc, left: { deep: 3 } }), "replace");
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toEqual({
      right: { x: { y: 2 } },
      left: { deep: 3 },
    });
  });

  it("replace leaves another domain's pending update alone", () => {
    const { record } = open();
    const intent = record.domain("intent", treeCodec);
    const other = record.domain("other", treeCodec);
    other.patch([["o"]], () => ({ o: 1 }));
    intent.patch([["i"]], () => ({ i: 1 }));
    intent.patch([["i"]], () => ({ i: 2 }), "replace");
    expect(record.flush()).toBe(true);
    expect(record.read()).toEqual({
      version: 1,
      intent: { i: 2 },
      other: { o: 1 },
    });
  });

  it("clones one shared ancestor once for sibling paths", () => {
    const { record } = open();
    const a = record.domain("intent", treeCodec);
    a.patch(
      [
        ["a", "b"],
        ["a", "c"],
      ],
      () => ({ a: { b: 1, c: 2 } }),
    );
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toEqual({ a: { b: 1, c: 2 } });
  });

  it("treats an undefined candidate ancestor as creatable but never as a write", () => {
    const { record } = open();
    const a = record.domain("intent", treeCodec);
    a.patch([["a", "b"]], () => ({ a: undefined }));
    expect(record.flush()).toBe(true);
    // The path is absent from the candidate, so nothing is written or claimed.
    expect(record.read()?.intent).toBeUndefined();
    expect(record.stats().ownedPaths).toBe(0);
  });

  it("writes an array index when the candidate root is an array", () => {
    const { port } = memoryStorage();
    const record = persistenceKernelOf({}, { storage: port }).registerRecord<{
      intent: unknown[];
    }>({ key: "list", version: 1 });
    const a = record.domain("intent", {
      parse: (raw: unknown): unknown[] | undefined =>
        Array.isArray(raw) ? raw : undefined,
      serialize: (value: unknown[]): unknown => value,
    });
    a.patch([["0"]], () => [7]);
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toEqual([7]);
  });

  it("restores every claimed path of an owner after a rolled-back transaction", () => {
    const { record } = open();
    const tag = {};
    const a = record.domain("intent", treeCodec, tag);
    a.patch([["one"], ["two"]], () => ({ one: 1, two: 2 }));
    expect(record.flush()).toBe(true);
    expect(record.stats().ownedPaths).toBe(2);
    expect(
      record.transaction(tx => {
        tx.domain("intent", treeCodec, tag).patch([["three"]], () => ({
          one: 1,
          two: 2,
          three: 3,
        }));
        throw new Error("abort");
      }),
    ).toBe(false);
    expect(record.stats().ownedPaths).toBe(2);
    expect(record.read()?.intent).toEqual({ one: 1, two: 2 });
  });

  it("releases one owner's paths without disturbing another owner's subtree", () => {
    const { record } = open();
    const a = record.domain("intent", treeCodec);
    const b = record.domain("intent", treeCodec);
    a.patch([["shared", "a"]], () => ({ shared: { a: 1 } }));
    b.patch([["shared", "b"]], () => ({ shared: { b: 2 } }));
    expect(record.flush()).toBe(true);
    a.dispose();
    // The released owner leaves the shared ancestor to the survivor.
    expect(record.stats().ownedPaths).toBe(1);
    b.patch([["shared", "b"]], doc => ({
      ...doc,
      shared: { ...(doc?.shared as object | undefined), b: 3 },
    }));
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toEqual({ shared: { a: 1, b: 3 } });
  });
});

describe("path merge rejection and pruning through the public capability", () => {
  it("a candidate missing an intermediate key is not a write", () => {
    const { record } = open();
    const a = record.domain("intent", treeCodec);
    // The writable-chain probe accepts the path (the missing segment could be
    // created), but the path itself is absent from the candidate, so it is
    // not a write and no empty parent is invented.
    a.patch([["x", "y", "z"]], () => ({ x: {} }));
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toBeUndefined();
    expect(record.stats().ownedPaths).toBe(0);
  });

  it("rejects a leaf under an array authority even when the candidate is an object", () => {
    const failures: string[] = [];
    const { record } = open(error => failures.push(error.message));
    const a = record.domain("intent", treeCodec);
    a.submit(() => [1, 2] as never);
    expect(record.flush()).toBe(true);
    // The authority root is an array: it only takes index segments.
    a.patch([["x"]], () => ({ x: 1 }) as never);
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toEqual([1, 2]);
    expect(failures).toEqual([
      "[PersistenceRecord] persistence path write rejected for intent: [PersistenceRecord] a declared path cannot be written through a non-container parent",
    ]);
  });

  it("rejects a path write when the authority root is a scalar", () => {
    const failures: string[] = [];
    const { record } = open(error => failures.push(error.message));
    const a = record.domain("intent", treeCodec);
    a.submit(() => "text" as never);
    expect(record.flush()).toBe(true);
    // "0" is an own index of the string, so the path reads as present; the
    // write then refuses to replace the scalar root with an object.
    a.patch([["0"]], () => ({ "0": "T" }) as never);
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toBe("text");
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/path write rejected for intent/);
  });

  it("prunes empty ancestors only while they are plain objects", () => {
    const { record } = open();
    const a = record.domain("intent", treeCodec);
    a.patch([["arr"]], () => ({ arr: [{ k: 1 }] }));
    expect(record.flush()).toBe(true);
    a.patch([["arr", "0", "k"]], doc => ({ ...doc, arr: [{ k: undefined }] }));
    expect(record.flush()).toBe(true);
    // The array element is emptied, not spliced: an array keeps its shape.
    const arr = (record.read()?.intent as Tree).arr as unknown[];
    expect(arr).toHaveLength(1);
    expect(arr[0]).toEqual({});
  });

  it("creates an array parent from the candidate when the authority has none", () => {
    const { record } = open();
    const a = record.domain("intent", treeCodec);
    a.patch([["a", "0"]], () => ({ a: [7] }));
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toEqual({ a: [7] });
  });

  it("isolates a throwing path reducer and keeps the authority", () => {
    const failures: string[] = [];
    const { record } = open(error => failures.push(error.message));
    const a = record.domain("intent", treeCodec);
    a.patch([["slot"]], () => ({ slot: 1 }));
    expect(record.flush()).toBe(true);
    a.patch([["slot"]], () => {
      throw new Error("path boom");
    });
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toEqual({ slot: 1 });
    expect(failures).toEqual([
      "[PersistenceRecord] persistence reducer failed for intent: path boom",
    ]);
  });

  it("walks the shared branch when one owner releases an ancestor and a descendant", () => {
    const { record } = open();
    // One logical writer holds both an ancestor and a deep descendant path;
    // the deeper key was claimed first, so it is released first and its prune
    // walks back through the still-owned ancestor.
    const tag = {};
    const deep = record.domain("intent", treeCodec, tag);
    const shallow = record.domain("intent", treeCodec, tag);
    deep.patch([["p", "q", "r"]], () => ({ p: { q: { r: 1 } } }));
    expect(record.flush()).toBe(true);
    expect(record.stats().ownedPaths).toBe(1);
    shallow.patch([["p"]], doc => ({ ...doc, p: { ...(doc?.p as object), mark: 1 } }));
    expect(record.flush()).toBe(true);
    expect(record.stats().ownedPaths).toBe(2);
    deep.dispose();
    // The owner is shared, so nothing is released until its last handle goes.
    expect(record.stats().ownedPaths).toBe(2);
    shallow.dispose();
    expect(record.stats().ownedPaths).toBe(0);
    expect(record.read()?.intent).toEqual({ p: { q: { r: 1 }, mark: 1 } });
    // The whole branch is reclaimable afterwards.
    const next = record.domain("intent", treeCodec);
    next.patch([["p", "q", "r"]], () => ({ p: { q: { r: 2 } } }));
    expect(record.flush()).toBe(true);
    expect(record.read()?.intent).toEqual({ p: { q: { r: 2 }, mark: 1 } });
  });
});

describe("persistence ownership invariant", () => {
  // ownerPaths is the source (one claimed-path set per owner) and the trie is a
  // hand-maintained index over it. The kernel's TEST-ONLY
  // checkOwnershipInvariant folds the source and compares it node by node with
  // the trie, so every sequence below asserts the two representations agree.
  const PATHS: readonly (readonly string[])[] = [
    ["a"],
    ["a", "b"],
    ["a", "b", "c"],
    ["a", "c"],
    ["b"],
    ["b", "a"],
    ["c", "d"],
  ];

  /** Deterministic PRNG (mulberry32), so a failing seed is reproducible. */
  const randomOf = (seed: number): (() => number) => {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };

  /** Copy-on-write update of one path, the reducer shape a path patch uses. */
  const setPath = (
    doc: Tree | undefined,
    path: readonly string[],
    value: unknown,
  ): Tree => {
    const root: Tree = { ...(doc ?? {}) };
    let node = root;
    for (const segment of path.slice(0, -1)) {
      const child = node[segment];
      const copy: Tree =
        child !== null && typeof child === "object" && !Array.isArray(child)
          ? { ...(child as Tree) }
          : {};
      node[segment] = copy;
      node = copy;
    }
    node[path[path.length - 1]!] = value;
    return root;
  };

  it("holds after every acquire / release / rollback of a seeded sequence", () => {
    for (const seed of [1, 2, 3, 7, 11]) {
      const { record, kernel } = open();
      const random = randomOf(seed);
      const pick = <T>(items: readonly T[]): T =>
        items[Math.floor(random() * items.length)]!;
      const tags = [{}, {}, {}];
      const live = new Map<object, DomainHandle<Tree>>();
      let value = 1;
      const handleOf = (tag: object): DomainHandle<Tree> => {
        const handle = live.get(tag) ?? record.domain("intent", treeCodec, tag);
        live.set(tag, handle);
        return handle;
      };
      for (let step = 0; step < 60; step += 1) {
        try {
          const roll = random();
          if (roll < 0.55) {
            const tag = pick(tags);
            const path = pick(PATHS);
            handleOf(tag).patch([path], doc =>
              setPath(doc as Tree | undefined, path, value++),
            );
          } else if (roll < 0.75 && live.size > 0) {
            const tag = pick([...live.keys()]);
            live.get(tag)!.dispose();
            live.delete(tag);
          } else if (roll < 0.85 && live.size > 0) {
            // A second handle for the same writer: the owner survives the first
            // dispose, so the release is a non-last-owner release.
            const tag = pick([...live.keys()]);
            const extra = record.domain("intent", treeCodec, tag);
            const path = pick(PATHS);
            extra.patch([path], doc => setPath(doc as Tree | undefined, path, value++));
            extra.dispose();
          } else {
            // A transaction: half commit, half roll back (snapshot + restore).
            const tag = live.size > 0 ? pick([...live.keys()]) : pick(tags);
            record.transaction(tx => {
              const path = pick(PATHS);
              tx.domain("intent", treeCodec, tag).patch([path], doc =>
                setPath(doc as Tree | undefined, path, value++),
              );
              if (random() < 0.5) throw new Error("rollback");
            });
          }
          record.flush();
          kernel.checkOwnershipInvariant("tree");
        } catch (error) {
          // The seed and step make a random failure reproducible.
          throw new Error(
            `seed ${seed} step ${step}: ${
              error instanceof Error ? error.message : String(error)
            }`,
            { cause: error },
          );
        }
      }
      // The test-only page reload clears the source and the index together.
      kernel.resetForTests();
      kernel.checkOwnershipInvariant("tree");
    }
  });

  it("rebuilds an ancestor after one of two sibling owners releases", () => {
    const { record, kernel } = open();
    const first = record.domain("intent", treeCodec, {});
    const second = record.domain("intent", treeCodec, {});
    first.patch([["a", "b"]], () => ({ a: { b: 1 } }));
    second.patch([["a", "c"]], doc => ({ ...doc, a: { ...(doc?.a as object), c: 2 } }));
    expect(record.flush()).toBe(true);
    kernel.checkOwnershipInvariant("tree");
    // Releasing one sibling must remove its owner from the shared parent too.
    first.dispose();
    kernel.checkOwnershipInvariant("tree");
  });

  it("holds across a rolled-back transaction that staged overlapping paths", () => {
    const { record, kernel } = open();
    const tag = {};
    expect(
      record.transaction(tx => {
        const domain = tx.domain("intent", treeCodec, tag);
        domain.patch([["a", "b"]], () => ({ a: { b: 1 } }));
        domain.patch([["a"]], () => ({ a: { b: 1 } }));
        throw new Error("rollback");
      }),
    ).toBe(false);
    kernel.checkOwnershipInvariant("tree");
  });
});

describe("ownership invariant detector", () => {
  // The checker is a test seam over the record's two representations, so its
  // own divergence branches are exercised by corrupting one side on purpose -
  // every case below is a state a real write bug could produce.
  const opened = () => {
    const { record, kernel } = open();
    const handle = record.domain("intent", treeCodec, {});
    handle.patch([["a", "b"]], () => ({ a: { b: 1 } }));
    expect(record.flush()).toBe(true);
    return { kernel, state: kernel.recordStateForTests("tree")! };
  };
  const onlyOwner = (state: ReturnType<typeof opened>["state"]): number =>
    [...state.ownerPaths.keys()][0]!;

  it("reports a non-JSON path key instead of throwing", () => {
    const { kernel, state } = opened();
    state.ownerPaths.get(onlyOwner(state))!.add("not json");
    expect(() => kernel.checkOwnershipInvariant("tree")).toThrow(/non-JSON path key/);
  });

  it("reports a path key that is not a string array", () => {
    const { kernel, state } = opened();
    state.ownerPaths.get(onlyOwner(state))!.add("5");
    expect(() => kernel.checkOwnershipInvariant("tree")).toThrow(/malformed path key/);
  });

  it("reports one path claimed by two owners", () => {
    const { kernel, state } = opened();
    const owner = onlyOwner(state);
    state.ownerPaths.set(owner + 100, new Set(state.ownerPaths.get(owner)!));
    expect(() => kernel.checkOwnershipInvariant("tree")).toThrow(/claimed by owners/);
  });

  it("reports a node whose owner disagrees with the source", () => {
    const { kernel, state } = opened();
    Object.assign(state.ownership.children.get("a")!.children.get("b")!, {
      owner: 99,
    });
    expect(() => kernel.checkOwnershipInvariant("tree")).toThrow(/a\.b: owner 99 != 1/);
  });

  it("reports a subtree owner set that disagrees with the source", () => {
    const { kernel, state } = opened();
    state.ownership.subtreeOwners.add(99);
    expect(() => kernel.checkOwnershipInvariant("tree")).toThrow(
      /<root>: subtreeOwners/,
    );
  });

  it("reports a missing child the source still claims", () => {
    const { kernel, state } = opened();
    state.ownership.children.clear();
    expect(() => kernel.checkOwnershipInvariant("tree")).toThrow(/missing child a/);
  });

  it("reports an extra child the source does not claim", () => {
    const { kernel, state } = opened();
    const leaf = state.ownership.children.get("a")!.children.get("b")!;
    state.ownership.children.set("zzz", leaf);
    expect(() => kernel.checkOwnershipInvariant("tree")).toThrow(/extra child zzz/);
  });

  it("reports an unknown record key", () => {
    const { kernel } = opened();
    expect(() => kernel.checkOwnershipInvariant("missing")).toThrow(
      /no record "missing"/,
    );
  });
});

// Branches no public capability can reach (defensive guards kept in
// production, documented here instead of ignored):
// Named anchors, not line numbers: the pins drifted once already, and the
// branch names survive a move.
// - `ownershipRelease`'s missing-segment return: the trie only prunes nodes
//   with no owner and no children, and every released key was acquired from
//   the same trie before it was stored in ownerPaths.
// - `ownershipRelease`'s leaf owner mismatch: a key is released only by the
//   owner that claimed it, and ownership conflicts keep another owner off the
//   same exact path.
// - `ensureDomain` / `restoreDomain` (`domain === undefined`): a record's
//   domain map is never cleared or deleted.
// - `writableCandidateChain`'s post-loop return: every canonical path is
//   non-empty, so each iteration returns.
// - `cloneOnce`'s cache hit: every ancestor is reached through its own clone,
//   so the same object is never cloned twice in one merge.
// - `writePath`'s non-container source: a path that is present in the
//   candidate implies every intermediate candidate node is an object.
// - `writeRecordState`'s empty-dirty early return: queue.ts checks the dirty
//   set before calling it, its only caller.
