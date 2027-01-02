import { asInvalidInput } from "#test/fixture.js";
import { afterEach, describe, expect, it } from "vitest";
import { BUTTON_CLASS, PANEL_CLASS, STATE } from "#ui/index.js";
import * as CONST from "#control/ExportControl/const.js";

// ===========================================================================
// Static exported constants (value-only tests, no mocking needed).
// ===========================================================================

describe("export canvas whitelists", () => {
  it("reach every canvas overlay that paints map content", () => {
    // `collectLayerMarkers` skips CANVAS elements (a dedicated pass owns them),
    // so a canvas in neither list vanishes from the export without any error.
    // CANVAS is walked per layer pane; LABEL_CANVAS covers the labels,
    // whose pane the manager creates with map.createPane — a sibling of the
    // layer's content panes, unreachable from the per-layer walk.
    const mapPane = document.createElement("div");
    mapPane.className = "leaflet-map-pane";
    const layerPane = document.createElement("div");
    layerPane.className = "foliplus-layer-pane";
    const vendorCanvas = document.createElement("canvas");
    vendorCanvas.className = "vendor-overlay";
    const labelPane = document.createElement("div");
    labelPane.className = "foliplus-label-pane";
    const label = document.createElement("canvas");
    label.className = "foliplus-label-canvas";
    layerPane.append(vendorCanvas);
    labelPane.append(label);
    mapPane.append(layerPane, labelPane);
    document.body.appendChild(mapPane);

    // Pane walk: any canvas a vendor layer mounts in its own pane.
    expect(Array.from(layerPane.querySelectorAll(CONST.SEL.CANVAS))).toEqual([
      vendorCanvas,
    ]);
    expect(Array.from(mapPane.querySelectorAll(CONST.SEL.LABEL_CANVAS))).toEqual([
      label,
    ]);
    mapPane.remove();
  });
});

describe("STORAGE", () => {
  it("derives key from map container id", () => {
    expect(CONST.STORAGE.KEY).toContain("foliplus_export_");
    expect(CONST.STORAGE.KEY).toContain("test");
  });
});

describe("CROP", () => {
  it("defines crop constraints", () => {
    expect(CONST.CROP.MIN_SIZE).toBe(40);
    expect(CONST.CROP.PADDING_RATIO).toBe(0.25);
    expect(CONST.CROP.CONTAINER_PADDING).toBe(200);
  });
});

describe("TIMING", () => {
  it("defines timing constants", () => {
    expect(CONST.TIMING.RESTORE_DELAY).toBeGreaterThan(0);
  });
});

describe("FORMAT", () => {
  it("has one record per exportable format", () => {
    expect(Object.keys(CONST.EXPORT_FORMAT_SPEC).sort()).toEqual([
      "geotiff",
      "jpeg",
      "png",
      "webp",
    ]);
  });

  it("maps format to mime type, extension, and pipeline flags", () => {
    expect(CONST.EXPORT_FORMAT_SPEC.png).toEqual({
      mime: "image/png",
      ext: "png",
      isLossy: false,
      geotiff: false,
    });
    expect(CONST.EXPORT_FORMAT_SPEC.jpeg).toEqual({
      mime: "image/jpeg",
      ext: "jpeg",
      isLossy: true,
      geotiff: false,
    });
    expect(CONST.EXPORT_FORMAT_SPEC.webp).toEqual({
      mime: "image/webp",
      ext: "webp",
      isLossy: true,
      geotiff: false,
    });
    expect(CONST.EXPORT_FORMAT_SPEC.geotiff).toEqual({
      mime: "image/tiff",
      ext: "tif",
      isLossy: false,
      geotiff: true,
    });
  });

  it("keeps only lossless formats free of the lossy flag", () => {
    expect(CONST.EXPORT_FORMAT_SPEC.png.isLossy).toBe(false);
    expect(CONST.EXPORT_FORMAT_SPEC.geotiff.isLossy).toBe(false);
    expect(CONST.EXPORT_FORMAT_SPEC.jpeg.isLossy).toBe(true);
    expect(CONST.EXPORT_FORMAT_SPEC.webp.isLossy).toBe(true);
  });

  it("has no DEFAULT or tif fallback key", () => {
    expect(
      Object.prototype.hasOwnProperty.call(CONST.EXPORT_FORMAT_SPEC, "DEFAULT"),
    ).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(CONST.EXPORT_FORMAT_SPEC, "tif")).toBe(
      false,
    );
  });
});

