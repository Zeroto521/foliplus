// test/js/control/ExportControl/crop.branches.test.ts — additional crop-branch
// coverage that the main crop.test.ts does not exercise. Kept in its own file
// so it never conflicts with the #2634 rewrite of crop.test.ts.
import { makeManager } from "./fixture.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExportManager } from "#control/ExportControl/manager.js";

vi.mock("#platform/locale.js", async () => {
  const real = await vi.importActual("#platform/locale.js");
  const TABLES: Record<string, string> = {
    hint_locked: "Locked: resize with the handles",
    hint_unlocked: "Resize the crop area",
  };
  return {
    ...real,
    createScopedTranslator: (_config: { name: string }) => (key: string) =>
      TABLES[key] ?? key,
  };
});

// Hoistable mock for guardBlocked — the crop module paths that reach
// startExport go through the manager delegate, and guardBlocked sits in
// session.ts's startExport, so it must be neutralized here too.
const modeMocks = await vi.hoisted(async () => {
  const { createGuardOnlyModeMocks } =
    await import("#test/core/lifecycle/mode.fixture.js");
  return createGuardOnlyModeMocks();
});

vi.mock("#core/lifecycle/mode.js", async () => {
  const real = (await vi.importActual("#core/lifecycle/mode.js")) as Record<
    string,
    unknown
  >;
  return {
    ...real,
    guardBlocked: modeMocks.guardBlocked,
  };
});

// geotiff bundles web-worker which cannot initialize under vitest --pool=threads.
vi.mock("geotiff", () => ({
  writeArrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(0)),
}));
vi.mock("pako", async () => vi.importActual("pako"));

describe("CROP_METHODS — Enter key without a crop box", () => {
  let manager: ExportManager;

  beforeEach(() => {
    manager = makeManager();
    // No crop box: onKeyDown's locked branch reads `cropState?.isLocked`, which
    // is nullish when the box was already removed — it must be a no-op, not an
    // export. This is the second target of the `else if (cropState?.isLocked)`
    // branch in crop.ts's onKeyDown.
    manager.cropState = null;
  });

  it("Enter with no crop box does not start an export", () => {
    const startExport = vi.fn();
    manager.startExport = startExport;
    manager.onKeyDown({ key: "Enter" } as KeyboardEvent);
    expect(startExport).not.toHaveBeenCalled();
  });

  it("Escape with no crop box does not throw", () => {
    manager.onKeyDown({ key: "Escape" } as KeyboardEvent);
    // removeCropBox is stubbed by the fixture; the Escape path with a null
    // cropState just falls through to removeCropBox.
    expect(manager.removeCropBox).toHaveBeenCalledTimes(1);
  });
});
