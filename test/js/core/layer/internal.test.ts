// Unit tests for core/layer/internal — the single internal filter-runtime entry.
import { describe, expect, it, vi } from "vitest";
import * as barrel from "#core/layer/index.js";
import * as internal from "#core/layer/internal.js";

describe("core/layer/internal — the single internal filter entry", () => {
  it("exports only the internal runtime entry points", () => {
    expect(Object.keys(internal).sort()).toEqual(["bindFilterPersistence"]);
    expect(typeof internal.bindFilterPersistence).toBe("function");
  });

  it("keeps the internal store and runtime out of the public barrel", () => {
    const publicKeys = Object.keys(barrel);
    for (const name of [
      "ensureFilterStore",
      "ensureFilterRuntime",
      "filterStoreOf",
      "bindFilterPersistence",
      "createFilterStore",
      "cleanupFilterRuntime",
      "FilterStore",
    ]) {
      expect(publicKeys, `${name} must not be a public barrel export`).not.toContain(
        name,
      );
    }
  });

  it("bindFilterPersistence returns the map runtime with the adapter bound", () => {
    const map = { getContainer: () => ({ id: "internal-test-map" }), foliplus: {} };
    const adapter = { read: () => undefined, write: vi.fn() };
    const runtime = internal.bindFilterPersistence(map as never, adapter);
    expect(internal.bindFilterPersistence(map as never, adapter)).toBe(runtime);
    runtime.registerFilterHost({
      layerId: "L1",
      source: "probe",
      contractVersion: 1,
      host: {
        normalize: filter => filter,
        apply: () => {},
        invalidate: () => {},
      },
    });
    expect(
      runtime.dispatchFilter(
        {
          kind: "filter",
          id: "L1",
          source: "probe",
          value: { kind: "enum", field: "k", values: ["a"] },
        },
        () => true,
      ),
    ).toEqual({ ok: true, changed: true });
    expect(adapter.write).toHaveBeenCalledTimes(1);
  });
});
