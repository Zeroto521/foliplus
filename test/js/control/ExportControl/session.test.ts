import { flushMacrotask } from "#test/helper/flush.js";
import { makeManager } from "./fixture.js";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { EVENTS, ensureEvents } from "#core/event/index.js";
import { HINT_DURATION } from "#core/overlay/index.js";
import * as downloadMod from "#platform/download.js";
import { canvasToBlob } from "#control/ExportControl/manager.js";
import { ExportRenderer } from "#control/ExportControl/renderer/index.js";

// Drive the production native binding instead of importing the private announcer.
const announceFullscreenSurface = (): void => {
  document.dispatchEvent(new Event("fullscreenchange"));
};

const modeMocks = await vi.hoisted(async () => {
  const { createGuardOnlyModeMocks } =
    await import("#test/core/lifecycle/mode.fixture.js");
  return createGuardOnlyModeMocks();
});

vi.mock("#platform/locale.js", async () => {
  const real = await vi.importActual("#platform/locale.js");
  const TABLES: Record<string, string> = {
    status_exporting: "Exporting map...",
    status_progress: "Exporting map... ({pct}%)",
    status_success: "Export successful",
  };
  return {
    ...real,
    createScopedTranslator: (_config: { name: string }) => (key: string) =>
      TABLES[key] ?? key,
  };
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

vi.mock("geotiff", () => ({
  writeArrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(0)),
}));
vi.mock("pako", async () => vi.importActual("pako"));

function setCropState(
  manager: any,
  rect = { left: 10, top: 10, width: 100, height: 100 },
) {
  const box = document.createElement("div");
  manager.cropState = { rect, isLocked: false, box, geoBounds: null };
}

describe("SESSION_METHODS — export events", () => {
  let manager: any;

  beforeEach(() => {
    manager = makeManager();
    setCropState(manager);
    manager.isPixelOverLimit = false;
  });

  it("startExport emits before:export event", () => {
    const events = ensureEvents(manager.map);
    vi.spyOn(events, "publish");
    manager.startExport();
    expect(events.publish).toHaveBeenCalledWith(
      "foliplus:export:started",
      {
        component: "ExportControl",
      },
      { kind: "programmatic", via: "self" },
    );
  });

  it("ignores progress reported by a retired render", () => {
    // abortExport() bumps the render generation, so the progress closure startExport
    // handed to the renderer is stale and must not keep repainting the hint.
    manager.renderExport = vi.fn();
    manager.startExport();

    const onProgress = vi.mocked(manager.renderExport).mock.calls[0][4]!;
    manager.abortExport();
    onProgress(42);

    expect(manager.showGlobalHint).not.toHaveBeenCalledWith(
      expect.stringContaining("42%"),
      0,
      true,
    );
  });

  it("records a EXPORT_STARTED consumer failure and the export start continues", () => {
    const events = ensureEvents(manager.map);
    const seen: string[] = [];
    events.on(EVENTS.EXPORT_STARTED, () => {
      throw new Error("before boom");
    });
    events.on(EVENTS.EXPORT_STARTED, () => seen.push("later"));

    expect(() => manager.startExport()).not.toThrow();

    // Every consumer saw the signal; EXPORT_STARTED is a notification, so the
    // start stays committed — an observer cannot derail the export.
    expect(seen).toEqual(["later"]);
    expect(manager.isExporting).toBe(true);
    expect(manager.modes.getMode("ExportControl")).toBe("exporting");
  });

  it("a MODE_CHANGED consumer throwing during start is recorded, not fatal", () => {
    const events = ensureEvents(manager.map);
    events.on(EVENTS.MODE_CHANGED, payload => {
      if (payload.mode === "exporting") throw new Error("mode boom");
    });

    expect(() => manager.startExport()).not.toThrow();

    // MODE_CHANGED is a notification: the mode stays committed and the export
    // continues past the start.
    expect(manager.isExporting).toBe(true);
    expect(manager.modes.getMode("ExportControl")).toBe("exporting");
  });

  it("EXPORT_FINISHED failure still clears the blocker and export state", () => {
    const events = ensureEvents(manager.map);
    manager.setExportPhase("exporting");
    manager.exportOverlay = document.createElement("div");
    document.body.appendChild(manager.exportOverlay);
    const seen: string[] = [];
    events.on(EVENTS.EXPORT_FINISHED, () => {
      throw new Error("after boom");
    });
    events.on(EVENTS.EXPORT_FINISHED, () => seen.push("later"));

    expect(() => manager.endExport()).toThrow("after boom");

    expect(seen).toEqual(["later"]);
    expect(manager.isExporting).toBe(false);
    expect(manager.modes.getMode("ExportControl")).toBeNull();
    expect(manager.exportOverlay).toBeNull();
  });

  it("onRenderError still unlocks and removes the blocker when EXPORT_FINISHED throws", () => {
    const events = ensureEvents(manager.map);
    manager.setExportPhase("exporting");
    manager.exportOverlay = document.createElement("div");
    document.body.appendChild(manager.exportOverlay);
    const unlock = vi.spyOn(manager, "unlockMap");
    events.on(EVENTS.EXPORT_FINISHED, () => {
      throw new Error("after boom");
    });

    expect(() =>
      manager.onRenderError(new Error("render fail"), document.querySelectorAll("div")),
    ).not.toThrow();

    expect(unlock).toHaveBeenCalled();
    expect(manager.exportOverlay).toBeNull();
    expect(manager.isExporting).toBe(false);
    expect(manager.modes.getMode("ExportControl")).toBeNull();
  });

  it("startExport returns early when another component holds the map (blocked)", () => {
    modeMocks.guardBlocked.mockReturnValue(true);

    manager.startExport();

    expect(modeMocks.guardBlocked).toHaveBeenCalledWith(
      manager.map,
      "ExportControl",
      expect.any(String),
      expect.arrayContaining([
        expect.objectContaining({ blockedBy: "MeasureControl" }),
      ]),
    );
    expect(manager.isExporting).toBe(false);
    modeMocks.guardBlocked.mockReturnValue(false);
  });

  it("drops a render failure that lands after abortExport", async () => {
    // The failure half of the render generation: a rejection delivered after
    // teardown must not reach onRenderError (which shows a fail hint and
    // publishes EXPORT_FINISHED on a control that is going away).
    const renderSpy = vi
      .spyOn(ExportRenderer.prototype, "render")
      .mockRejectedValue(new Error("tile boom"));
    manager.onRenderError = vi.fn();
    const hidden = document.createElement("div");
    hidden.className = "leaflet-control-container";
    manager.mapContainer.appendChild(hidden);

    try {
      const pending = manager.renderExport(
        { left: 0, top: 0, width: 10, height: 10 },
        1,
        undefined,
        undefined,
      );
      manager.abortExport();
      await pending;

      expect(manager.onRenderError).not.toHaveBeenCalled();
      expect(hidden.classList.contains("foliplus-hidden")).toBe(false);
    } finally {
      renderSpy.mockRestore();
    }
  });

  it("routes a live render failure to onRenderError", async () => {
    // The other side of the generation guard: a failure with no teardown in
    // between must still reach onRenderError (fail hint + EXPORT_FINISHED).
    const renderSpy = vi
      .spyOn(ExportRenderer.prototype, "render")
      .mockRejectedValue(new Error("tile boom"));
    manager.onRenderError = vi.fn();

    try {
      await manager.renderExport(
        { left: 0, top: 0, width: 10, height: 10 },
        1,
        undefined,
        undefined,
      );
      expect(manager.onRenderError).toHaveBeenCalledWith(
        expect.any(Error),
        expect.anything(),
      );
    } finally {
      renderSpy.mockRestore();
    }
  });

  it("onRenderSuccess emits after:export event", async () => {
    const events = ensureEvents(manager.map);
    vi.spyOn(events, "publish");
    const origToBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (cb: (b: Blob | null) => void) {
      cb(new Blob(["fake"]));
    };
    const hideEls = document.querySelectorAll("div");
    manager.onRenderSuccess(document.createElement("canvas"), hideEls);
    await flushMacrotask();
    HTMLCanvasElement.prototype.toBlob = origToBlob;
    expect(events.publish).toHaveBeenCalledWith(
      "foliplus:export:finished",
      {
        component: "ExportControl",
      },
      { kind: "programmatic", via: "self" },
    );
  });

  it("onRenderSuccess surfaces a download throw as the fail hint", async () => {
    // The encode half (toBlob) succeeds; the download half throws. The
    // finishExport catch must surface the generic failure hint instead of
    // leaking the rejection (the finally always runs endExport, so the map is
    // never left locked).
    const origToBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (cb) {
      cb(new Blob(["fake"]));
    };
    const claim = vi.spyOn(manager, "claimDownload").mockImplementation(() => {
      throw new Error("download boom");
    });

    try {
      manager.onRenderSuccess(document.createElement("canvas"), []);
      await flushMacrotask();

      expect(manager.showGlobalHint).toHaveBeenCalledWith(
        expect.stringContaining("err_export_failed"),
        expect.any(Number),
      );
      expect(manager.isExporting).toBe(false);
    } finally {
      HTMLCanvasElement.prototype.toBlob = origToBlob;
      claim.mockRestore();
    }
  });

  it("onRenderError emits after:export event", () => {
    const events = ensureEvents(manager.map);
    vi.spyOn(events, "publish");
    const hideEls = document.querySelectorAll("div");
    manager.onRenderError(new Error("render fail"), hideEls);
    expect(events.publish).toHaveBeenCalledWith(
      "foliplus:export:finished",
      {
        component: "ExportControl",
      },
      { kind: "programmatic", via: "self" },
    );
  });

  it("onRenderError tolerates an error with no message", () => {
    // `err.message || ""` keeps the fail hint from reading "undefined" when a
    // render failure carries no message. The targeted regression is a bare
    // throw / an Error whose `message` is `undefined` (not an empty string):
    // an empty `message` would never render "undefined", so it cannot pin the
    // `|| ""` fallback. The hint is still the failure text, just without a tail.
    const hideEls = document.querySelectorAll("div");
    const bareMessage = Object.assign(new Error("render fail"), {
      message: undefined,
    });
    manager.onRenderError(bareMessage, hideEls);
    expect(manager.showGlobalHint).toHaveBeenCalledWith(
      expect.stringContaining("err_export_failed"),
      expect.any(Number),
    );
    expect(manager.showGlobalHint).not.toHaveBeenCalledWith(
      expect.stringContaining("undefined"),
      expect.any(Number),
    );
  });
});

describe("SESSION_METHODS — download paths", () => {
  let manager: any;

  beforeAll(async () => {
    const geotiff = await import("geotiff");
    const pako = await import("pako");
    Object.assign(globalThis, { GeoTIFF: geotiff });
    Object.assign(globalThis, { pako });
  });

  beforeEach(() => {
    manager = makeManager();
    setCropState(manager);
    window.CONFIG = {
      ...window.CONFIG,
      name: "ExportControl",
      filename: "test-map",
      exportFormat: "png",
      timeout: 7500,
    };
  });

  it("onRenderSuccess with toBlob returning null shows fail hint", async () => {
    const origToBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (cb) {
      cb(null);
    };
    try {
      manager.onRenderSuccess(document.createElement("canvas"), []);
      await flushMacrotask();
      expect(manager.showGlobalHint).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(Number),
      );
      expect(manager.showGlobalHint).not.toHaveBeenCalledWith(
        expect.stringContaining("status_success"),
        expect.any(Number),
      );
      expect(manager.isExporting).toBe(false);
    } finally {
      HTMLCanvasElement.prototype.toBlob = origToBlob;
    }
  });

  it("onRenderSuccess with exportFormat=geotiff calls downloadGeoTiff", async () => {
    window.CONFIG = { ...window.CONFIG, exportFormat: "geotiff" };
    manager.cropState!.geoBounds = {
      nw: { lat: 41.0, lng: -75.0 },
      se: { lat: 40.0, lng: -74.0 },
    };
    const origToBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (cb) {
      cb(new Blob(["fake"], { type: "image/tiff" }));
    };
    const spy = vi.spyOn(manager, "downloadGeoTiff");
    try {
      manager.onRenderSuccess(document.createElement("canvas"), []);
      await flushMacrotask();
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith(
        expect.any(HTMLCanvasElement),
        expect.any(String),
      );
    } finally {
      HTMLCanvasElement.prototype.toBlob = origToBlob;
      spy.mockRestore();
    }
  });

  it.each([
    ["png", "image/png", "test-map.png"],
    ["jpeg", "image/jpeg", "test-map.jpeg"],
    ["webp", "image/webp", "test-map.webp"],
  ])(
    "onRenderSuccess with exportFormat=%s encodes and names the file from the FORMAT table",
    async (exportFormat, mime, filename) => {
      window.CONFIG = { ...window.CONFIG, exportFormat };
      const toBlobCalls: unknown[][] = [];
      const origToBlob = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (
        cb: (b: Blob | null) => void,
        ...rest: unknown[]
      ) {
        toBlobCalls.push([this, ...rest]);
        cb(new Blob(["fake"], { type: mime }));
      };
      const geoSpy = vi.spyOn(manager, "downloadGeoTiff");
      const downloadSpy = vi.spyOn(downloadMod, "download");

      try {
        manager.onRenderSuccess(document.createElement("canvas"), []);
        await flushMacrotask();
        expect(toBlobCalls.length).toBe(1);
        expect(toBlobCalls[0][1]).toBe(mime);
        expect(downloadSpy).toHaveBeenCalledTimes(1);
        expect(downloadSpy.mock.calls[0][1]).toBe(filename);
        expect(geoSpy).not.toHaveBeenCalled();
      } finally {
        HTMLCanvasElement.prototype.toBlob = origToBlob;
        vi.restoreAllMocks();
      }
    },
  );

  it("downloadGeoTiff produces .tif download with valid geo bounds", async () => {
    manager.cropState!.geoBounds = {
      nw: { lat: 41.0, lng: -75.0 },
      se: { lat: 40.0, lng: -74.0 },
    };
    const canvas = document.createElement("canvas") as HTMLCanvasElement;
    Object.defineProperty(canvas, "width", { value: 100 });
    Object.defineProperty(canvas, "height", { value: 50 });
    const ctx = {
      getImageData: vi.fn().mockReturnValue({
        data: new Uint8ClampedArray(100 * 50 * 4).fill(0),
      }),
    };
    canvas.getContext = vi.fn().mockReturnValue(ctx);

    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL: vi.fn(() => "blob:"),
      revokeObjectURL: vi.fn(),
    });

    const links: HTMLAnchorElement[] = [];
    const origCreate = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(tag => {
      if (tag.toLowerCase() === "a") {
        const a = origCreate("a");
        links.push(a);
        a.click = vi.fn();
        return a;
      }
      return origCreate(tag);
    });

    try {
      await manager.downloadGeoTiff(canvas, "test-map");
      expect(links.length).toBe(1);
      expect(links[0].download).toBe("test-map.tif");
      expect(links[0].href).toBe("blob:");
      expect(links[0].click).toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });

  it("downloadGeoTiff hands writeArrayBuffer a zlib strip and explicit band tags", async () => {
    manager.cropState!.geoBounds = {
      nw: { lat: 41.0, lng: -75.0 },
      se: { lat: 40.0, lng: -74.0 },
    };
    const width = 8;
    const height = 4;
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        rgba[i] = x * 3 + y * 10;
        rgba[i + 1] = x * 5 + y * 20;
        rgba[i + 2] = x * 7 + y * 30;
        rgba[i + 3] = 255;
      }
    }
    const canvas = document.createElement("canvas") as HTMLCanvasElement;
    Object.defineProperty(canvas, "width", { value: width });
    Object.defineProperty(canvas, "height", { value: height });
    canvas.getContext = vi
      .fn()
      .mockReturnValue({ getImageData: vi.fn().mockReturnValue({ data: rgba }) });
    const claim = vi.spyOn(manager, "claimDownload").mockImplementation(() => {});

    const geotiff = await import("geotiff");
    const writeArrayBuffer = vi.mocked(geotiff.writeArrayBuffer);
    writeArrayBuffer.mockClear();

    await manager.downloadGeoTiff(canvas, "test-map");

    const [payload, metadata] = writeArrayBuffer.mock.calls[0] as [
      Uint8Array,
      Record<string, unknown>,
    ];
    // Compression=8 is Adobe Deflate: zlib-wrapped DEFLATE, so a raw stream
    // must not inflate here.
    const { inflate } = await import("pako");
    const rgb = inflate(payload) as Uint8Array;
    expect(Array.from(rgb.slice(0, 3))).toEqual([0, 0, 0]);
    expect(Array.from(rgb.slice(width * 3, width * 3 + 3))).toEqual([10, 20, 30]);
    expect(metadata).toMatchObject({
      Compression: 8,
      SamplesPerPixel: [3],
      BitsPerSample: [8, 8, 8],
      SampleFormat: [1, 1, 1],
      StripByteCounts: [payload.length],
    });
    expect(manager.claimDownload).toHaveBeenCalledWith(
      expect.any(Blob),
      "test-map.tif",
    );
    claim.mockRestore();
  });

  it("downloadGeoTiff uses savedBounds when cropState has been cleared", async () => {
    manager.cropState = null;
    manager.savedBounds = {
      nw: { lat: 31.0, lng: 121.0 },
      se: { lat: 30.0, lng: 122.0 },
    };
    const canvas = document.createElement("canvas") as HTMLCanvasElement;
    Object.defineProperty(canvas, "width", { value: 100 });
    Object.defineProperty(canvas, "height", { value: 50 });
    const ctx = {
      getImageData: vi.fn().mockReturnValue({
        data: new Uint8ClampedArray(100 * 50 * 4).fill(0),
      }),
    };
    canvas.getContext = vi.fn().mockReturnValue(ctx);

    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL: vi.fn(() => "blob:geo"),
      revokeObjectURL: vi.fn(),
    });

    const links: HTMLAnchorElement[] = [];
    const origCreate = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(tag => {
      if (tag.toLowerCase() === "a") {
        const a = origCreate("a");
        links.push(a);
        a.click = vi.fn();
        return a;
      }
      return origCreate(tag);
    });

    try {
      await manager.downloadGeoTiff(canvas, "test-map");
      expect(links.length).toBe(1);
      expect(links[0].download).toBe("test-map.tif");
      expect(links[0].href).toBe("blob:geo");
      expect(links[0].click).toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });

  it("downloadGeoTiff shows hint when no geo bounds", async () => {
    manager.cropState!.geoBounds = null;
    manager.savedBounds = null;
    const canvas = document.createElement("canvas") as HTMLCanvasElement;
    Object.defineProperty(canvas, "width", { value: 100 });
    Object.defineProperty(canvas, "height", { value: 50 });

    try {
      await manager.downloadGeoTiff(canvas, "test-map");
      expect(manager.showGlobalHint).toHaveBeenCalledWith(
        expect.stringContaining("err_geotiff_geo"),
        expect.any(Number),
      );
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("downloadGeoTiff returns early on zero-size canvas", async () => {
    manager.cropState!.geoBounds = {
      nw: { lat: 41.0, lng: -75.0 },
      se: { lat: 40.0, lng: -74.0 },
    };
    const canvas = document.createElement("canvas") as HTMLCanvasElement;
    Object.defineProperty(canvas, "width", { value: 0 });
    Object.defineProperty(canvas, "height", { value: 50 });

    const links: HTMLAnchorElement[] = [];
    const origCreate = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(tag => {
      if (tag.toLowerCase() === "a") {
        const a = origCreate("a");
        links.push(a);
        a.click = vi.fn();
        return a;
      }
      return origCreate(tag);
    });

    try {
      await manager.downloadGeoTiff(canvas, "test-map");
      expect(links.length).toBe(0);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("downloadGeoTiff returns early when getContext returns null", async () => {
    manager.cropState!.geoBounds = {
      nw: { lat: 41.0, lng: -75.0 },
      se: { lat: 40.0, lng: -74.0 },
    };
    const canvas = document.createElement("canvas") as HTMLCanvasElement;
    Object.defineProperty(canvas, "width", { value: 100 });
    Object.defineProperty(canvas, "height", { value: 50 });
    canvas.getContext = vi.fn().mockReturnValue(null);

    const links: HTMLAnchorElement[] = [];
    const origCreate = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(tag => {
      if (tag.toLowerCase() === "a") {
        const a = origCreate("a");
        links.push(a);
        a.click = vi.fn();
        return a;
      }
      return origCreate(tag);
    });

    try {
      await manager.downloadGeoTiff(canvas, "test-map");
      expect(links.length).toBe(0);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("downloadGeoTiff returns early when getImageData throws", async () => {
    manager.cropState!.geoBounds = {
      nw: { lat: 41.0, lng: -75.0 },
      se: { lat: 40.0, lng: -74.0 },
    };
    const canvas = document.createElement("canvas") as HTMLCanvasElement;
    Object.defineProperty(canvas, "width", { value: 100 });
    Object.defineProperty(canvas, "height", { value: 50 });
    const ctx = {
      getImageData: vi.fn().mockImplementation(() => {
        throw new Error("tainted canvas");
      }),
    };
    canvas.getContext = vi.fn().mockReturnValue(ctx);

    const links: HTMLAnchorElement[] = [];
    const origCreate = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(tag => {
      if (tag.toLowerCase() === "a") {
        const a = origCreate("a");
        links.push(a);
        a.click = vi.fn();
        return a;
      }
      return origCreate(tag);
    });

    try {
      await manager.downloadGeoTiff(canvas, "test-map");
      expect(links.length).toBe(0);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("onRenderSuccess auto-dismisses preview after SHORT duration", async () => {
    vi.useFakeTimers();
    try {
      const origToBlob = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (cb) {
        cb(new Blob(["fake"]));
      };

      const img = document.createElement("img") as HTMLImageElement & {
        _removeCalled: boolean;
      };
      img._removeCalled = false;
      const origRemove = img.remove.bind(img);
      img.remove = vi.fn(() => {
        img._removeCalled = true;
        origRemove();
      });
      const origCreate = document.createElement.bind(document);
      vi.spyOn(document, "createElement").mockImplementation(tag => {
        if (tag.toLowerCase() === "img") return img;
        if (tag.toLowerCase() === "a") {
          const a = origCreate("a");
          a.click = vi.fn();
          return a;
        }
        return origCreate(tag);
      });

      manager.onRenderSuccess(document.createElement("canvas"), []);
      await vi.advanceTimersByTimeAsync(0);
      expect(img._removeCalled).toBe(false);

      vi.advanceTimersByTime(1200);
      vi.runOnlyPendingTimers();
      await vi.advanceTimersByTimeAsync(0);
      expect(img._removeCalled).toBe(true);

      HTMLCanvasElement.prototype.toBlob = origToBlob;
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it("onRenderSuccess does not base64-encode the canvas for the preview", async () => {
    const origToBlob = HTMLCanvasElement.prototype.toBlob;
    const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
    HTMLCanvasElement.prototype.toBlob = function (cb) {
      cb(new Blob(["fake"]));
    };
    const toDataURL = vi.fn();
    HTMLCanvasElement.prototype.toDataURL = toDataURL;
    vi.stubGlobal("createImageBitmap", undefined);

    const img = document.createElement("img") as HTMLImageElement;
    const origCreate = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(tag => {
      if (tag.toLowerCase() === "img") return img;
      return origCreate(tag);
    });

    try {
      manager.onRenderSuccess(document.createElement("canvas"), []);
      await flushMacrotask();

      expect(toDataURL).not.toHaveBeenCalled();
      expect(img.src).not.toBe("");
      expect(img.src.startsWith("blob:")).toBe(true);
    } finally {
      HTMLCanvasElement.prototype.toBlob = origToBlob;
      HTMLCanvasElement.prototype.toDataURL = origToDataURL;
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });

  it("canvasToBlob passes the format through to toBlob and surfaces null", async () => {
    const canvas = document.createElement("canvas");
    const toBlob = vi.fn(cb => cb(new Blob(["png"])));
    canvas.toBlob = toBlob;

    expect(await canvasToBlob(canvas, "image/jpeg", 0.8)).toBeInstanceOf(Blob);
    expect(toBlob).toHaveBeenCalledWith(expect.any(Function), "image/jpeg", 0.8);

    canvas.toBlob = vi.fn(cb => cb(null));
    expect(await canvasToBlob(canvas, "image/png")).toBeNull();
  });
});

// The preview outlives the export that produced it, so its auto-dismiss is the
// one timer the manager schedules long after the pipeline has ended. Owning it
// on the manager (rather than a bare setTimeout) is what lets a destroyed
// control release it instead of letting it fire into a dead instance.
describe("SESSION_METHODS — preview auto-dismiss timer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    document.body
      .querySelectorAll("img.foliplus-export-preview")
      .forEach(el => el.remove());
    vi.useRealTimers();
  });

  it("registers the dismissal as one named timer", () => {
    const manager = makeManager();
    const before = document.body.querySelectorAll("img.foliplus-export-preview").length;

    manager.showPreview(new Blob(["png"], { type: "image/png" }));

    expect(document.body.querySelectorAll("img.foliplus-export-preview").length).toBe(
      before + 1,
    );
    expect(manager.timers.names()).toEqual(["preview"]);
  });

  it("dismisses the preview after the short hint duration", () => {
    const manager = makeManager();
    manager.showPreview(new Blob(["png"], { type: "image/png" }));
    const before = document.body.querySelectorAll("img.foliplus-export-preview").length;

    vi.advanceTimersByTime(HINT_DURATION.SHORT);

    expect(document.body.querySelectorAll("img.foliplus-export-preview").length).toBe(
      before - 1,
    );
    expect(manager.timers.names()).toEqual([]);
  });

  it("does not fire once the manager released its timers", () => {
    const manager = makeManager();
    manager.showPreview(new Blob(["png"], { type: "image/png" }));
    const before = document.body.querySelectorAll("img.foliplus-export-preview").length;

    // What destroy() does: the control is gone, so its pending effects are too.
    manager.timers.dispose();
    vi.advanceTimersByTime(HINT_DURATION.SHORT * 2);

    expect(document.body.querySelectorAll("img.foliplus-export-preview").length).toBe(
      before,
    );
    expect(manager.timers.names()).toEqual([]);
  });

  // The preview's object URL and <img> are owned resources, not just a
  // timer: releasing the timers alone (what destroy used to do) strands
  // both. Spy on the real URL APIs so the production calls are observed.
  it("revokes the preview URL and removes the <img> when the control is destroyed", () => {
    const created: string[] = [];
    const revoked: string[] = [];
    let seq = 0;
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
      const url = `blob:preview-${seq++}`;
      created.push(url);
      return url;
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation((url: string) => {
      revoked.push(url);
    });
    const manager = makeManager();
    manager.showPreview(new Blob(["png"], { type: "image/png" }));

    // The real destroy entry: dismiss the preview, then dispose its timers.
    manager.dismissPreview();
    manager.timers.dispose();

    expect(created).toEqual(["blob:preview-0"]);
    expect(revoked).toEqual(["blob:preview-0"]);
    expect(document.body.querySelectorAll("img.foliplus-export-preview")).toHaveLength(
      0,
    );
  });

  it("revokes the previous preview URL when a second export replaces it", () => {
    const revoked: string[] = [];
    let seq = 0;
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:preview-${seq++}`);
    vi.spyOn(URL, "revokeObjectURL").mockImplementation((url: string) => {
      revoked.push(url);
    });
    const manager = makeManager();
    manager.showPreview(new Blob(["one"], { type: "image/png" }));
    // Second export lands while the first preview (and its named timer,
    // which gets rescheduled in place) is still on screen.
    manager.showPreview(new Blob(["two"], { type: "image/png" }));

    expect(revoked).toEqual(["blob:preview-0"]);
    expect(document.body.querySelectorAll("img.foliplus-export-preview")).toHaveLength(
      1,
    );

    // The surviving preview still dismisses normally, exactly once.
    vi.advanceTimersByTime(HINT_DURATION.SHORT);
    expect(revoked).toEqual(["blob:preview-0", "blob:preview-1"]);
    expect(document.body.querySelectorAll("img.foliplus-export-preview")).toHaveLength(
      0,
    );
  });

  it("revokes on click dismiss exactly once and stays idempotent", () => {
    const revoked: string[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => "blob:preview-0");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation((url: string) => {
      revoked.push(url);
    });
    const manager = makeManager();
    manager.showPreview(new Blob(["png"], { type: "image/png" }));
    const img = document.querySelector<HTMLImageElement>("img.foliplus-export-preview");
    img!.click();
    // The auto-dismiss timer still fires later; releasing again is a no-op.
    vi.advanceTimersByTime(HINT_DURATION.SHORT * 2);
    expect(revoked).toEqual(["blob:preview-0"]);
  });
});

// The preview is a body-level overlay. In either fullscreen mode only the
// covering surface's subtree is rendered: native fullscreen renders only the
// fullscreen element, and foliplus's pseudo-fullscreen covers the viewport
// with the opaque map. showPreview mounts on the covering surface for THIS
// map (platform/fullscreen fullscreenSurface) so it stays visible in both.
describe("SESSION_METHODS — preview mount under fullscreen", () => {
  const setNativeFullscreen = (el: Element | null): void => {
    Object.defineProperty(document, "fullscreenElement", {
      value: el,
      configurable: true,
      writable: true,
    });
  };
  const preview = (): HTMLElement | null =>
    document.querySelector<HTMLElement>("img.foliplus-export-preview");

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    setNativeFullscreen(null);
    document.body
      .querySelectorAll("img.foliplus-export-preview")
      .forEach(el => el.remove());
    vi.useRealTimers();
  });

  it("mounts the preview inside the native fullscreen element while active", () => {
    const surface = document.createElement("div");
    document.body.appendChild(surface);
    setNativeFullscreen(surface);
    // The native fullscreen element must relate to the map container for
    // fullscreenSurface(scope) to answer it (fullscreenSurface guards on
    // fs === scope || fs.contains(scope) || scope.contains(fs)).
    const manager = makeManager();
    surface.appendChild(manager.mapContainer as HTMLElement);

    manager.showPreview(new Blob(["png"], { type: "image/png" }));

    expect(preview()).not.toBeNull();
    // The preview is a descendant of the surface, not of body directly:
    // the surface itself is what the page paints during the session.
    expect(preview()!.parentElement).toBe(surface);
    surface.remove();
  });

  it("mounts the preview on this map's pseudo-fullscreen container", () => {
    const manager = makeManager();
    const container = manager.mapContainer as HTMLElement;
    document.body.appendChild(container);
    container.classList.add("leaflet-pseudo-fullscreen");

    manager.showPreview(new Blob(["png"], { type: "image/png" }));

    expect(preview()).not.toBeNull();
    expect(preview()!.parentElement).toBe(container);
    container.remove();
  });

  it("mounts the preview on document.body when no fullscreen is active", () => {
    const manager = makeManager();

    manager.showPreview(new Blob(["png"], { type: "image/png" }));

    expect(preview()!.parentElement).toBe(document.body);
  });

  it("falls back to document.body once the fullscreen session ends", () => {
    const surface = document.createElement("div");
    document.body.appendChild(surface);
    setNativeFullscreen(surface);
    setNativeFullscreen(null);
    surface.remove();
    const manager = makeManager();

    manager.showPreview(new Blob(["png"], { type: "image/png" }));

    expect(preview()!.parentElement).toBe(document.body);
  });
});

// The export blocker is a body-level shield only when no covering surface is
// active. Entering/exiting native or pseudo fullscreen mid-export must move it
// with the surface, otherwise the shield is painted behind the opaque surface
// and Leaflet's SVG paths resume receiving hover/click events.
describe("SESSION_METHODS — blocker mount under fullscreen", () => {
  const blocker = (): HTMLElement | null =>
    document.querySelector<HTMLElement>(".foliplus-export-blocker");
  const setNativeFullscreen = (el: Element | null): void => {
    Object.defineProperty(document, "fullscreenElement", {
      value: el,
      configurable: true,
      writable: true,
    });
  };

  afterEach(() => {
    setNativeFullscreen(null);
    document.querySelectorAll(".foliplus-export-blocker").forEach(el => el.remove());
    document
      .querySelectorAll(".leaflet-pseudo-fullscreen")
      .forEach(el => el.classList.remove("leaflet-pseudo-fullscreen"));
    announceFullscreenSurface();
  });

  it("re-seats the blocker when pseudo fullscreen starts and ends", () => {
    const manager = makeManager();
    const container = manager.mapContainer as HTMLElement;
    document.body.appendChild(container);

    manager.mountExportBlocker();
    expect(blocker()!.parentElement).toBe(document.body);

    // A surface announcement with no change is a no-op: the shield is already
    // on the covering host, so the listener must not re-append it.
    announceFullscreenSurface();
    expect(blocker()!.parentElement).toBe(document.body);
    expect(blocker()!.isConnected).toBe(true);

    container.classList.add("leaflet-pseudo-fullscreen");
    announceFullscreenSurface();
    expect(blocker()!.parentElement).toBe(container);
    expect(blocker()!.isConnected).toBe(true);

    container.classList.remove("leaflet-pseudo-fullscreen");
    announceFullscreenSurface();
    expect(blocker()!.parentElement).toBe(document.body);

    manager.removeExportOverlay();
    expect(blocker()).toBeNull();
    container.remove();
  });

  it("follows the native fullscreen element during an export", () => {
    const surface = document.createElement("div");
    document.body.appendChild(surface);
    setNativeFullscreen(surface);
    const manager = makeManager();
    const container = manager.mapContainer as HTMLElement;
    surface.appendChild(container);

    manager.mountExportBlocker();
    expect(blocker()!.parentElement).toBe(surface);
    expect(blocker()!.isConnected).toBe(true);

    setNativeFullscreen(null);
    // Drive the real native binding, not the announcer directly: the listener
    // on document.fullscreenchange is the production path being tested.
    document.dispatchEvent(new Event("fullscreenchange"));
    expect(blocker()!.parentElement).toBe(document.body);
    expect(blocker()!.isConnected).toBe(true);
    manager.removeExportOverlay();
    surface.remove();
  });

  it("stops following surface changes once the overlay is torn down", () => {
    const manager = makeManager();
    const container = manager.mapContainer as HTMLElement;
    document.body.appendChild(container);
    manager.mountExportBlocker();
    manager.removeExportOverlay();

    container.classList.add("leaflet-pseudo-fullscreen");
    announceFullscreenSurface();

    expect(blocker()).toBeNull();
    container.remove();
  });

  it("ignores announcements after its overlay reference is cleared", () => {
    const manager = makeManager();
    const container = manager.mapContainer as HTMLElement;
    document.body.appendChild(container);
    manager.mountExportBlocker();
    blocker()!.remove();
    // The listener is still subscribed here: the guard inside it must tolerate
    // a cleared overlay reference instead of throwing or re-appending the node.
    manager.exportOverlay = null;
    announceFullscreenSurface();
    expect(blocker()).toBeNull();
    manager.removeExportOverlay();
    manager.removeExportOverlay();
    container.remove();
  });
});
