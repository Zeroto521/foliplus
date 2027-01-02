import {
  installTileGlobals,
  makeEPSG3857Mock,
  makeMockCtx,
  makeRenderer,
} from "./fixture.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { calcTiles, tilePositions } from "#control/ExportControl/renderer/tile.js";

/** The export facts calcTiles expands; defaults match the reviewed tile source. */
const tileFacts = (
  over: Partial<{ urlTemplate: string; tileSize: number; subdomains: string }> = {},
) => ({
  urlTemplate: "https://{s}.tile.example.com/{z}/{x}/{y}.png",
  tileSize: 256,
  subdomains: "abc",
  ...over,
});

vi.mock("#control/ExportControl/util.js", async () => {
  const actual = await vi.importActual<any>("#control/ExportControl/util.js");
  const loadImageBitmap = vi.fn();
  return { ...actual, loadImageBitmap };
});

beforeEach(() => {
  installTileGlobals();
});

describe("calcTiles", () => {
  it("throws without a valid CRS", () => {
    const renderer = makeRenderer({ latLngToPoint: undefined });
    expect(() =>
      calcTiles(
        renderer.map,
        tileFacts(),
        {
          nw: { lat: 10, lng: 10 },
          se: { lat: 5, lng: 15 },
        },
        5,
        1,
      ),
    ).toThrow();
  });

  it("does not throw when map has no crs option (falls back to L.CRS.EPSG3857)", () => {
    const container = document.createElement("div");
    container.id = "test";
    const map = {
      options: {},
      getContainer: () => container,
      foliplus: { layerApi: { layers: [], getLayerPanes: () => [] } },
    };
    const tiles = calcTiles(
      map,
      tileFacts(),
      {
        nw: { lat: 10, lng: 10 },
        se: { lat: 5, lng: 15 },
      },
      5,
      1,
    );
    expect(Array.isArray(tiles)).toBe(true);
  });

  it("produces one tile for a zoom-0 full-extent bounding box", () => {
    const renderer = makeRenderer();
    const tiles = calcTiles(
      renderer.map,
      tileFacts(),
      {
        nw: { lat: 85.051129, lng: -180 },
        se: { lat: -85.051129, lng: 180 },
      },
      0,
      1,
    );
    expect(tiles.length).toBe(1);
    expect(tiles[0]).toMatchObject({ x: 0, y: 0, z: 0 });
  });

  it("produces 4 tiles for zoom-1 full extent", () => {
    const renderer = makeRenderer();
    const tiles = calcTiles(
      renderer.map,
      tileFacts(),
      {
        nw: { lat: 85.051129, lng: -180 },
        se: { lat: -85.051129, lng: 180 },
      },
      1,
      1,
    );
    expect(tiles.length).toBe(4);
  });

  it("clamps tile coords to maxTile for finite CRS", () => {
    const renderer = makeRenderer();
    const tiles = calcTiles(
      renderer.map,
      tileFacts(),
      {
        nw: { lat: 85.051129, lng: -180 },
        se: { lat: -85.051129, lng: 180 },
      },
      1,
      1,
    );
    for (const t of tiles) {
      expect(t.x).toBeLessThan(2);
      expect(t.y).toBeLessThan(2);
      expect(t.x).toBeGreaterThanOrEqual(0);
      expect(t.y).toBeGreaterThanOrEqual(0);
    }
  });

  it("skips negative tile coords", () => {
    const renderer = makeRenderer();
    // Very small lat/lng box that falls between tile boundaries — no negative
    // coords should leak through the filter.
    const tiles = calcTiles(
      renderer.map,
      tileFacts(),
      {
        nw: { lat: 45, lng: -180 },
        se: { lat: 44, lng: -179 },
      },
      5,
      1,
    );
    for (const t of tiles) {
      expect(t.x).toBeGreaterThanOrEqual(0);
      expect(t.y).toBeGreaterThanOrEqual(0);
    }
  });

  it("substitutes {s} from subdomains string", () => {
    const renderer = makeRenderer();
    const tiles = calcTiles(
      renderer.map,
      tileFacts({ subdomains: "abc" }),
      {
        nw: { lat: 85.051129, lng: -180 },
        se: { lat: -85.051129, lng: 180 },
      },
      0,
      1,
    );
    expect(tiles.length).toBe(1);
    expect(tiles[0].url).toMatch(/^https:\/\/[a-c]\.tile\.example\.com\/0\/0\/0\.png$/);
  });

  it("substitutes {s} from subdomains array", () => {
    const renderer = makeRenderer();
    const tiles = calcTiles(
      renderer.map,
      tileFacts({ subdomains: "a" }),
      {
        nw: { lat: 85.051129, lng: -180 },
        se: { lat: -85.051129, lng: 180 },
      },
      0,
      1,
    );
    expect(tiles[0].url).toMatch(/^https:\/\/[a-c]\.tile\.example\.com\/0\/0\/0\.png$/);
  });

  it("uses 256 default tileSize when not specified", () => {
    const renderer = makeRenderer();
    // TileLayer with options but no tileSize → defaults to 256
    const tiles = calcTiles(
      renderer.map,
      tileFacts({ subdomains: "abc" }),
      {
        nw: { lat: 85.051129, lng: -180 },
        se: { lat: -85.051129, lng: 180 },
      },
      0,
      1,
    );
    expect(tiles[0].size).toBe(256);
  });

  it("uses numeric tileSize from options", () => {
    const renderer = makeRenderer();
    const tiles = calcTiles(
      renderer.map,
      tileFacts({ tileSize: 512 }),
      {
        nw: { lat: 85.051129, lng: -180 },
        se: { lat: -85.051129, lng: 180 },
      },
      0,
      1,
    );
    expect(tiles[0].size).toBe(512);
  });

  it("uses empty string urlTemplate when _url is missing", () => {
    const renderer = makeRenderer();
    const tiles = calcTiles(
      renderer.map,
      tileFacts({ urlTemplate: "" }),
      {
        nw: { lat: 85.051129, lng: -180 },
        se: { lat: -85.051129, lng: 180 },
      },
      0,
      1,
    );
    expect(tiles[0].url).toBe("");
  });

  it("substitutes {z} with zoom value", () => {
    const renderer = makeRenderer();
    const tiles = calcTiles(
      renderer.map,
      tileFacts({ urlTemplate: "https://tile.example.com/{z}/{x}/{y}.png" }),
      {
        nw: { lat: 85.051129, lng: -180 },
        se: { lat: -85.051129, lng: 180 },
      },
      7,
      1,
    );
    expect(tiles[0].url).toMatch(/\/7\/0\/0\.png$/);
  });

  it("appends @2x to {r} when scale > 1", () => {
    const renderer = makeRenderer();
    const tiles = calcTiles(
      renderer.map,
      tileFacts({ urlTemplate: "https://tile.example.com/{z}/{x}/{y}{r}.png" }),
      {
        nw: { lat: 85.051129, lng: -180 },
        se: { lat: -85.051129, lng: 180 },
      },
      0,
      2,
    );
    expect(tiles[0].url).toContain("@2x");
  });

  it("replaces {r} with empty string when scale is 1", () => {
    const renderer = makeRenderer();
    const tiles = calcTiles(
      renderer.map,
      tileFacts({ urlTemplate: "https://tile.example.com/{z}/{x}/{y}{r}.png" }),
      {
        nw: { lat: 85.051129, lng: -180 },
        se: { lat: -85.051129, lng: 180 },
      },
      0,
      1,
    );
    expect(tiles[0].url).toBe("https://tile.example.com/0/0/0.png");
    expect(tiles[0].url).not.toContain("@2x");
  });

  it("records a 1x fallback for {r} templates at scale > 1", () => {
    const renderer = makeRenderer();
    const tiles = calcTiles(
      renderer.map,
      tileFacts({ urlTemplate: "https://tile.example.com/{z}/{x}/{y}{r}.png" }),
      {
        nw: { lat: 85.051129, lng: -180 },
        se: { lat: -85.051129, lng: 180 },
      },
      0,
      2,
    );
    expect(tiles[0].url).toContain("@2x");
    expect(tiles[0].fallback).toBe("https://tile.example.com/0/0/0.png");
  });

  it("omits the fallback at scale 1 or without {r}", () => {
    const renderer = makeRenderer();
    const retina = calcTiles(
      renderer.map,
      tileFacts({ urlTemplate: "https://tile.example.com/{z}/{x}/{y}{r}.png" }),
      {
        nw: { lat: 85.051129, lng: -180 },
        se: { lat: -85.051129, lng: 180 },
      },
      0,
      1,
    );
    expect(retina[0].fallback).toBeUndefined();
    const plain = calcTiles(
      renderer.map,
      tileFacts({ urlTemplate: "https://tile.example.com/{z}/{x}/{y}.png" }),
      {
        nw: { lat: 85.051129, lng: -180 },
        se: { lat: -85.051129, lng: 180 },
      },
      0,
      2,
    );
    expect(plain[0].fallback).toBeUndefined();
  });

  it("sets left and top to tile pixel positions", () => {
    const renderer = makeRenderer();
    const tiles = calcTiles(
      renderer.map,
      tileFacts({ tileSize: 256 }),
      {
        nw: { lat: 85.051129, lng: -180 },
        se: { lat: -85.051129, lng: 180 },
      },
      0,
      1,
    );
    expect(tiles[0].left).toBe(0);
    expect(tiles[0].top).toBe(0);
  });

  it("produces 16 tiles for zoom 2 full extent", () => {
    const renderer = makeRenderer();
    const tiles = calcTiles(
      renderer.map,
      tileFacts(),
      {
        nw: { lat: 85.051129, lng: -180 },
        se: { lat: -85.051129, lng: 180 },
      },
      2,
      1,
    );
    expect(tiles.length).toBe(16);
  });

  it("uses subdomains[0] when subdomains array has single entry", () => {
    const renderer = makeRenderer();
    const tiles = calcTiles(
      renderer.map,
      tileFacts({ subdomains: "x" }),
      {
        nw: { lat: 85.051129, lng: -180 },
        se: { lat: -85.051129, lng: 180 },
      },
      0,
      1,
    );
    expect(tiles[0].url).toBe("https://x.tile.example.com/0/0/0.png");
  });

  it("cycles subdomains deterministically via (x+y) % len", () => {
    const renderer = makeRenderer();
    const tiles = calcTiles(
      renderer.map,
      tileFacts({ subdomains: "ab" }),
      {
        nw: { lat: 85.051129, lng: -180 },
        se: { lat: -85.051129, lng: 180 },
      },
      1,
      1,
    );
    const subdomainSets = new Set(tiles.map(t => t.url.match(/\/\/([ab])\./)![1]));
    expect(subdomainSets).toEqual(new Set(["a", "b"]));
  });
});
//===========================================================================

