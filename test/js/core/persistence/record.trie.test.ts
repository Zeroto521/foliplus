// test/js/core/persistence/record.trie — the ownership trie is a
// pure projection of ownerPaths. A seeded property test pins the fold against
// an independent oracle and proves a tampered index is rejected.
import { describe, expect, it } from "vitest";
import {
  type RecordState,
  assertOwnershipConsistent,
  conflictingPath,
  createRecordState,
  mergeDeclared,
} from "#core/persistence/record.js";

type IndexNode = {
  owner: number | undefined;
  children: Map<string, IndexNode>;
  subtreeOwners: Set<number>;
};

const createState = (): RecordState =>
  createRecordState(
    { key: "ownership-index", version: 1 },
    {
      storage: { read: () => undefined, write: () => true, remove: () => true },
      debounceMs: 1,
      retryDelaysMs: [],
    },
  );

/** Fixed-seed PRNG (mulberry32) so a failure is reproducible from the seed. */
const seededRandom = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const pick = <T>(random: () => number, items: readonly T[]): T =>
  items[Math.floor(random() * items.length)]!;

/** Independent fold of the authority: every claimed path adds its owner to
 *  each subtree set on the way down and marks the leaf. */
const fold = (ownerPaths: ReadonlyMap<number, ReadonlySet<string>>): IndexNode => {
  const root: IndexNode = {
    owner: undefined,
    children: new Map(),
    subtreeOwners: new Set(),
  };
  for (const [owner, keys] of ownerPaths) {
    for (const key of keys) {
      const segments = JSON.parse(key) as string[];
      let node = root;
      node.subtreeOwners.add(owner);
      for (const segment of segments) {
        let child = node.children.get(segment);
        if (child === undefined) {
          child = { owner: undefined, children: new Map(), subtreeOwners: new Set() };
          node.children.set(segment, child);
        }
        child.subtreeOwners.add(owner);
        node = child;
      }
      node.owner = owner;
    }
  }
  return root;
};

const isPrefix = (left: readonly string[], right: readonly string[]): boolean =>
  left.length <= right.length && left.every((part, index) => part === right[index]);

/** A prefix-free path set: no claimed path is an ancestor or descendant of
 *  another, so the fold is conflict-free by construction. */
const generateOwnerPaths = (random: () => number): Map<number, Set<string>> => {
  const alphabet = ["a", "b", "c", "d"];
  const owners = 2 + Math.floor(random() * 4);
  const ownerPaths = new Map<number, Set<string>>();
  const claimed: string[][] = [];
  for (let owner = 1; owner <= owners; owner += 1) {
    const paths = new Set<string>();
    const count = Math.floor(random() * 5);
    for (let index = 0; index < count; index += 1) {
      const depth = 1 + Math.floor(random() * 3);
      const candidate = Array.from({ length: depth }, () => pick(random, alphabet));
      const clashes = claimed.some(
        other => isPrefix(other, candidate) || isPrefix(candidate, other),
      );
      if (clashes) continue;
      claimed.push(candidate);
      paths.add(JSON.stringify(candidate));
    }
    if (paths.size > 0) ownerPaths.set(owner, paths);
  }
  return ownerPaths;
};

const setAuthority = (
  state: RecordState,
  ownerPaths: ReadonlyMap<number, ReadonlySet<string>>,
): void => {
  state.ownerPaths.clear();
  for (const [owner, keys] of ownerPaths) state.ownerPaths.set(owner, new Set(keys));
  state.isOwnershipDirty = true;
};

/** Force the fold through the conflict walk (which reads the index). */
const foldThroughConflictWalk = (state: RecordState): void => {
  conflictingPath(state, -1, [["probe"]]);
};

const collectNodes = (
  root: IndexNode,
  prefix: readonly string[] = [],
): Array<{ node: IndexNode; prefix: string[] }> => {
  const nodes = [{ node: root, prefix: [...prefix] }];
  for (const [segment, child] of root.children) {
    nodes.push(...collectNodes(child, [...prefix, segment]));
  }
  return nodes;
};

