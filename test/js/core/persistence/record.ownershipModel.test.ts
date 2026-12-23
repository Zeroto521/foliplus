// test/js/core/persistence/record.ownershipModel — the ownership projection
// against an independent reference model, through the public kernel API.
//
// Ownership answers one question: may this writer write this path? The record
// keeps the claimed paths as its authority and projects them into an index for
// the answer. This test re-implements the rule directly (two writers conflict
// when one path is a prefix of the other) and checks the record's answer after
// every acquire / release / non-last release / rollback, plus the owned-path
// count the record reports. No internal state is read or corrupted.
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

const open = () => {
  const { port, store } = memoryStorage();
  const kernel = persistenceKernelOf({}, { storage: port });
  const record = kernel.registerRecord<{ intent: Tree }>({
    key: "tree",
    version: 1,
  });
  return { record, store };
};

/** The reference model: live handles and claimed paths per writer tag. */
interface Model {
  handles: Map<object, number>;
  claims: Map<object, Set<string>>;
}

const cloneModel = (model: Model): Model => ({
  handles: new Map(model.handles),
  claims: new Map([...model.claims].map(([tag, keys]) => [tag, new Set(keys)])),
});

const isPrefix = (a: readonly string[], b: readonly string[]): boolean =>
  a.length <= b.length && a.every((segment, i) => segment === b[i]);

/** The rule under test, written independently: paths conflict across owners
 *  when either is a prefix of the other (equal, ancestor or descendant). */
const modelConflict = (model: Model, tag: object, path: readonly string[]): boolean => {
  for (const [other, keys] of model.claims) {
    if (other === tag) continue;
    for (const key of keys) {
      const claimed = JSON.parse(key) as string[];
      if (isPrefix(claimed, path) || isPrefix(path, claimed)) return true;
    }
  }
  return false;
};

const totalClaims = (model: Model): number => {
  let total = 0;
  for (const keys of model.claims.values()) total += keys.size;
  return total;
};

/** Copy-on-write update of one path; every leaf value is an object so a later
 *  descendant write never meets a scalar parent. */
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

const readAt = (doc: Tree | undefined, path: readonly string[]): unknown => {
  let node: unknown = doc;
  for (const segment of path) {
    if (node === null || typeof node !== "object") return undefined;
    node = (node as Tree)[segment];
  }
  return node;
};

/** Deterministic PRNG (mulberry32), so a failing seed is reproducible. */
const randomOf = (seed: number): (() => number) => {
  let value = seed >>> 0;
  return () => {
    value = (value + 0x6d2b79f5) >>> 0;
    let t = value;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const PATHS: readonly (readonly string[])[] = [
  ["a"],
  ["a", "b"],
  ["a", "b", "c"],
  ["a", "c"],
  ["b"],
  ["b", "a"],
  ["c", "d"],
];

describe("record ownership model", () => {
  it("matches the reference model after every acquire / release / rollback", () => {
    for (const seed of [1, 2, 3, 7, 11]) {
      const { record } = open();
      const random = randomOf(seed);
      const pick = <T>(items: readonly T[]): T =>
        items[Math.floor(random() * items.length)]!;
      const tags = [{}, {}, {}];
      const handles = new Map<object, DomainHandle<Tree>>();
      const model: Model = { handles: new Map(), claims: new Map() };
      let value = 1;
      for (let step = 0; step < 40; step += 1) {
        try {
          const roll = random();
          if (roll < 0.6 || handles.size === 0) {
            const tag = pick(tags);
            let handle = handles.get(tag);
            if (handle === undefined) {
              handle = record.domain("intent", treeCodec, tag);
              handles.set(tag, handle);
              model.handles.set(tag, (model.handles.get(tag) ?? 0) + 1);
              if (!model.claims.has(tag)) model.claims.set(tag, new Set());
            }
            const path = pick(PATHS);
            const predicted = modelConflict(model, tag, path);
            const written = value++;
            handle.patch([path], doc =>
              setPath(doc as Tree | undefined, path, { v: written }),
            );
            record.flush();
            const accepted =
              (readAt(record.read()?.intent, path) as { v?: number } | undefined)?.v ===
              written;
            expect(accepted, `seed ${seed} step ${step} path ${path.join(".")}`).toBe(
              !predicted,
            );
            if (!predicted) model.claims.get(tag)!.add(JSON.stringify(path));
          } else if (roll < 0.75) {
            const tag = pick([...handles.keys()]);
            handles.get(tag)!.dispose();
            const count = model.handles.get(tag)! - 1;
            if (count === 0) {
              handles.delete(tag);
              model.handles.delete(tag);
              model.claims.delete(tag);
            } else {
              model.handles.set(tag, count);
            }
          } else if (roll < 0.85) {
            // A second handle for the same writer: the owner survives the first
            // dispose, so this is a non-last release.
            const tag = pick([...handles.keys()]);
            const extra = record.domain("intent", treeCodec, tag);
            model.handles.set(tag, model.handles.get(tag)! + 1);
            const path = pick(PATHS);
            const predicted = modelConflict(model, tag, path);
            const written = value++;
            extra.patch([path], doc =>
              setPath(doc as Tree | undefined, path, { v: written }),
            );
            record.flush();
            if (!predicted) model.claims.get(tag)!.add(JSON.stringify(path));
            extra.dispose();
            model.handles.set(tag, model.handles.get(tag)! - 1);
          } else {
            // A transaction that stages writes and rolls back: the authority,
            // the index and the reference model must all return to the start.
            const tag = pick([...handles.keys()]);
            const beforeDoc = record.read()?.intent;
            const beforeModel = cloneModel(model);
            const committed = record.transaction(tx => {
              const domain = tx.domain("intent", treeCodec, tag);
              const path = pick(PATHS);
              domain.patch([path], doc =>
                setPath(doc as Tree | undefined, path, value++),
              );
              throw new Error("rollback");
            });
            expect(committed).toBe(false);
            expect(record.read()?.intent).toEqual(beforeDoc);
            model.handles = beforeModel.handles;
            model.claims = beforeModel.claims;
          }
          expect(record.stats().ownedPaths, `seed ${seed} step ${step}`).toBe(
            totalClaims(model),
          );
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
      // Final probe: a fresh writer must be refused exactly where the model says
      // a claim overlaps and accepted everywhere else.
      for (const path of PATHS) {
        const tag = {};
        const probe = record.domain("intent", treeCodec, tag);
        const predicted = modelConflict(model, tag, path);
        probe.patch([path], doc => setPath(doc as Tree | undefined, path, { v: -1 }));
        record.flush();
        const accepted =
          (readAt(record.read()?.intent, path) as { v?: number } | undefined)?.v === -1;
        expect(accepted, `probe ${path.join(".")}`).toBe(!predicted);
        probe.dispose();
      }
    }
  });
});