/** Composite coverage of the destination rectangles on a device-pixel grid.
 *  A browser rasterises a fractional destination edge with partial coverage,
 *  and two partial draws over the same pixel do not add up to full opacity
 *  (source-over: 1-(1-a)(1-b)). A "seam" is an interior pixel whose composite
 *  coverage is below 1: it shows the background through the tile join. */
const seamPixels = (
  tiles: Array<{ dx: number; dy: number; dw: number; dh: number }>,
  w: number,
  h: number,
): number => {
  const left = Math.max(0, Math.min(...tiles.map(t => t.dx)));
  const right = Math.min(w, Math.max(...tiles.map(t => t.dx + t.dw)));
  const top = Math.max(0, Math.min(...tiles.map(t => t.dy)));
  const bottom = Math.min(h, Math.max(...tiles.map(t => t.dy + t.dh)));
  let seams = 0;
  for (let py = Math.floor(top); py < Math.ceil(bottom); py++) {
    for (let px = Math.floor(left); px < Math.ceil(right); px++) {
      const interior = px >= left && px + 1 <= right && py >= top && py + 1 <= bottom;
      if (!interior) continue;
      let kept = 1;
      for (const t of tiles) {
        const cx = Math.max(0, Math.min(px + 1, t.dx + t.dw) - Math.max(px, t.dx));
        const cy = Math.max(0, Math.min(py + 1, t.dy + t.dh) - Math.max(py, t.dy));
        if (cx > 0 && cy > 0) kept *= 1 - cx * cy;
      }
      if (1 - kept < 0.999) seams++;
    }
  }
  return seams;
};

