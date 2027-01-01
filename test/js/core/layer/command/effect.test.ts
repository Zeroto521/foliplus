// test/js/core/layer/command/effect.test.ts — the ordered effect handler table.
import { asDouble } from "#test/fixture.js";
import { describe, expect, it, vi } from "vitest";
import type { ViewChangeHint } from "#core/event/index.js";
import { runEffects } from "#core/layer/command/effect.js";
import type {
  ApplyPorts,
  LayerRecord,
  OrderDoc,
  OrderView,
} from "#core/layer/index.js";

const layers = [{ id: "a", role: "overlay", name: "a" }] as LayerRecord[];

const node = (
  over: Partial<{
    kind: string;
    parent: string | null;
    rank: string;
    tombstone: boolean;
    name: string;
    assignment: string;
  }> = {},
): unknown => ({ kind: "layer", parent: null, rank: "a0", ...over });

const docWith = (nodes: Record<string, unknown>): OrderDoc => ({ nodes }) as OrderDoc;

const docWithFilters = (filters: unknown): OrderDoc =>
  ({ nodes: {}, filters }) as OrderDoc;

const doc = (): OrderDoc =>
  asDouble<OrderDoc>({ nodes: { "layer:a": { kind: "layer", rank: "a0" } } });

const manyDoc = (count = 17): OrderDoc =>
  ({
    nodes: Object.fromEntries(
      Array.from({ length: count }, (_, i) => [
        `layer:n${i}`,
        { kind: "layer", rank: `r${i}` },
      ]),
    ),
  }) as OrderDoc;

const view = (): OrderView => ({ rows: {}, z: ["z"], folderView: {} }) as OrderView;

const ports = (listeners = true, current: OrderDoc = doc()) => {
  const calls: string[] = [];
  const seen: { version?: number; hints?: readonly ViewChangeHint[] } = {};
  const p: ApplyPorts = {
    current,
    layers,
    assign: () => calls.push("assign"),
    commit: () => calls.push("commit"),
    normalizeGroups: () => calls.push("normalizeGroups"),
    persist: () => calls.push("persist"),
    nextViewVersion: () => {
      calls.push("version");
      return 7;
    },
    hasViewChangedListeners: () => listeners,
    rebuild: version => {
      seen.version = version;
      calls.push(`rebuild:${version}`);
    },
    publish: (version, hints) => {
      seen.hints = hints;
      calls.push(`publish:${version}:${hints.length}`);
    },
  };
  return { p, calls, seen };
};

const publishedHints = (current: OrderDoc, next: OrderDoc) => {
  const { p, seen } = ports(true, current);
  runEffects({
    next,
    options: { persistMode: false },
    ports: p,
    resolve: () => view(),
  });
  return seen.hints!;
};

describe("runEffects", () => {
  it("allocates the version once at the resolve exit and shares it with rebuild/publish", () => {
    const { p, calls, seen } = ports();
    const resolved = view();
    const resolve = vi.fn(() => {
      calls.push("resolve");
      return resolved;
    });
    const got = runEffects({
      next: doc(),
      options: { persistMode: true },
      ports: p,
      resolve,
    });
    expect(got).toBe(resolved);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([
      "assign",
      "resolve",
      "version",
      "commit",
      "normalizeGroups",
      "persist",
      "rebuild:7",
      "publish:7:1",
    ]);
    expect(seen.version).toBe(7);
    expect(seen.hints!.length).toBe(1);
  });

  it("skips only persist when opts.persist is false", () => {
    const { p, calls } = ports();
    runEffects({
      next: doc(),
      options: { persistMode: false },
      ports: p,
      resolve: () => {
        calls.push("resolve");
        return view();
      },
    });
    expect(calls).toEqual([
      "assign",
      "resolve",
      "version",
      "commit",
      "normalizeGroups",
      "rebuild:7",
      "publish:7:1",
    ]);
  });

  it("still allocates one version but publishes an empty hint list with no listeners", () => {
    const { p, calls, seen } = ports(false);
    const versionPort = vi.spyOn(p, "nextViewVersion");
    runEffects({
      next: doc(),
      options: { persistMode: true },
      ports: p,
      resolve: () => view(),
    });
    expect(versionPort).toHaveBeenCalledTimes(1);
    expect(calls.filter(c => c === "version")).toHaveLength(1);
    expect(seen.version).toBe(7);
    expect(seen.hints).toEqual([]);
    expect(calls).toContain("publish:7:0");
  });

  it("derives each hint kind from a real node transition", () => {
    const cases: Array<{
      name: string;
      current: OrderDoc;
      next: OrderDoc;
      expected: ViewChangeHint;
    }> = [
      {
        name: "membership: added node",
        current: docWith({}),
        next: docWith({ "layer:a": node() }),
        expected: { kind: "membership", key: "layer:a" },
      },
      {
        name: "membership: removed node",
        current: docWith({ "layer:a": node() }),
        next: docWith({}),
        expected: { kind: "membership", key: "layer:a" },
      },
      {
        name: "membership: tombstone toggled",
        current: docWith({ "layer:a": node({}) }),
        next: docWith({ "layer:a": node({ tombstone: true }) }),
        expected: { kind: "membership", key: "layer:a" },
      },
      {
        name: "order: parent moved",
        current: docWith({ "layer:a": node({ parent: null }) }),
        next: docWith({ "layer:a": node({ parent: "folder:overlay:x" }) }),
        expected: { kind: "order", key: "layer:a" },
      },
      {
        name: "order: rank moved",
        current: docWith({ "layer:a": node({ rank: "a0" }) }),
        next: docWith({ "layer:a": node({ rank: "a1" }) }),
        expected: { kind: "order", key: "layer:a" },
      },
      {
        name: "view: name changed without movement",
        current: docWith({
          "folder:overlay:x": node({ kind: "folder", name: "x" }),
        }),
        next: docWith({
          "folder:overlay:x": node({ kind: "folder", name: "y" }),
        }),
        expected: { kind: "view", key: "folder:overlay:x" },
      },
    ];
    for (const c of cases) {
      expect(publishedHints(c.current, c.next), c.name).toEqual([c.expected]);
    }
  });

  it("emits one sorted hint per changed key and deduplicates fields on the same key", () => {
    const current = docWith({
      "layer:a": node({ rank: "a0", name: "old" }),
      "layer:b": node({ rank: "b0" }),
    });
    const next = docWith({
      // Two fields changed on the same key: still exactly one hint, classified
      // by the first matching category (membership beats view/name).
      "layer:a": node({ rank: "a0", tombstone: true, name: "new" }),
      "layer:b": node({ rank: "b1" }),
    });
    expect(publishedHints(current, next)).toEqual([
      { kind: "membership", key: "layer:a" },
      { kind: "order", key: "layer:b" },
    ]);
  });

  it("emits sixteen per-key hints at the cap and collapses the seventeenth to one aggregate hint", () => {
    const empty = docWith({});
    expect(publishedHints(empty, manyDoc(16))).toHaveLength(16);
    expect(publishedHints(empty, manyDoc(16)).every(h => h.kind === "membership")).toBe(
      true,
    );
    expect(publishedHints(empty, manyDoc())).toEqual([{ kind: "aggregate", key: "*" }]);
  });

  it("emits no filters hint: the filter record is not an order-document key", () => {
    expect(
      publishedHints(docWithFilters({}), docWithFilters({ "layer:a": {} })),
    ).toEqual([{ kind: "view", key: "*" }]);
  });

  it("emits no per-key hints when the document is structurally unchanged", () => {
    const current = docWith({ "layer:a": node() });
    const next = docWith({ "layer:a": node() });
    expect(publishedHints(current, next)).toEqual([{ kind: "view", key: "*" }]);
  });
});

