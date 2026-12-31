// test/js/core/layer/model/layerDoc/intent — the intent domain codec: shared structure, filter gate, opaque dimensions.
import { describe, expect, it } from "vitest";
import { layerDocKeyOf, layerIntentDomainOf } from "#core/layer/index.js";

const newMap = () => ({ getContainer: () => ({ id: "intentdoc-probe" }) });

/** One logical writer identity: the registry caches one handle per writer. */
const WRITER: object = {};

const RANGE = { kind: "atom", field: "v", op: "between", range: [1, 2] } as const;

/** Seed the stored record before the map's first read: the kernel reads once. */
const seed = (map: ReturnType<typeof newMap>, intent: unknown): void => {
  window.localStorage.setItem(
    layerDocKeyOf(map),
    JSON.stringify({ version: 2, intent }),
  );
};

describe("layerIntentDomainOf", () => {
  it("shares one typed owner handle per writer and map", () => {
    const map = newMap();
    expect(layerIntentDomainOf(map, WRITER)).toBe(layerIntentDomainOf(map, WRITER));
    expect(layerIntentDomainOf(map, {})).not.toBe(layerIntentDomainOf(map, WRITER));
  });

  it("parses renamedNames and keeps every other layer dimension", () => {
    const map = newMap();
    seed(map, {
      renamedNames: { a: "A", b: 7 },
      layers: {
        a: {
          overrides: ["visible"],
          isVisible: false,
          label: { isShown: true },
          futureDimension: 1,
        },
      },
    });
    const doc = layerIntentDomainOf(map, WRITER).read()!;
    expect(doc.renamedNames).toEqual({ a: "A" });
    expect(doc.layers!.a).toEqual({
      overrides: ["visible"],
      isVisible: false,
      label: { isShown: true },
      futureDimension: 1,
    });
  });

  it("gates filter slots and drops an unreadable one alone", () => {
    const map = newMap();
    seed(map, {
      layers: {
        a: {
          filter: {
            generic: { value: RANGE, owned: true },
            unowned: { value: RANGE },
            bad: { value: { nope: true }, owned: true },
          },
        },
      },
    });
    expect(layerIntentDomainOf(map, WRITER).read()!.layers!.a.filter).toEqual({
      generic: { value: RANGE, owned: true },
    });
  });

  it("reads a non-object root as a missing domain", () => {
    const map = newMap();
    seed(map, [1, 2]);
    expect(layerIntentDomainOf(map, WRITER).read()).toBeUndefined();
  });

  it("keeps the filter slice when another dimension owner writes", () => {
    const map = newMap();
    const domain = layerIntentDomainOf(map, WRITER);
    domain.submitSync(() => ({
      layers: { a: { filter: { generic: { value: RANGE, owned: true } } } },
    }));
    domain.submitSync(doc => ({
      ...doc,
      renamedNames: { a: "A" },
      layers: { ...doc?.layers, a: { ...doc?.layers?.a, label: { isShown: true } } },
    }));
    expect(domain.read()).toEqual({
      renamedNames: { a: "A" },
      layers: {
        a: {
          filter: { generic: { value: RANGE, owned: true } },
          label: { isShown: true },
        },
      },
    });
  });
});