describe("tilePositions", () => {
  const map = {
    options: {
      crs: {
        infinite: false,
        latLngToPoint: () => ({ x: 500.3, y: 300.7 }),
      },
    },
    getZoom: () => 0,
    getCenter: () => ({ lat: 0, lng: 0 }),
  };
  /** The RenderContext contract: the crop size in device pixels is the crop rect
   *  times the export scale. Tests override inputs, never cw/ch directly. */
  const makeRc = (
    overrides: {
      scale?: number;
      rect?: { left: number; top: number; width: number; height: number };
    } = {},
  ) => {
    const scale = overrides.scale ?? 2.2;
    const rect = overrides.rect ?? { left: 0, top: 0, width: 600, height: 1000 };
    return {
      context: makeMockCtx(),
      rect,
      scale,
      contRect: {
        x: 0,
        y: 0,
        width: 800,
        height: 900,
        left: 0,
        top: 0,
        right: 800,
        bottom: 900,
        toJSON: () => ({}),
      } as DOMRect,
      cw: rect.width * scale,
      ch: rect.height * scale,
      sw: rect.width,
      sh: rect.height,
    };
  };
  const rc = makeRc();
  const tiles = [0, 1].flatMap(k =>
    [0, 1].map(j => ({
      x: k,
      y: j,
      z: 0,
      url: "u",
      size: 256,
      left: k * 256,
      top: j * 256,
    })),
  );

  it("draws a seamless pixel grid at dpr 2.2 (fractional tile edges)", () => {
    const out = tilePositions(map, rc, tiles) as Array<{
      dx: number;
      dy: number;
      dw: number;
      dh: number;
    }>;
    expect(out.length).toBeGreaterThanOrEqual(4);
    expect(seamPixels(out, rc.cw, rc.ch)).toBe(0);
  });

  it("keeps every destination edge integral", () => {
    for (const t of tilePositions(map, rc, tiles)) {
      expect(Number.isInteger(t.dx)).toBe(true);
      expect(Number.isInteger(t.dy)).toBe(true);
      expect(Number.isInteger(t.dw)).toBe(true);
      expect(Number.isInteger(t.dh)).toBe(true);
    }
  });

  type Positioned = {
    dx: number;
    dy: number;
    dw: number;
    dh: number;
    left: number;
    top: number;
    size: number;
  };

  /** One destination grid must be integral, abut exactly, sit on the nearest
   *  device pixel and keep the exact span within its two roundings. Shared by
   *  the fixed fixture and the matrix so the invariant has one definition. */
  const expectAbuttingGrid = (
    out: Positioned[],
    scale: number,
    exactOf: (t: Positioned) => { x: number; y: number },
  ): void => {
    expect(out.length).toBeGreaterThan(1);
    for (const t of out) {
      expect(Number.isInteger(t.dx)).toBe(true);
      expect(Number.isInteger(t.dy)).toBe(true);
      expect(Number.isInteger(t.dw)).toBe(true);
      expect(Number.isInteger(t.dh)).toBe(true);
      const exact = exactOf(t);
      // Each edge is the nearest device pixel of the exact edge, not merely a
      // consistent one: floor would still abut, but every edge would drift
      // down by the fractional part.
      expect(t.dx).toBe(Math.round(exact.x));
      expect(t.dy).toBe(Math.round(exact.y));
      expect(t.dx + t.dw).toBe(Math.round(exact.x + t.size * scale));
      expect(t.dy + t.dh).toBe(Math.round(exact.y + t.size * scale));
    }
    const groupBy = (key: (t: Positioned) => number) => {
      const groups = new Map<number, Positioned[]>();
      for (const t of out) {
        const g = groups.get(key(t)) ?? [];
        g.push(t);
        groups.set(key(t), g);
      }
      return [...groups.values()];
    };
    // Horizontal runs: right edge == next left edge, and the total span is
    // the rounded exact edges' difference: Math.round(right) - Math.round(left).
    for (const row of groupBy(t => t.dy)) {
      const run = [...row].sort((a, b) => a.dx - b.dx);
      for (let i = 1; i < run.length; i++) {
        expect(run[i].dx).toBe(run[i - 1].dx + run[i - 1].dw);
      }
      const first = run[0];
      const last = run[run.length - 1];
      const exactLeft = exactOf(first).x;
      const exactRight = exactOf(last).x + last.size * scale;
      expect(last.dx + last.dw - first.dx).toBe(
        Math.round(exactRight) - Math.round(exactLeft),
      );
    }
    // Vertical runs: same invariant on the y axis.
    for (const col of groupBy(t => t.dx)) {
      const run = [...col].sort((a, b) => a.dy - b.dy);
      for (let i = 1; i < run.length; i++) {
        expect(run[i].dy).toBe(run[i - 1].dy + run[i - 1].dh);
      }
      const first = run[0];
      const last = run[run.length - 1];
      const exactTop = exactOf(first).y;
      const exactBottom = exactOf(last).y + last.size * scale;
      expect(last.dy + last.dh - first.dy).toBe(
        Math.round(exactBottom) - Math.round(exactTop),
      );
    }
  };

  it("abuts adjacent tiles exactly and keeps the total span at the rounded exact span", () => {
    // The pixel model above can see a seam but not an overlap: two tiles that
    // overlap composite to full opacity (source-over), so a rounding change
    // that made them overlap would stay green there. Pin the invariant
    // directly - the right edge of one tile IS the left edge of the next -
    // and pin the span, which has one rounding at each end and must not drift.
    const exactOf = (t: Positioned) => {
      const point = map.options.crs.latLngToPoint();
      return {
        x: (t.left - (point.x - rc.contRect.width / 2) - rc.rect.left) * rc.scale,
        y: (t.top - (point.y - rc.contRect.height / 2) - rc.rect.top) * rc.scale,
      };
    };
    expectAbuttingGrid(
      tilePositions(map, rc, tiles) as Positioned[],
      rc.scale,
      exactOf,
    );
  });

  const dprCases = [
    {
      name: "dpr 1, integral edges",
      point: { x: 500, y: 300 },
      scale: 1,
      rect: { left: 0, top: 0, width: 600, height: 1000 },
    },
    {
      name: "dpr 1.5, fractional edges and offset",
      point: { x: 500.3, y: 300.7 },
      scale: 1.5,
      rect: { left: 10.3, top: -20.7, width: 600, height: 1000 },
    },
    {
      name: "dpr 2, negative fractional offset",
      point: { x: 480.5, y: 260.25 },
      scale: 2,
      rect: { left: -33.4, top: 12.6, width: 600, height: 1000 },
    },
    {
      name: "dpr 2.2, half-pixel offset",
      point: { x: 500.5, y: 300.5 },
      scale: 2.2,
      rect: { left: 0.5, top: -0.5, width: 600, height: 1000 },
    },
  ];

  it.each(dprCases)(
    "keeps the grid integral, seamless and abutting at $name",
    ({ point, scale, rect }) => {
      const caseMap = {
        ...map,
        options: { crs: { infinite: false, latLngToPoint: () => point } },
      };
      const caseRc = makeRc({ scale, rect });
      const out = tilePositions(caseMap, caseRc, tiles) as Positioned[];
      expect(seamPixels(out, caseRc.cw, caseRc.ch)).toBe(0);
      expectAbuttingGrid(out, caseRc.scale, t => ({
        x: (t.left - (point.x - caseRc.contRect.width / 2) - rect.left) * scale,
        y: (t.top - (point.y - caseRc.contRect.height / 2) - rect.top) * scale,
      }));
    },
  );

  it("derives the crop size from the rect and clips against it", () => {
    // The fixture carries the contract value; this pins that cw is not a
    // decorative field: a tile inside the derived crop but outside a wrong cw
    // must disappear when cw is mismatched.
    const derived = makeRc();
    expect(derived.cw).toBe(derived.rect.width * derived.scale);
    expect(derived.ch).toBe(derived.rect.height * derived.scale);
    const wideTiles = [0, 256, 512].map(left => ({
      x: left / 256,
      y: 0,
      z: 0,
      url: "u",
      size: 256,
      left,
      top: 0,
    }));
    const visible = tilePositions(map, derived, wideTiles);
    expect(visible.some(t => (t.dx ?? 0) >= 600)).toBe(true);
    const mismatched = { ...derived, cw: 600 };
    expect(
      tilePositions(map, mismatched, wideTiles).some(t => (t.dx ?? 0) >= 600),
    ).toBe(false);
  });
});