describe("persistence ownership index", () => {
  it("rejects a non-string path segment at runtime", () => {
    const state = createState();
    const badPath: string[] = JSON.parse("[7]");
    expect(conflictingPath(state, 1, [badPath])).toEqual([7]);
    assertOwnershipConsistent(state);
  });

  it("rejects an authority key that is not a JSON string array", () => {
    const state = createState();
    setAuthority(state, new Map([[1, new Set([JSON.stringify(["a"])])]]));
    foldThroughConflictWalk(state);
    // The index is current; corrupt only the authority key it is projected
    // from, so the check reports the key instead of a fold mismatch.
    state.ownerPaths.set(1, new Set(["not-json"]));
    expect(() => assertOwnershipConsistent(state)).toThrow(/non-JSON path key/);
    state.ownerPaths.set(1, new Set([JSON.stringify(7)]));
    expect(() => assertOwnershipConsistent(state)).toThrow(/non-array path key/);
    state.ownerPaths.set(1, new Set([JSON.stringify(["a", 7])]));
    expect(() => assertOwnershipConsistent(state)).toThrow(/non-string path segment/);
    state.ownerPaths.set(1, new Set([JSON.stringify([])]));
    expect(() => assertOwnershipConsistent(state)).toThrow(/empty path key/);
    state.ownerPaths.set(1, new Set([JSON.stringify(["a", ""])]));
    expect(() => assertOwnershipConsistent(state)).toThrow(/empty path segment/);
    state.ownerPaths.set(1, new Set([JSON.stringify(["__proto__", "x"])]));
    expect(() => assertOwnershipConsistent(state)).toThrow(/unsafe path segment/);
  });

  it("rebuilds a dirty index from the authority and rejects a malformed key on rebuild", () => {
    const state = createState();
    setAuthority(state, new Map([[1, new Set([JSON.stringify(["a"])])]]));
    expect(state.isOwnershipDirty).toBe(true);
    assertOwnershipConsistent(state);
    expect(state.isOwnershipDirty).toBe(false);
    expect(state.ownership.children.get("a")?.owner).toBe(1);

    // A malformed authority key fails the fold itself, not only the checker.
    setAuthority(state, new Map([[1, new Set(["not-json"])]]));
    expect(() => assertOwnershipConsistent(state)).toThrow(/non-JSON path key/);
    expect(state.isOwnershipDirty).toBe(true);
  });

  it("folds a claimed tree through mergeDeclared and keeps it consistent", () => {
    const state = createState();
    const first = mergeDeclared(state, 1, undefined, { layers: { L0: 1, L1: 2 } }, [
      ["layers", "L0"],
    ]);
    expect(first.ok).toBe(true);
    const second = mergeDeclared(state, 2, undefined, { layers: { L1: 2 } }, [
      ["layers", "L1"],
    ]);
    expect(second.ok).toBe(true);
    expect(conflictingPath(state, 2, [["layers", "L0", "filter"]])).toEqual([
      "layers",
      "L0",
      "filter",
    ]);
    assertOwnershipConsistent(state);
    const keys = [...state.ownerPaths.values()].flatMap(keys => [...keys]);
    expect(keys).toContain('["layers","L0"]');
    expect(keys).toContain('["layers","L1"]');
  });

  it("a hand-built consistent index passes and every kind of tamper is rejected", () => {
    const ownerPaths = new Map<number, Set<string>>([
      [1, new Set([JSON.stringify(["a", "x"]), JSON.stringify(["a", "y"])])],
      [2, new Set([JSON.stringify(["a", "z"]), JSON.stringify(["b"])])],
    ]);
    const consistent = fold(ownerPaths);
    const state = createState();
    setAuthority(state, ownerPaths);
    state.isOwnershipDirty = false;
    state.ownership = consistent;
    assertOwnershipConsistent(state);

    const tampers: Array<{ name: string; apply: (root: IndexNode) => void }> = [
      {
        name: "subtree owner dropped",
        apply: root => {
          root.subtreeOwners.delete(1);
        },
      },
      {
        name: "leaf owner changed",
        apply: root => {
          root.children.get("b")!.owner = 9;
        },
      },
      {
        name: "child node removed",
        apply: root => {
          root.children.delete("b");
        },
      },
      {
        name: "phantom subtree owner added",
        apply: root => {
          root.subtreeOwners.add(7);
        },
      },
      {
        name: "phantom child node added",
        apply: root => {
          root.children.set("ghost", {
            owner: undefined,
            children: new Map(),
            subtreeOwners: new Set(),
          });
        },
      },
      {
        name: "leaf owner cleared",
        apply: root => {
          root.children.get("b")!.owner = undefined;
        },
      },
      {
        name: "ancestor claims a path it does not own",
        apply: root => {
          root.children.get("a")!.owner = 1;
        },
      },
    ];
    for (const tamper of tampers) {
      const broken = fold(ownerPaths);
      tamper.apply(broken);
      state.ownership = broken;
      expect(() => assertOwnershipConsistent(state), tamper.name).toThrow(
        /ownership index is inconsistent/,
      );
    }
  });

  it("property: a seeded fold is consistent and a random tamper is rejected", () => {
    const random = seededRandom(0x5eed2027);
    let checked = 0;
    for (let round = 0; round < 200; round += 1) {
      const ownerPaths = generateOwnerPaths(random);
      const state = createState();
      setAuthority(state, ownerPaths);
      foldThroughConflictWalk(state);
      assertOwnershipConsistent(state);

      const nodes = collectNodes(state.ownership as IndexNode);
      const target = pick(random, nodes);
      const kind = Math.floor(random() * 4);
      if (kind === 0) {
        const owners = [...target.node.subtreeOwners];
        if (owners.length > 0) target.node.subtreeOwners.delete(pick(random, owners));
        else target.node.subtreeOwners.add(999);
      } else if (kind === 1) {
        const entries = [...target.node.children];
        if (entries.length > 0) target.node.children.delete(pick(random, entries)[0]);
        else target.node.subtreeOwners.add(999);
      } else if (kind === 2) {
        target.node.subtreeOwners.add(999);
      } else {
        target.node.owner =
          target.node.owner === undefined ? 999 : target.node.owner + 1000;
      }
      expect(() => assertOwnershipConsistent(state), `round ${round}`).toThrow(
        /ownership index is inconsistent/,
      );
      checked += 1;
    }
    expect(checked).toBe(200);
  });
});