describe("resolveFormat", () => {
  it("returns the key for every known format", () => {
    for (const fmt of Object.keys(CONST.EXPORT_FORMAT_SPEC)) {
      expect(CONST.resolveFormat(fmt)).toBe(fmt);
    }
  });

  it("falls back to png for unknown or missing values", () => {
    expect(CONST.resolveFormat("tif")).toBe("png");
    expect(CONST.resolveFormat("jpeg2000")).toBe("png");
    expect(CONST.resolveFormat(undefined)).toBe("png");
    expect((CONST.resolveFormat as (raw?: unknown) => string)()).toBe("png");
  });

  it("rejects inherited property names", () => {
    expect(CONST.resolveFormat("constructor")).toBe("png");
  });
});

describe("currentFormat", () => {
  it("returns the record for CONFIG.exportFormat", () => {
    window.CONFIG = { ...window.CONFIG, exportFormat: "jpeg" };
    expect(CONST.currentFormat()).toBe(CONST.EXPORT_FORMAT_SPEC.jpeg);
  });

  it("resolves geotiff through the table, not a hardcoded branch", () => {
    window.CONFIG = { ...window.CONFIG, exportFormat: "geotiff" };
    expect(CONST.currentFormat().geotiff).toBe(true);
    expect(CONST.currentFormat().ext).toBe("tif");
  });

  it("falls back to png when CONFIG.exportFormat is absent", () => {
    const saved = window.CONFIG;
    delete (window.CONFIG as Record<string, unknown>).exportFormat;
    try {
      expect(CONST.currentFormat()).toBe(CONST.EXPORT_FORMAT_SPEC.png);
    } finally {
      window.CONFIG = saved;
    }
  });
});

describe("MIME_LOSSLESS", () => {
  it("is the png mime for intermediate snapshots", () => {
    expect(CONST.MIME_LOSSLESS).toBe(CONST.EXPORT_FORMAT_SPEC.png.mime);
    expect(CONST.MIME_LOSSLESS).toBe("image/png");
  });
});

describe("CLASSES", () => {
  it("defines CSS class constants", () => {
    expect(PANEL_CLASS.COLLAPSED).toBe("foliplus-is-collapsed");
    expect(CONST.CLASSES.LOCKED).toBe("foliplus-is-locked");
    // LOCKED is the shared state token, not a component-local spelling.
    expect(CONST.CLASSES.LOCKED).toBe(STATE.LOCKED);
    expect(CONST.CLASSES.CONFIRM).toBe("foliplus-export-confirm");
    expect(CONST.CLASSES.CANCEL).toBe("foliplus-export-cancel");
    expect(CONST.CLASSES.DRAGGING).toBe("foliplus-is-dragging");
    // Hit-testing identity stays a single token — `classList.contains` does
    // not split a multi-token lookup.
    expect(CONST.CLASSES.HANDLE).toBe("foliplus-export-handle");
    expect(CONST.CLASSES.EXPORT_CROP_CENTER).toBe("foliplus-export-center");
    // The shared dot look tokens are single-sourced in ui/className/button.ts.
    expect(BUTTON_CLASS.DOT).toBe("foliplus-dot");
    expect(BUTTON_CLASS.DOT_HOLLOW).toBe("foliplus-dot-hollow");
    expect(BUTTON_CLASS.DOT_SOLID).toBe("foliplus-dot-solid");
  });
});

describe("SVG_NS", () => {
  it("is the SVG namespace", () => {
    expect(CONST.SVG_NS).toBe("http://www.w3.org/2000/svg");
  });
});

describe("SEL", () => {
  it("defines selectors", () => {
    // Two carriers, one judgement point: the attribute for elements a
    // component can stamp any time (primary / extensible path); the class
    // only for Leaflet Path, which has a construction-time className hook
    // and no attribute hook.
    expect(CONST.SEL.SKIP_EXPORT).toBe(
      '[data-foliplus-export="exclude"], .foliplus-skip-export',
    );
    expect(CONST.SEL.LABEL).toBe("[data-foliplus-export='label']");
  });

  it("keeps CONTROL as the hide list, same as main", () => {
    // Hide is layout, not exclusion. Same two hosts as main: Leaflet control
    // container + this control's bar. Content canvases are not listed — they
    // paint via li.canvas and must stay measurable.
    expect(CONST.SEL.CONTROL).toBe(".leaflet-control-container, .foliplus-export-ctrl");
  });
});

// ===========================================================================
// Helper: stub navigator.connection for the detectConcurrency tests.
// Supports standard, moz- and webkit- prefixed APIs.
// ===========================================================================
type ConnStub = { effectiveType?: string; downlink?: number };

function stubConnection(
  kind: "standard" | "moz" | "webkit" | "none",
  stub: ConnStub = {},
) {
  for (const key of ["connection", "mozConnection", "webkitConnection"] as const) {
    try {
      Reflect.deleteProperty(navigator, key);
    } catch {
      /* not present */
    }
  }
  if (kind === "none") return;
  const target =
    kind === "moz"
      ? "mozConnection"
      : kind === "webkit"
        ? "webkitConnection"
        : "connection";
  Object.defineProperty(navigator, target, {
    configurable: true,
    get: () => ({ effectiveType: "4g", downlink: 10, ...stub }),
  });
}

