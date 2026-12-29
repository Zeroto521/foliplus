// control/ExportControl/geotiff payload: the GeoTIFF that downloadGeoTiff
// produces must be decodable by a standard TIFF reader, not just by the
// writer's own metadata inference.
import { makeManager } from "./fixture.js";
import * as GeoTIFF from "geotiff";
import * as pako from "pako";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const WIDTH = 8;
const HEIGHT = 4;

/** RGBA canvas whose every pixel is distinct, so band and row order are pinned. */
const makeCanvas = () => {
  const rgba = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const i = (y * WIDTH + x) * 4;
      rgba[i] = x * 3 + y * 10;
      rgba[i + 1] = x * 5 + y * 20;
      rgba[i + 2] = x * 7 + y * 30;
      rgba[i + 3] = 255;
    }
  }
  const canvas = document.createElement("canvas") as HTMLCanvasElement;
  Object.defineProperty(canvas, "width", { value: WIDTH });
  Object.defineProperty(canvas, "height", { value: HEIGHT });
  canvas.getContext = vi
    .fn()
    .mockReturnValue({ getImageData: vi.fn().mockReturnValue({ data: rgba }) });
  return canvas;
};

/** The RGB strip the production code must hand to the TIFF writer. */
const expectedRgb = () => {
  const rgb = new Uint8Array(WIDTH * HEIGHT * 3);
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const i = (y * WIDTH + x) * 3;
      rgb[i] = x * 3 + y * 10;
      rgb[i + 1] = x * 5 + y * 20;
      rgb[i + 2] = x * 7 + y * 30;
    }
  }
  return rgb;
};

describe("ExportControl GeoTIFF payload", () => {
  beforeAll(() => {
    // The host injects these as CDN globals; the export reads them at call time.
    Object.assign(globalThis, { GeoTIFF });
    Object.assign(globalThis, { pako });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("writes a standard-readable RGB GeoTIFF (geotiff.js round-trip)", async () => {
    const manager = makeManager();
    manager.cropState = {
      rect: { left: 0, top: 0, width: WIDTH, height: HEIGHT },
      isLocked: false,
      overlay: document.createElement("div"),
      box: document.createElement("div"),
      actions: document.createElement("div"),
      geoBounds: { nw: { lat: 41, lng: -75 }, se: { lat: 40, lng: -74 } },
    };
    const claim = vi.spyOn(manager, "claimDownload").mockImplementation(() => {});

    await manager.downloadGeoTiff(makeCanvas(), "test-map");

    expect(claim).toHaveBeenCalledTimes(1);
    const [blob, filename] = claim.mock.calls[0] as [Blob, string];
    expect(filename).toBe("test-map.tif");
    expect(blob.type).toBe("image/tiff");

    const buffer = await blob.arrayBuffer();
    const image = await (await GeoTIFF.fromArrayBuffer(buffer)).getImage();

    // Band shape is declared, not inferred from the compressed byte count.
    expect(image.getWidth()).toBe(WIDTH);
    expect(image.getHeight()).toBe(HEIGHT);
    expect(image.getSamplesPerPixel()).toBe(3);
    expect([0, 1, 2].map(i => image.getBitsPerSample(i))).toEqual([8, 8, 8]);
    expect([0, 1, 2].map(i => image.getSampleFormat(i))).toEqual([1, 1, 1]);

    // Compression=8 is Adobe Deflate: the strip is one complete zlib stream
    // whose declared byte count covers the whole payload.
    const directory = image.getFileDirectory();
    const [stripOffset] = (await directory.loadValue("StripOffsets")) as number[];
    const [stripByteCount] = (await directory.loadValue("StripByteCounts")) as number[];
    const strip = new Uint8Array(buffer, stripOffset, stripByteCount);
    expect(Array.from(pako.inflate(strip))).toEqual(Array.from(expectedRgb()));

    // The raster itself decodes, in band and row order.
    const rasters = await image.readRasters();
    expect(rasters.width).toBe(WIDTH);
    expect(rasters.height).toBe(HEIGHT);
    expect(rasters.length).toBe(3);
    const rgb = expectedRgb();
    for (let band = 0; band < 3; band++) {
      const expected = Array.from(
        { length: WIDTH * HEIGHT },
        (_, i) => rgb[i * 3 + band],
      );
      expect(Array.from(rasters[band])).toEqual(expected);
    }

    // Georeferencing: exact X range and Y span, without depending on the
    // ModelPixelScale Y sign (a separate pending fix).
    const bbox = image.getBoundingBox();
    expect(bbox[0]).toBeCloseTo(-75);
    expect(bbox[2]).toBeCloseTo(-74);
    expect(bbox[3] - bbox[1]).toBeCloseTo(1);
    expect(image.getResolution()[0]).toBeCloseTo(0.125);
    expect(Math.abs(image.getResolution()[1])).toBeCloseTo(0.25);
  });
});