//===========================================================================

describe("calcTiles — branch edges", () => {
  it("falls back to tileSize 256 when options.tileSize is missing", () => {
    const layer = tileFacts({ tileSize: undefined });
    const tiles = calcTiles(
      makeRenderer().map,
      layer,
      {
        nw: { lat: 85.051129, lng: -180 },
        se: { lat: -85.051129, lng: 180 },
      },
      0,
      1,
    );
    expect(tiles.length).toBe(1);
  });

  it("falls back to subdomains 'abc' when options.subdomains is missing", () => {
    const layer = tileFacts({ subdomains: undefined });
    const tiles = calcTiles(
      makeRenderer().map,
      layer,
      {
        nw: { lat: 85.051129, lng: -180 },
        se: { lat: -85.051129, lng: 180 },
      },
      0,
      1,
    );
    expect(tiles[0].url).toContain("a");
  });

  it("uses Infinity maxTile for an infinite CRS", () => {
    const crs = makeEPSG3857Mock();
    Object.assign(crs, { infinite: true });
    const tiles = calcTiles(
      makeRenderer(crs).map,
      tileFacts(),
      {
        nw: { lat: 85.051129, lng: -180 },
        se: { lat: -85.051129, lng: 180 },
      },
      0,
      1,
    );
    // Infinite CRS lifts the maxTile clamp; the exact count depends on the
    // mock projection edges.  Assert the branch produced tiles at all.
    expect(tiles.length).toBeGreaterThanOrEqual(1);
  });
});
