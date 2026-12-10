import { describe, expect, it, vi } from "vitest";
import {
  countChildLayers,
  countChildLayersOf,
  findLeaf,
  isGroupNode,
  someLeaf,
  walkLeaf,
  walkTree,
} from "#core/layer/index.js";
import * as CONST from "#core/layer/index.js";
import {
  childrenOf as childrenOfTree,
  findNode,
} from "#core/layer/runtime/walkLeaf.js";

// A minimal Leaflet-style container: eachLayer callback style.
const group = (...children: unknown[]) => ({
  eachLayer: (fn: (l: unknown) => void) => children.forEach(fn),
});

const leaf = (tag = "") => ({ __tag: tag });

describe("walkLeaf", () => {
  it("visits every leaf and skips groups", () => {
    const a = leaf("a");
    const b = leaf("b");
    const g = group(a, b);
    const visited: string[] = [];
    walkLeaf(g, l => visited.push((l as { __tag: string }).__tag));
    expect(visited).toEqual(["a", "b"]);
  });

  it("depth guard: does not recurse past maxDepth", () => {
    const deepLeaf = leaf("deep");
    const g = group(deepLeaf);
    const visited: string[] = [];
    // maxDepth=0: the container itself is visited at depth=0 (0 > 0 is false),
    // but its child at depth=1 > 0 returns early.
    walkLeaf(g, l => visited.push((l as { __tag: string }).__tag), 0, 0);
    expect(visited).toEqual([]);
  });

  it("returns early on a falsy layer", () => {
    const fn = vi.fn();
    walkLeaf(null, fn);
    walkLeaf(undefined, fn);
    expect(fn).not.toHaveBeenCalled();
  });

  it("registry fallback: enumerates children via _layers when eachLayer is absent", () => {
    const a = leaf("a");
    const b = leaf("b");
    // A node with _layers but no eachLayer — childrenOf falls through to
    // internalLayers and reads Object.values(reg).
    const node = { _layers: { 0: a, 1: b } };
    const visited: string[] = [];
    walkLeaf(node, l => visited.push((l as { __tag: string }).__tag));
    expect(visited).toEqual(["a", "b"]);
  });

  it("a node whose eachLayer read throws is walked as a leaf, not an abort", () => {
    // The container decision reads `eachLayer` before enumeration does. A
    // getter that throws there has to answer "not a container" so the walk
    // reaches the node as a leaf and the caller keeps its result.
    const hostile = Object.defineProperty({}, "eachLayer", {
      get() {
        throw new Error("getter boom");
      },
    });
    const visited: unknown[] = [];
    expect(() => walkLeaf(hostile, l => visited.push(l))).not.toThrow();
    expect(visited).toEqual([hostile]);
  });

  it("childrenOf: a group whose eachLayer throws contributes no children", () => {
    // A walk is a query, so one hostile node must not abort the caller. The
    // node still has to read as a container here - safeGroupLike answers from
    // the same `eachLayer` that later throws when it is called - so the
    // enumeration itself is the thing that has to survive it.
    const hostile = {
      eachLayer: () => {
        throw new Error("eachLayer boom");
      },
    };
    const visited: unknown[] = [];
    expect(() => walkLeaf(hostile, l => visited.push(l))).not.toThrow();
    expect(visited).toEqual([]);
  });

  it("childrenOf: returns [] when internalLayers is falsy (defensive fallback)", async () => {
    // The adapter is mocked via `vi.doMock` + `vi.resetModules` + a fresh
    // dynamic import so walkLeaf's own `import … from "#core/leafletAdapter.js"`
    // resolves to the mock — a top-level `vi.mock` only intercepts imports
    // from the test file itself. The mock lets `isGroupLike` and
    // `internalLayers` disagree (the one case the real adapter cannot produce),
    // which is the branch `: []` on line 41 exists to handle.
    vi.doMock("#core/leafletAdapter.js", () => ({
      isGroupLike: (node: unknown) =>
        Boolean((node as { __forceGroup?: unknown }).__forceGroup),
      internalLayers: () => undefined,
    }));
    vi.resetModules();
    const { walkLeaf: walkLeafMocked } = await import("#core/layer/index.js");
    const node = { __forceGroup: true };
    const visited: unknown[] = [];
    walkLeafMocked(node, l => visited.push(l));
    expect(visited).toEqual([]);
  });
});