describe("runEffects repair", () => {
  it("repairs exactly once on the first failure and still publishes", () => {
    const { p, calls } = ports();
    const repair = vi.fn();
    p.repair = repair;
    p.rebuild = () => {
      calls.push("rebuild");
      throw new Error("boom");
    };
    runEffects({
      next: doc(),
      options: { persistMode: false },
      ports: p,
      resolve: () => view(),
    });
    expect(repair).toHaveBeenCalledTimes(1);
    expect(repair.mock.calls[0][0].effect).toBe("rebuild");
    expect(repair.mock.calls[0][0].view).toEqual(view());
    expect(calls.filter(c => c === "version")).toHaveLength(1);
    expect(calls.filter(c => c.startsWith("publish"))).toHaveLength(1);
  });

  it("does not retry repair and keeps the tail running when repair throws", () => {
    const { p, calls } = ports();
    const repair = vi.fn(() => {
      throw new Error("repair failed");
    });
    p.repair = repair;
    p.rebuild = () => {
      calls.push("rebuild");
      throw new Error("boom");
    };
    runEffects({
      next: doc(),
      options: { persistMode: false },
      ports: p,
      resolve: () => view(),
    });
    expect(repair).toHaveBeenCalledTimes(1);
    expect(calls.filter(c => c === "version")).toHaveLength(1);
    expect(calls.filter(c => c.startsWith("publish"))).toHaveLength(1);
  });
});

describe("runEffects repair under two failures", () => {
  it("repairs only once when two effects fail", () => {
    const { p } = ports();
    const repair = vi.fn();
    p.repair = repair;
    p.commit = () => {
      throw new Error("commit boom");
    };
    p.rebuild = () => {
      throw new Error("rebuild boom");
    };
    runEffects({
      next: doc(),
      options: { persistMode: false },
      ports: p,
      resolve: () => view(),
    });
    expect(repair).toHaveBeenCalledTimes(1);
    expect(repair.mock.calls[0][0].effect).toBe("commit");
  });
});

/** One failing rebuild, with the caller-supplied repair body, reduced to the
 *  two idempotency observables: versions allocated and publishes emitted. */
const repairRun = (repair: (p: ApplyPorts) => void) => {
  let repairCalled = false;
  const { p, calls } = ports();
  p.repair = () => {
    repairCalled = true;
    repair(p);
  };
  p.rebuild = () => {
    throw new Error("boom");
  };
  runEffects({
    next: doc(),
    options: { persistMode: false },
    ports: p,
    resolve: () => view(),
  });
  return {
    versions: calls.filter(c => c === "version").length,
    publishes: calls.filter(c => c.startsWith("publish")).length,
    repairCalled,
  };
};

describe("runEffects repair idempotency", () => {
  it("allocates no version and emits no event of its own", () => {
    const result = repairRun(() => {});
    // The repair body must actually run, else a silently ignored repair
    // would leave the same counts and pass vacuously (P3-2142-1..4).
    expect(result.repairCalled).toBe(true);
    expect(result).toEqual({ versions: 1, publishes: 1, repairCalled: true });
  });

  it("the idempotency assertion has teeth (RED control)", () => {
    // A repair that allocated a version or emitted an event would move the
    // same counts, so the assertion above is not vacuous.
    const result = repairRun(p => {
      const version = p.nextViewVersion();
      p.publish(version, []);
    });
    expect(result).toEqual({ versions: 2, publishes: 2, repairCalled: true });
  });
});
