// GeoTIFF georeferencing round-trip: the tags written for an export must
// describe the same north-up extent as the rendered canvas, not a vertically
// flipped raster. Reads the file back with geotiff.js instead of asserting the
// metadata we passed in, so a sign error cannot hide behind its own expectation.
import { fromArrayBuffer, writeArrayBuffer } from "geotiff";
import { resolveGeoTiffModelTags } from "#control/ExportControl/util.js";

const NW = { lng: -75, lat: 41 };
const SE = { lng: -74, lat: 40 };
const BOUNDS = { nw: NW, se: SE };
const WIDTH = 8;
const HEIGHT = 4;

/** Write a row-coded RGB raster (red = row, green = column) with the tags
 *  under test, exactly as the export path feeds them to geotiff.js. */
const writeRaster = () => {
  const rgb = new Uint8Array(WIDTH * HEIGHT * 3);
  for (let row = 0; row < HEIGHT; row++) {
    for (let col = 0; col < WIDTH; col++) {
      const i = (row * WIDTH + col) * 3;
      rgb[i] = row * 10;
      rgb[i + 1] = col * 10;
    }
  }
  return writeArrayBuffer(rgb, {
    width: WIDTH,
    height: HEIGHT,
    ...resolveGeoTiffModelTags(BOUNDS, WIDTH, HEIGHT),
    GeographicTypeGeoKey: 4326,
    SamplesPerPixel: [3],
    BitsPerSample: [8, 8, 8],
    PhotometricInterpretation: 2,
  });
};

const readRaster = async () => {
  const tiff = await fromArrayBuffer(writeRaster());
  return tiff.getImage();
};

describe("GeoTIFF georeferencing", () => {
  it("writes a positive Y pixel scale and the NW tiepoint", () => {
    const { ModelTiepoint, ModelPixelScale } = resolveGeoTiffModelTags(
      BOUNDS,
      WIDTH,
      HEIGHT,
    );
    expect(ModelTiepoint).toEqual([0, 0, 0, NW.lng, NW.lat, 0]);
    expect(ModelPixelScale[0]).toBeCloseTo((SE.lng - NW.lng) / WIDTH);
    // The Y scale is a magnitude: readers negate it to step south per row.
    expect(ModelPixelScale[1]).toBeCloseTo((NW.lat - SE.lat) / HEIGHT);
    expect(ModelPixelScale[1]).toBeGreaterThan(0);
  });

  it("round-trips the crop bounds instead of flipping them", async () => {
    const image = await readRaster();
    const [west, south, east, north] = image.getBoundingBox();
    expect(west).toBeCloseTo(NW.lng);
    expect(south).toBeCloseTo(SE.lat);
    expect(east).toBeCloseTo(SE.lng);
    expect(north).toBeCloseTo(NW.lat);

    expect(image.getOrigin().slice(0, 2)).toEqual([NW.lng, NW.lat]);
    const resolution = image.getResolution();
    expect(resolution[0]).toBeCloseTo((SE.lng - NW.lng) / WIDTH);
    expect(resolution[1]).toBeCloseTo(-(NW.lat - SE.lat) / HEIGHT);

    expect(image.getGeoKeys()?.GeographicTypeGeoKey).toBe(4326);
    expect(
      Array.from(image.fileDirectory.getValue("ModelPixelScale") as number[]),
    ).toEqual([
      expect.closeTo((SE.lng - NW.lng) / WIDTH),
      expect.closeTo((NW.lat - SE.lat) / HEIGHT),
      0,
    ]);
  });

  it("keeps canvas row 0 on the north edge of the georeference", async () => {
    const image = await readRaster();
    const bands = await image.readRasters();
    const [, originLat] = image.getOrigin();
    const [, resY] = image.getResolution();
    expect(resY).toBeLessThan(0);

    // geotiff.js returns rows in file order, and the export writes canvas
    // row 0 first: red encodes the source row, so it must still be there.
    for (let row = 0; row < HEIGHT; row++) {
      expect(bands[0][row * WIDTH]).toBe(row * 10);
    }

    // Pixel-centre latitudes decrease from the NW corner to the SE corner.
    const centreLat = (row: number) => originLat + (row + 0.5) * resY;
    expect(centreLat(0)).toBeLessThan(NW.lat);
    expect(centreLat(0)).toBeGreaterThan(centreLat(HEIGHT - 1));
    expect(centreLat(HEIGHT - 1)).toBeGreaterThan(SE.lat);
  });

  it("maps a known geographic point back to the pixel drawn there", async () => {
    const image = await readRaster();
    const bands = await image.readRasters();
    const [originLng, originLat] = image.getOrigin();
    const [resX, resY] = image.getResolution();

    const col = 3;
    const row = 1;
    // Centre of the pixel at (row, col), read through the GeoTIFF transform.
    const lng = originLng + (col + 0.5) * resX;
    const lat = originLat + (row + 0.5) * resY;
    // The sampled point is inside the crop box, not north of it.
    expect(lat).toBeLessThan(NW.lat);
    expect(lat).toBeGreaterThan(SE.lat);

    // Inverse transform lands on the same pixel, whose colour encodes it.
    expect(Math.floor((lng - originLng) / resX)).toBe(col);
    expect(Math.floor((lat - originLat) / resY)).toBe(row);
    expect(bands[0][row * WIDTH + col]).toBe(row * 10);
    expect(bands[1][row * WIDTH + col]).toBe(col * 10);
  });
});