describe("walkTree", () => {
  it("visits groups and leaves", () => {
    const a = leaf("a");
    const g = group(a);
    const visited: unknown[] = [];
    walkTree(g, l => visited.push(l));
    expect(visited).toEqual([g, a]);
  });

  it("depth guard: does not recurse past maxDepth", () => {
    const deepLeaf = leaf("deep");
    const g = group(deepLeaf);
    const visited: unknown[] = [];
    // maxDepth=0: container visited at depth=0, child at depth=1 is skipped.
    walkTree(g, l => visited.push(l), 0, 0);
    expect(visited).toEqual([g]);
  });
});

describe("findLeaf", () => {
  it("returns the first leaf for which pred produces a value", () => {
    const a = leaf("a");
    const b = leaf("b");
    const g = group(a, b);
    const result = findLeaf(g, l =>
      (l as { __tag: string }).__tag === "b" ? "found" : undefined,
    );
    expect(result).toBe("found");
  });

  it("skips children whose pred returns undefined and continues the search", () => {
    // The undefined branch of `if (r !== undefined) return r` — the first child
    // returns undefined, the second returns a value, and the walk must skip
    // the first and return the second.
    const miss = leaf("miss");
    const hit = leaf("hit");
    const g = group(miss, hit);
    const result = findLeaf(g, l =>
      (l as { __tag: string }).__tag === "hit" ? "value" : undefined,
    );
    expect(result).toBe("value");
  });

  it("returns undefined when no leaf matches and depth is exceeded", () => {
    const g = group(leaf("x"));
    const result = findLeaf(g, () => undefined, 0, 0);
    expect(result).toBeUndefined();
  });
});

describe("findNode", () => {
  const declared = (value: string, children: unknown[] = []) => ({
    options: { foliplus: { label: { field: value } } },
    eachLayer: (fn: (l: unknown) => void) => children.forEach(fn),
  });

  it("returns the group's own value, which walkLeaf never visits", () => {
    const g = declared("on-container", [leaf("a")]);
    const result = findNode(
      g,
      n =>
        (n as { options?: { foliplus?: { label?: { field: string } } } }).options
          ?.foliplus?.label?.field,
    );
    expect(result).toBe("on-container");
  });

  it("root first: the group's own value wins over a child's", () => {
    const g = declared("outer", [declared("inner")]);
    let visits = 0;
    const result = findNode(g, n => {
      visits += 1;
      return (n as { options?: { foliplus?: { label?: { field: string } } } }).options
        ?.foliplus?.label?.field;
    });
    expect(result).toBe("outer");
    expect(visits).toBe(1);
  });

  it("descends into children when the group declares nothing", () => {
    const child = declared("on-child");
    const g = { eachLayer: (fn: (l: unknown) => void) => fn(child) };
    const result = findNode(
      g,
      n =>
        (n as { options?: { foliplus?: { label?: { field: string } } } }).options
          ?.foliplus?.label?.field,
    );
    expect(result).toBe("on-child");
  });

  it("returns the first hit and skips the remaining siblings", () => {
    const miss = leaf("miss");
    const hit = declared("hit");
    const after = declared("after");
    const g = group(miss, hit, after);
    let visits = 0;
    const result = findNode(g, n => {
      visits += 1;
      return (n as { options?: { foliplus?: { label?: { field: string } } } }).options
        ?.foliplus?.label?.field;
    });
    expect(result).toBe("hit");
    expect(visits).toBe(3); // g, miss, hit — after is never visited
  });

  it("depth guard: does not recurse past maxDepth", () => {
    const g = group(declared("deep"));
    const result = findNode(
      g,
      n =>
        (n as { options?: { foliplus?: { label?: { field: string } } } }).options
          ?.foliplus?.label?.field,
      0,
      0,
    );
    expect(result).toBeUndefined();
  });

  it("returns undefined on a falsy layer and when nothing is declared", () => {
    const pred = vi.fn(() => undefined);
    expect(findNode(null, pred)).toBeUndefined();
    expect(pred).not.toHaveBeenCalled();
    const g = group(leaf("a"), leaf("b"));
    expect(findNode(g, () => undefined)).toBeUndefined();
  });
});

describe("someLeaf", () => {
  it("returns true when any leaf matches", () => {
    const g = group(leaf("a"), leaf("b"));
    expect(someLeaf(g, () => true)).toBe(true);
  });

  it("returns false when no leaf matches", () => {
    const g = group(leaf("a"), leaf("b"));
    expect(someLeaf(g, () => false)).toBe(false);
  });

  it("depth guard: returns false when depth is exceeded", () => {
    const g = group(leaf("x"));
    expect(someLeaf(g, () => true, 0, 0)).toBe(false);
  });
});

