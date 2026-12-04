// test/js/core/layer/command/effect.test.ts — the ordered effect handler table.
import { describe, expect, it, vi } from "vitest";
import type { ViewChangeHint } from "#core/event/index.js";
import { runEffects } from "#core/layer/command/effect.js";
import type { ApplyPorts, LayerInfo, OrderDoc, OrderView } from "#core/layer/index.js";

const layers = [{ id: "a", role: "overlay", name: "a" }] as unknown as LayerInfo[];

const doc = (): OrderDoc =>
  ({ nodes: { "layer:a": { kind: "layer", rank: "a0" } } }) as unknown as OrderDoc;

const manyDoc = (): OrderDoc =>
  ({
    nodes: Object.fromEntries(
      Array.from({ length: 17 }, (_, i) => [
        `layer:n${i}`,
        { kind: "layer", rank: `r${i}` },
      ]),
    ),
  }) as unknown as OrderDoc;

const view = (): OrderView =>
  ({ rows: {}, z: ["z"], folderView: {} }) as unknown as OrderView;

const ports = (listeners = true) => {
  const calls: string[] = [];
  const seen: { version?: number; hints?: readonly ViewChangeHint[] } = {};
  const p: ApplyPorts = {
    current: doc(),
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

describe("runEffects", () => {
  it("allocates the version once at the resolve exit and shares it with rebuild/publish", () => {
    const { p, calls, seen } = ports();
    const resolved = view();
    const resolve = vi.fn(() => {
      calls.push("resolve");
      return resolved;
    });
    const got = runEffects({ next: doc(), opts: { persist: true }, ports: p, resolve });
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
      opts: { persist: false },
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
      opts: { persist: true },
      ports: p,
      resolve: () => view(),
    });
    expect(versionPort).toHaveBeenCalledTimes(1);
    expect(calls.filter(c => c === "version")).toHaveLength(1);
    expect(seen.version).toBe(7);
    expect(seen.hints).toEqual([]);
    expect(calls).toContain("publish:7:0");
  });

  it("coalesces more than sixteen changed keys into one aggregate hint", () => {
    const { p, seen } = ports();
    runEffects({
      next: manyDoc(),
      opts: { persist: false },
      ports: p,
      resolve: () => view(),
    });
    expect(seen.hints).toEqual([{ kind: "aggregate", key: "*" }]);
  });
});