describe("detectConcurrency", () => {
  afterEach(() => stubConnection("none"));

  it("falls back to 6 when no network API is available", () => {
    stubConnection("none");
    expect(CONST.detectConcurrency()).toBe(6);
  });

  it.each([
    ["offline", 0],
    ["slow-2g", 2],
    ["2g", 2],
    ["3g", 4],
    ["4g", 6],
    ["bluetooth", 6],
    ["wifi", 6],
    ["unknown-bucket", 6],
  ])("picks sane value for effectiveType=%s", (et, expected) => {
    stubConnection("standard", { effectiveType: et, downlink: 0 });
    expect(CONST.detectConcurrency()).toBe(expected);
  });

  it("works through the moz-prefixed API (Firefox)", () => {
    stubConnection("moz", { effectiveType: "3g", downlink: 0 });
    expect(CONST.detectConcurrency()).toBe(4);
  });

  it("works through the webkit-prefixed API (Safari)", () => {
    stubConnection("webkit", { effectiveType: "4g", downlink: 0 });
    expect(CONST.detectConcurrency()).toBe(6);
  });

  it("prefers downlink over effectiveType on slow links", () => {
    stubConnection("standard", { effectiveType: "4g", downlink: 0.05 });
    expect(CONST.detectConcurrency()).toBe(1);
  });

  it("scales across downlink buckets", () => {
    stubConnection("standard", { effectiveType: "4g", downlink: 0.5 });
    expect(CONST.detectConcurrency()).toBe(2);
    stubConnection("standard", { effectiveType: "4g", downlink: 2 });
    expect(CONST.detectConcurrency()).toBe(4);
    stubConnection("standard", { effectiveType: "4g", downlink: 100 });
    expect(CONST.detectConcurrency()).toBe(6);
  });

  it("ignores downlink=0 and falls back to effectiveType", () => {
    stubConnection("standard", { effectiveType: "3g", downlink: 0 });
    expect(CONST.detectConcurrency()).toBe(4);
  });

  it("ignores missing downlink property", () => {
    stubConnection("standard", { effectiveType: "2g", downlink: 0 });
    expect(CONST.detectConcurrency()).toBe(2);
  });

  it("ignores string-typed downlink", () => {
    // negative: wrong-typed connection value
    stubConnection("standard", {
      effectiveType: "4g",
      downlink: asInvalidInput<number>("10"),
    });
    expect(CONST.detectConcurrency()).toBe(6);
  });

  it("prefers downlink over effectiveType even when effectiveType is missing", () => {
    stubConnection("standard", { downlink: 2 });
    expect(CONST.detectConcurrency()).toBe(4);
  });

  it("falls back to default when effectiveType missing and downlink is 0", () => {
    stubConnection("standard", { downlink: 0 });
    expect(CONST.detectConcurrency()).toBe(6);
  });

  it("handles downlink=Infinity as fast link", () => {
    stubConnection("standard", { effectiveType: "4g", downlink: Infinity });
    expect(CONST.detectConcurrency()).toBe(6);
  });

  it("never returns a negative value across all bucket × downlink combos", () => {
    for (const et of ["offline", "slow-2g", "2g", "3g", "4g", "bogus"]) {
      for (const dl of [0, 0.1, 1, 5, 100]) {
        stubConnection("standard", { effectiveType: et, downlink: dl });
        expect(CONST.detectConcurrency()).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it("prefers standard API over moz-prefixed when both exist", () => {
    stubConnection("moz", { effectiveType: "2g", downlink: 0 });
    stubConnection("standard", { effectiveType: "4g", downlink: 0 });
    expect(CONST.detectConcurrency()).toBe(6);
  });
});

// ===========================================================================
// TILE_CONCURRENCY — evaluated once at module load.  In vitest CONFIG is {}
// so TILE_CONCURRENCY = detectConcurrency() with no network API → 6.
// ===========================================================================
describe("TILE_CONCURRENCY", () => {
  it("is a positive integer", () => {
    expect(CONST.TILE_CONCURRENCY).toBeGreaterThanOrEqual(1);
    expect(Number.isInteger(CONST.TILE_CONCURRENCY)).toBe(true);
  });

  it("stays within sane bounds", () => {
    expect(CONST.TILE_CONCURRENCY).toBeLessThanOrEqual(64);
  });

  it("defaults to 6 when no network API is present", () => {
    expect(CONST.TILE_CONCURRENCY).toBe(6);
  });

  it("is wired to detectConcurrency", () => {
    expect(CONST.detectConcurrency()).toBe(CONST.TILE_CONCURRENCY);
  });
});