describe("isGroupNode", () => {
  it("true when eachLayer is a function", () => {
    expect(isGroupNode({ eachLayer: () => {} })).toBe(true);
  });

  it("false when eachLayer is absent", () => {
    expect(isGroupNode({})).toBe(false);
    expect(isGroupNode(null)).toBe(false);
    expect(isGroupNode(undefined)).toBe(false);
  });

  it("false, not throwing, when the eachLayer read itself throws", () => {
    // A third-party or cross-realm node can be a class whose getter throws.
    // "No child registry" is the only honest reading of a read that failed.
    const hostile = Object.defineProperty({}, "eachLayer", {
      get() {
        throw new Error("getter boom");
      },
    });
    expect(() => isGroupNode(hostile)).not.toThrow();
    expect(isGroupNode(hostile)).toBe(false);
  });
});

describe("countChildLayers", () => {
  const makeGroup = (children: unknown[] = []) => {
    const c: any = {
      options: {},
      clearLayers: vi.fn(),
      getBounds: vi.fn(),
      addLayer: vi.fn(),
      removeLayer: vi.fn(),
      getLayers: vi.fn(() => children),
      _layers: {},
    };
    c.eachLayer = vi.fn((fn: (child: unknown) => void) => {
      for (const child of children) fn(child);
    });
    return c;
  };

  it("countChildLayers: direct children, not deep leaves", () => {
    const leaf1: any = { options: {} };
    const leaf2: any = { options: {} };
    const inner = makeGroup([leaf1]);
    const outer = makeGroup([inner, leaf2]);
    expect(countChildLayersOf(outer)).toBe(2);
    expect(countChildLayersOf(inner)).toBe(1);
    expect(countChildLayersOf(makeGroup([]))).toBe(0);
  });

  it("countChildLayers: a missing layer counts zero", () => {
    // The guard arm: countChildLayers(null | undefined) must read 0, never
    // dereference the node. A container row always passes a real layer, so
    // this arm is the defensive floor.
    expect(countChildLayers(null as unknown as L.Layer)).toBe(0);
    expect(countChildLayers(undefined as unknown as L.Layer)).toBe(0);
  });
});

describe("walkTree / walkLeaf", () => {
  const group = () => {
    const a = {};
    const b = {};
    return {
      a,
      b,
      layer: {
        eachLayer: (fn: (l: L.Layer) => void) => {
          fn(a as L.Layer);
          fn(b as L.Layer);
        },
      },
    };
  };

  it("walks groups and leaves", () => {
    const { a, b, layer } = group();
    const visited: L.Layer[] = [];
    walkTree(layer as never, l => visited.push(l));
    expect(visited).toEqual([layer, a, b]);
  });

  it("walkLeaf visits only leaves", () => {
    const { a, b, layer } = group();
    const visited: L.Layer[] = [];
    walkLeaf(layer as never, l => visited.push(l));
    expect(visited).toEqual([a, b]);
  });

  it("handles a plain layer with no children", () => {
    const plain = {};
    const visited: L.Layer[] = [];
    walkTree(plain as never, l => visited.push(l));
    expect(visited).toEqual([plain]);
  });

  it("walks the _layers map when eachLayer is absent", () => {
    const a = {};
    const layer = { _layers: { a } };
    const visited: L.Layer[] = [];
    walkLeaf(layer as never, l => visited.push(l));
    expect(visited).toEqual([a]);
  });

  it("walks only a node's own registry entries, not inherited ones", () => {
    // Leaflet's registries are plain objects, so a registry built on a
    // prototype would expose its keys to `for..in`. Only entries the node
    // actually owns are children of its tree.
    const own = { own: true };
    const registry = Object.assign(Object.create({ inherited: {} }), { own });
    const visited: L.Layer[] = [];
    walkLeaf({ _layers: registry } as never, l => visited.push(l));
    expect(visited).toEqual([own]);
  });

  it("recurses into nested _layers (fallback branch)", () => {
    // The fallback is distinguished only by which node ends up leaf: the
    // _layers branch recurses without calling fn, so a group that
    // carries _layers is never itself visited. Tag the real leaf and assert
    // on the tag — an empty {} is indistinguishable from a non-recursion.
    const leaf = { leaf: true };
    const outer = { _layers: { inner: { _layers: { leaf } } } };
    const visited: L.Layer[] = [];
    walkLeaf(outer as never, l => visited.push(l));
    expect(visited).toEqual([leaf]);
  });

  it("respects the recursion depth limit", () => {
    const depth = CONST.RECURSION.LAYER_DEPTH + 2;
    // Build a chain of eachLayer groups deeper than LAYER_DEPTH.
    let tail: L.Layer = {
      eachLayer: (fn: (l: L.Layer) => void) => fn({} as L.Layer),
    };
    for (let i = 0; i < depth; i++) {
      const next = tail;
      tail = { eachLayer: (fn: (l: L.Layer) => void) => fn(next as L.Layer) };
    }
    const visited: L.Layer[] = [];
    walkTree(tail as never, l => visited.push(l));
    // traverse() stops once depth exceeds LAYER_DEPTH, so a correct limit
    // visits exactly LAYER_DEPTH + 1 nodes (depths 0..LAYER_DEPTH). An
    // absent limit visits depth + 1; one level early visits LAYER_DEPTH.
    expect(visited.length).toBe(CONST.RECURSION.LAYER_DEPTH + 1);
  });

  it("skips a null layer", () => {
    const visited: L.Layer[] = [];
    walkTree(null as never, l => visited.push(l));
    expect(visited).toEqual([]);
  });
});

