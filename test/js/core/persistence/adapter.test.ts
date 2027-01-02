// test/js/core/persistence/adapter — the domain-agnostic adapter lifecycle: one writer tag per adapter, a projected load, a planned path patch and the writer's handle disposal.
import { describe, expect, it, vi } from "vitest";
import { type DomainHandle, createDomainAdapter } from "#core/persistence/index.js";

type Doc = { a?: string; b?: string };

/** A fake domain handle: reads/writes an in-memory value and records patches. */
const makeHandle = (initial: Doc | undefined) => {
  let value = initial;
  const patches: Array<{
    paths: readonly (readonly string[])[];
    reducer: (doc: Doc | undefined) => Doc | undefined;
  }> = [];
  const handle: DomainHandle<Doc> = {
    name: "doc",
    read: () => value,
    submit: reducer => {
      value = reducer(value);
    },
    submitReplace: reducer => {
      value = reducer(value);
    },
    submitSync: reducer => {
      value = reducer(value);
      return true;
    },
    patch: (paths, reducer) => {
      patches.push({ paths, reducer });
      value = reducer(value);
    },
    patchSync: (paths, reducer) => {
      patches.push({ paths, reducer });
      value = reducer(value);
      return true;
    },
    dispose: vi.fn(),
  };
  return { handle, patches, read: () => value };
};

describe("createDomainAdapter", () => {
  it("creates one writer tag per adapter and reuses it on every call", () => {
    const { handle } = makeHandle({ a: "stored" });
    const tags: object[] = [];
    const domainOf = vi.fn((tag: object) => {
      tags.push(tag);
      return handle;
    });
    const adapter = createDomainAdapter<Doc, { seen: string }, { set?: string }>({
      domainOf,
      dispose: vi.fn(),
      read: doc => ({ seen: doc?.a ?? "absent" }),
      plan: input =>
        input.set === undefined
          ? null
          : { paths: [["a"]], reduce: record => ({ ...record, a: input.set }) },
    });
    expect(domainOf).not.toHaveBeenCalled();

    expect(adapter.load()).toEqual({ seen: "stored" });
    for (let i = 0; i < 50; i += 1) adapter.schedule({ set: `live-${i}` });

    expect(tags).toHaveLength(51);
    expect(new Set(tags).size).toBe(1);
    expect(domainOf).toHaveBeenCalledTimes(51);
  });

  it("binds the handle at creation only when bindOnCreate is set", () => {
    const { handle } = makeHandle(undefined);
    const lazyTags: object[] = [];
    const lazyOf = vi.fn((tag: object) => {
      lazyTags.push(tag);
      return handle;
    });
    const lazy = createDomainAdapter<Doc, Doc | undefined, { set?: string }>({
      domainOf: lazyOf,
      dispose: vi.fn(),
      read: doc => doc,
      plan: () => null,
    });
    expect(lazyOf).not.toHaveBeenCalled();
    lazy.load();
    expect(lazyTags).toHaveLength(1);

    const eagerTags: object[] = [];
    const eagerOf = vi.fn((tag: object) => {
      eagerTags.push(tag);
      return handle;
    });
    const eager = createDomainAdapter<Doc, Doc | undefined, { set?: string }>({
      domainOf: eagerOf,
      dispose: vi.fn(),
      read: doc => doc,
      plan: () => null,
      bindOnCreate: true,
    });
    expect(eagerOf).toHaveBeenCalledTimes(1);
    eager.load();
    expect(eagerTags).toHaveLength(2);
    expect(eagerTags[0]).toBe(eagerTags[1]);
  });

  it("plans from the current slice, schedules only the declared paths and applies the reducer to the authority", () => {
    const { handle, patches, read } = makeHandle({ a: "stored", b: "kept" });
    const plannedFrom: Array<string | undefined> = [];
    const adapter = createDomainAdapter<Doc, Doc | undefined, { set?: string }>({
      domainOf: () => handle,
      dispose: vi.fn(),
      read: doc => doc,
      plan: (input, doc) => {
        plannedFrom.push(doc?.a);
        return input.set === undefined
          ? null
          : {
              paths: [["a"]],
              reduce: record => ({ ...record, a: input.set }),
            };
      },
    });

    adapter.schedule({ set: "live" });

    expect(plannedFrom).toEqual(["stored"]);
    expect(patches).toHaveLength(1);
    expect(patches[0]!.paths).toEqual([["a"]]);
    expect(read()).toEqual({ a: "live", b: "kept" });
  });

  it("does nothing when the plan is null or declares no paths", () => {
    const { handle, patches } = makeHandle({ a: "stored" });
    const adapter = createDomainAdapter<Doc, Doc | undefined, { set?: string }>({
      domainOf: () => handle,
      dispose: vi.fn(),
      read: doc => doc,
      plan: input =>
        input.set === undefined ? null : { paths: [], reduce: record => record },
    });

    adapter.schedule({});
    adapter.schedule({ set: "live" });

    expect(patches).toHaveLength(0);
  });

  it("disposes the writer's handle with the same tag and never patches on dispose", () => {
    const { handle, patches } = makeHandle(undefined);
    const tags: object[] = [];
    const domainOf = vi.fn((tag: object) => {
      tags.push(tag);
      return handle;
    });
    const dispose = vi.fn((tag: object) => void tag);
    const adapter = createDomainAdapter<Doc, Doc | undefined, { set?: string }>({
      domainOf,
      dispose,
      read: doc => doc,
      plan: () => null,
    });

    adapter.load();
    adapter.dispose();
    adapter.dispose();

    expect(dispose).toHaveBeenCalledTimes(2);
    expect(dispose.mock.calls[0]![0]).toBe(tags[0]);
    expect(dispose.mock.calls[1]![0]).toBe(tags[0]);
    expect(patches).toHaveLength(0);
  });
});
