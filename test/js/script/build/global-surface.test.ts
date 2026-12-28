// test/js/script/build/global-surface.test.ts — the flat window.foliplus surface manifest is coherent and single-sourced.
import {
  GLOBAL_SURFACE,
  PUBLIC_RUNTIME_MODULES,
  assignedFlatMembers,
  liveFlatMembers,
} from "../../../../script/build/global-surface.mjs";
import { describe, expect, it } from "vitest";

describe("global surface manifest", () => {
  it("classifies the full flat surface with a reason per entry", () => {
    // 14 flat members: 5 public + 6 runtime + 3 internal namespaces.
    expect(Object.keys(GLOBAL_SURFACE)).toHaveLength(14);
    for (const [, entry] of Object.entries(GLOBAL_SURFACE)) {
      expect(entry.why.trim().length).toBeGreaterThanOrEqual(10);
      expect(["public", "runtime", "internal"]).toContain(entry.status);
      expect(["runtime.assign", "runtime.direct", "external", "registry"]).toContain(
        entry.publisher,
      );
    }
  });

  it("keeps the live surface at the documented 14 members", () => {
    expect(liveFlatMembers).toHaveLength(14);
    expect(assignedFlatMembers).toHaveLength(4);
    expect([...assignedFlatMembers].sort()).toEqual([
      "BaseControl",
      "cacheSuggestion",
      "geocode",
      "reverseGeocode",
    ]);
  });

  it("declares platform/storage as the one public module", () => {
    expect(Object.keys(PUBLIC_RUNTIME_MODULES)).toEqual(["platform/storage"]);
    expect([...PUBLIC_RUNTIME_MODULES["platform/storage"].public].sort()).toEqual([
      "deleteRecord",
      "loadRecord",
      "saveRecord",
      "scopedStorageKey",
    ]);
    expect(PUBLIC_RUNTIME_MODULES["platform/storage"].internal).toEqual([]);
  });
});