describe("childrenOf depth", () => {
  const leaf = (tag: string) => ({ options: {}, __tag: tag });
  const groupWith = (...children: unknown[]) => ({
    options: {},
    eachLayer: (fn: (child: unknown) => void) => children.forEach(fn),
  });

  it("defaults to direct children only (existing call sites keep their count)", () => {
    const a = leaf("a");
    const b = leaf("b");
    const inner = groupWith(b);
    const outer = groupWith(inner, a);
    expect(childrenOfTree(outer)).toEqual([inner, a]);
    expect(childrenOfTree(outer, 1)).toEqual([inner, a]);
    expect(countChildLayers(outer)).toBe(2);
    expect(countChildLayersOf(outer)).toBe(2);
  });

  it("maxDepth=2 flattens one nested level in pre-order", () => {
    const a = leaf("a");
    const b = leaf("b");
    const inner = groupWith(b);
    const outer = groupWith(inner, a);
    expect(childrenOfTree(outer, 2)).toEqual([inner, b, a]);
    expect(countChildLayers(outer, 2)).toBe(3);
    expect(countChildLayersOf(outer, 2)).toBe(3);
  });

  it("maxDepth=0 reads no children", () => {
    const outer = groupWith(leaf("a"));
    expect(childrenOfTree(outer, 0)).toEqual([]);
    expect(countChildLayers(outer, 0)).toBe(0);
  });

  it("clamps deep requests to CONST.RECURSION.LAYER_DEPTH", () => {
    let root: unknown = leaf("bottom");
    for (let i = 0; i < CONST.RECURSION.LAYER_DEPTH + 4; i++) root = groupWith(root);
    expect(childrenOfTree(root, 999)).toHaveLength(CONST.RECURSION.LAYER_DEPTH);
    expect(countChildLayers(root, -3)).toBe(0);
    expect(countChildLayers(root, Number.NaN)).toBe(0);
  });

  it("a cyclic child registry terminates and does not duplicate ancestors", () => {
    const b: { eachLayer?: (fn: (child: unknown) => void) => void } = {};
    const a = {
      eachLayer: (fn: (child: unknown) => void) => fn(b),
    };
    b.eachLayer = fn => fn(a);
    const out = childrenOfTree(a, CONST.RECURSION.LAYER_DEPTH);
    expect(out).toEqual([b, a]);
  });

  it("a legitimate child shared by two parents is reported twice", () => {
    const shared = leaf("shared");
    const p1 = groupWith(shared);
    const p2 = groupWith(shared);
    const root = groupWith(p1, p2);
    expect(childrenOfTree(root, 2).filter(x => x === shared)).toHaveLength(2);
    expect(countChildLayers(root, 2)).toBe(4);
  });

  it("positive infinity clamps to the cap; -infinity and NaN read nothing", () => {
    let root: unknown = leaf("bottom");
    for (let i = 0; i < CONST.RECURSION.LAYER_DEPTH + 2; i++) root = groupWith(root);
    expect(childrenOfTree(root, Number.POSITIVE_INFINITY)).toHaveLength(
      CONST.RECURSION.LAYER_DEPTH,
    );
    expect(childrenOfTree(root, Number.NEGATIVE_INFINITY)).toEqual([]);
    expect(childrenOfTree(root, Number.NaN)).toEqual([]);
  });
});
