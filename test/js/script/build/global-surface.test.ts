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
    // 15 flat members: 5 public + 6 runtime + 3 internal namespaces + 1 removed.
    expect(Object.keys(GLOBAL_SURFACE)).toHaveLength(15);
    for (const [name, entry] of Object.entries(GLOBAL_SURFACE)) {
      expect(entry.why.trim().length).toBeGreaterThanOrEqual(10);
      expect(["public", "runtime", "internal", "removed"]).toContain(entry.status);
      expect([
        "runtime.assign",
        "runtime.direct",
        "external",
        "registry",
        "none",
      ]).toContain(entry.publisher);
      // A removed member is never live or assigned.
      if (entry.status === "removed") {
        expect(liveFlatMembers).not.toContain(name);
        expect(assignedFlatMembers).not.toContain(name);
      }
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
