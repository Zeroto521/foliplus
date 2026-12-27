// test/js/core/layer/paint/read — the layer paint read: one color per geometry face.
//
// The shapes decide the contract: an areal fill, a stroke-only line, a marker
// chassis, a mixed tree, a multicolor tree, a fully transparent fill (where the
// stroke takes over as the primary color) and a tree that paints nothing.
import { beforeEach, describe, expect, it } from "vitest";
import { readLayerPaint } from "#core/layer/index.js";
import { captureAuthorIcon } from "#core/leaflet/index.js";

/** A Path-shaped leaf: anything owning a runtime `setStyle`. */
const pathOf = (options: Record<string, unknown>) => ({
  options,
  setStyle: () => undefined,
});

/** An areal leaf: a `setStyle` carrier with a radius geometry. */
const arealOf = (options: Record<string, unknown>) => ({
  ...pathOf(options),
  getRadius: () => 5,
});

/** A Leaflet Marker stand-in: `isMarkerLeaf` is `instanceof L.Marker`, and the
 *  shared test stub declares no Marker, so this file installs one. The icon is
 *  the only part the paint read touches, so a structural icon stand-in is
 *  enough and never calls createIcon. */
class Marker {
  options: Record<string, unknown>;

  constructor(options: Record<string, unknown> = {}) {
    this.options = options;
  }

  setIcon = () => this;
}

const markerOf = (iconOptions: Record<string, unknown> = {}) =>
  new Marker({ icon: { options: iconOptions } });

beforeEach(() => {
  (window as unknown as { L: { Marker: unknown } }).L.Marker = Marker;
});

/** A LayerGroup stand-in: `walkLeaf` descends anything with `eachLayer`. */
const groupOf = (...children: unknown[]) => ({
  eachLayer: (fn: (child: unknown) => void) => {
    for (const child of children) fn(child);
  },
});

describe("readLayerPaint — areal", () => {
  it("reads the fill colour, pairs its opacity with the fill and keeps the stroke", () => {
    const paint = readLayerPaint(
      arealOf({
        fillColor: "#22A06B",
        fillOpacity: 0.24,
        color: "#111111",
        opacity: 0.9,
      }),
    );

    expect(paint.paintKind).toBe("areal");
    expect(paint.color).toBe("#22a06b");
    expect(paint.border).toBe("#111111");
    expect(paint.opacity).toBe(0.24);
    expect(paint.multicolor).toBe(false);
    expect(paint.colors).toEqual(["#22a06b"]);
  });

  it("falls back to the stroke when the fill is switched off", () => {
    const paint = readLayerPaint(
      arealOf({ fill: false, fillColor: "#0000ff", color: "#00AA00", opacity: 0.5 }),
    );

    expect(paint.color).toBe("#00aa00");
    expect(paint.border).toBe("#00aa00");
    expect(paint.opacity).toBe(0.5);
  });

  it("falls back to the stroke when the fill is fully transparent", () => {
    const paint = readLayerPaint(
      arealOf({ fillColor: "#0000ff", fillOpacity: 0, color: "#00aa00", opacity: 0.5 }),
    );

    expect(paint.color).toBe("#00aa00");
    expect(paint.border).toBe("#00aa00");
    expect(paint.opacity).toBe(0.5);
  });

  it("expands a 3-digit hex fill", () => {
    expect(readLayerPaint(arealOf({ fillColor: "#AbC" })).color).toBe("#aabbcc");
  });

  it("falls back to the stroke when the fill colour is blank", () => {
    const paint = readLayerPaint(arealOf({ fillColor: "", color: "#123456" }));

    expect(paint.color).toBe("#123456");
    expect(paint.border).toBe("#123456");
  });

  it("passes a named colour through and clamps an out-of-range fill opacity", () => {
    expect(readLayerPaint(arealOf({ color: "red" })).color).toBe("red");
    expect(
      readLayerPaint(arealOf({ fillColor: "#222222", fillOpacity: 2 })).opacity,
    ).toBe(1);
    // A negative fill opacity clamps to 0, which is the transparent-fill rule:
    // the stroke takes over at its own opacity.
    expect(
      readLayerPaint(
        arealOf({ fillColor: "#222222", fillOpacity: -1, color: "#333333" }),
      ),
    ).toMatchObject({ color: "#333333", opacity: 1 });
  });

  it("honours a disabled stroke: no border, and no stroke fallback", () => {
    const paint = readLayerPaint(
      arealOf({ fill: false, stroke: false, color: "#00aa00", fillColor: "#0000ff" }),
    );

    // Nothing is painted, so the summary is the empty paint - not an areal
    // face claiming the (undrawn) stroke.
    expect(paint.paintKind).toBe("none");
    expect(paint.color).toBe("");
    expect(paint.border).toBe("");
    expect(paint.opacity).toBe(1);
  });

  it("answers an empty colour when the areal leaf declares none", () => {
    // A leaf that paints no color is not a face of the summary: a tree of
    // empty areal leaves draws nothing and answers `none`, never `mixed`.
    expect(readLayerPaint(arealOf({}))).toEqual({
      paintKind: "none",
      color: "",
      border: "",
      opacity: 1,
      multicolor: false,
      colors: [],
    });
  });

  it("treats an undeclared fill as on (Leaflet default true)", () => {
    const paint = readLayerPaint(arealOf({ fillColor: "#22a06b", fillOpacity: 0.5 }));

    expect(paint.paintKind).toBe("areal");
    expect(paint.color).toBe("#22a06b");
    expect(paint.opacity).toBe(0.5);
  });
});

describe("readLayerPaint — line", () => {
  it("reads the stroke colour and its own opacity, never the fill opacity", () => {
    const paint = readLayerPaint(
      pathOf({ color: "#FF0000", opacity: 0.6, fillOpacity: 0.2 }),
    );

    expect(paint.paintKind).toBe("line");
    expect(paint.color).toBe("#ff0000");
    expect(paint.border).toBe("#ff0000");
    expect(paint.opacity).toBe(0.6);
  });

  it("passes a named stroke colour through", () => {
    expect(readLayerPaint(pathOf({ color: "rebeccapurple" })).color).toBe(
      "rebeccapurple",
    );
  });

  it("answers opacity 1 when the stroke declares none", () => {
    expect(readLayerPaint(pathOf({ color: "#ff0000" })).opacity).toBe(1);
  });

  it("answers an empty paint for a style leaf that declares no options", () => {
    const paint = readLayerPaint({ setStyle: () => undefined });

    expect(paint.paintKind).toBe("none");
    expect(paint.color).toBe("");
    expect(paint.border).toBe("");
    expect(paint.opacity).toBe(1);
  });

  it("stays a line when the leaf carries a fillColor but is not fillable", () => {
    const paint = readLayerPaint(pathOf({ color: "#ff0000", fillColor: "#00ff00" }));

    expect(paint.paintKind).toBe("line");
    expect(paint.color).toBe("#ff0000");
  });

  it("keeps the colour at opacity 0", () => {
    const paint = readLayerPaint(pathOf({ color: "#ff0000", opacity: 0 }));

    expect(paint.color).toBe("#ff0000");
    expect(paint.opacity).toBe(0);
  });

  it("clamps a stroke opacity above 1", () => {
    expect(readLayerPaint(pathOf({ color: "#ff0000", opacity: 2 })).opacity).toBe(1);
  });

  it("honours a disabled stroke", () => {
    const paint = readLayerPaint(pathOf({ stroke: false, color: "#ff0000" }));

    expect(paint.color).toBe("");
    expect(paint.border).toBe("");
  });
});

describe("readLayerPaint — marker", () => {
  it("maps a preset chassis name to its preset hex", () => {
    const paint = readLayerPaint(markerOf({ markerColor: "green" }));

    expect(paint.paintKind).toBe("marker");
    expect(paint.color).toBe("#72b026");
    expect(paint.border).toBe("");
  });

  it("normalizes a hex chassis and reads its opacity", () => {
    const paint = readLayerPaint(
      markerOf({ markerColor: "#F00", markerColorOpacity: 40 }),
    );

    expect(paint.color).toBe("#ff0000");
    expect(paint.opacity).toBe(0.4);
  });

  it("answers the awesome-markers default blue for an icon that declares none", () => {
    const paint = readLayerPaint(new Marker());

    expect(paint.paintKind).toBe("marker");
    expect(paint.color).toBe("#38aadd");
    expect(paint.opacity).toBe(1);
  });

  it("reads the author's captured chassis when the live icon declares none", () => {
    const marker = markerOf({ markerColor: "red" });
    captureAuthorIcon(marker);
    marker.options.icon = { options: {} };

    expect(readLayerPaint(marker).color).toBe("#d63e2a");
  });

  it("injects the author-declared chassis into the same chain", () => {
    expect(readLayerPaint(new Marker(), { declaredMarkerColor: "green" }).color).toBe(
      "#72b026",
    );
    // A live chassis wins over the declaration, exactly like the panel chain.
    expect(
      readLayerPaint(markerOf({ markerColor: "red" }), { declaredMarkerColor: "green" })
        .color,
    ).toBe("#d63e2a");
  });

  it("treats a non-number chassis opacity as the default", () => {
    expect(
      readLayerPaint(markerOf({ markerColor: "green", markerColorOpacity: "40" }))
        .opacity,
    ).toBe(1);
  });

  it("falls back for a non-finite chassis opacity and clamps the rest", () => {
    const opacityOf = (value: unknown) =>
      readLayerPaint(markerOf({ markerColor: "red", markerColorOpacity: value }))
        .opacity;

    expect(opacityOf(Number.NaN)).toBe(1);
    expect(opacityOf(Number.POSITIVE_INFINITY)).toBe(1);
    expect(opacityOf(-10)).toBe(0);
    expect(opacityOf(250)).toBe(1);
    expect(opacityOf(40)).toBe(0.4);
  });

  it("reads the folium snake_case chassis colour and opacity", () => {
    const paint = readLayerPaint(
      markerOf({ marker_color: "red", marker_color_opacity: 40 }),
    );

    expect(paint.color).toBe("#d63e2a");
    expect(paint.opacity).toBe(0.4);
  });

  it("keeps the live chassis over the author's captured one", () => {
    const marker = markerOf({ markerColor: "green" });
    expect(readLayerPaint(marker).color).toBe("#72b026");
    const icon = marker.options.icon as { options: Record<string, unknown> };
    icon.options.markerColor = "purple";
    expect(readLayerPaint(marker).color).toBe("#d252b9");
  });
});

describe("readLayerPaint — mixed and multicolor", () => {
  it("reports a mixed kind for a tree with several geometry faces", () => {
    const paint = readLayerPaint(
      groupOf(
        arealOf({ fillColor: "#22a06b", fillOpacity: 0.3, color: "#111111" }),
        markerOf({ markerColor: "green" }),
      ),
    );

    expect(paint.paintKind).toBe("mixed");
    expect(paint.color).toBe("#22a06b");
    expect(paint.multicolor).toBe(true);
    expect(paint.colors).toEqual(["#22a06b", "#72b026"]);
  });

  it("lists every leaf colour sorted when one face paints different colours", () => {
    const paint = readLayerPaint(
      groupOf(arealOf({ fillColor: "#440154" }), arealOf({ fillColor: "#21918C" })),
    );

    expect(paint.paintKind).toBe("areal");
    expect(paint.color).toBe("#21918c");
    expect(paint.multicolor).toBe(true);
    expect(paint.colors).toEqual(["#21918c", "#440154"]);
  });

  it("keeps multicolor false for two leaves of the same colour", () => {
    const paint = readLayerPaint(
      groupOf(arealOf({ fillColor: "#22a06b" }), arealOf({ fillColor: "#22A06B" })),
    );

    expect(paint.multicolor).toBe(false);
    expect(paint.colors).toEqual(["#22a06b"]);
  });

  it("keeps multicolor false for two faces painting the same colour", () => {
    const paint = readLayerPaint(
      groupOf(arealOf({ fillColor: "#22a06b" }), pathOf({ color: "#22a06b" })),
    );

    expect(paint.paintKind).toBe("mixed");
    expect(paint.multicolor).toBe(false);
    expect(paint.colors).toEqual(["#22a06b"]);
  });

  it("pairs the opacity with the leaf painting the primary colour", () => {
    const paint = readLayerPaint(
      groupOf(
        arealOf({ fillColor: "#ff0000", fillOpacity: 0.5 }),
        arealOf({ fillColor: "#00ff00", fillOpacity: 0.9 }),
      ),
    );

    // color is colors[0] (#00ff00), so opacity is that leaf's, not the first
    // walked leaf's (#ff0000 at 0.5).
    expect(paint.color).toBe("#00ff00");
    expect(paint.opacity).toBe(0.9);
  });

  it("takes the first walked leaf's opacity for a repeated primary colour", () => {
    const paint = readLayerPaint(
      groupOf(
        arealOf({ fillColor: "#ff0000", fillOpacity: 0.5 }),
        arealOf({ fillColor: "#ff0000", fillOpacity: 0.9 }),
      ),
    );

    // Two leaves paint the same primary color; the summary keeps the first
    // walked leaf's opacity, so the pair is deterministic even when the
    // color set is not.
    expect(paint.colors).toEqual(["#ff0000"]);
    expect(paint.opacity).toBe(0.5);
  });

  it("keeps color sorted while border follows the first non-empty stroke", () => {
    const forward = readLayerPaint(
      groupOf(
        arealOf({ fillColor: "#440154", fillOpacity: 0.3, color: "#111111" }),
        pathOf({ color: "#ff0000", opacity: 0.4 }),
      ),
    );
    const reversed = readLayerPaint(
      groupOf(
        pathOf({ color: "#ff0000", opacity: 0.4 }),
        arealOf({ fillColor: "#440154", fillOpacity: 0.3, color: "#111111" }),
      ),
    );

    // color is colors[0] (sorted), independent of walk order...
    expect(forward.color).toBe("#440154");
    expect(reversed.color).toBe("#440154");
    expect(forward.opacity).toBe(0.3);
    // ...while border is the first non-empty stroke in walk order, not the
    // primary leaf's stroke.
    expect(forward.border).toBe("#111111");
    expect(reversed.border).toBe("#ff0000");
  });

  it("prefers a coloured leaf over an empty one for the primary colour", () => {
    const paint = readLayerPaint(
      groupOf(arealOf({}), arealOf({ fillColor: "#22a06b" })),
    );

    expect(paint.paintKind).toBe("areal");
    expect(paint.color).toBe("#22a06b");
    expect(paint.colors).toEqual(["#22a06b"]);
  });

  it("reads a 2000-leaf tree in one walk", () => {
    let walks = 0;
    let optionReads = 0;
    const leaves = Array.from({ length: 2000 }, (_, i) => ({
      get options() {
        optionReads += 1;
        return { fillColor: `#${i.toString(16).padStart(6, "0")}` };
      },
      setStyle: () => undefined,
      getRadius: () => 5,
    }));
    const tree = {
      eachLayer: (fn: (leaf: unknown) => void) => {
        walks += 1;
        for (const leaf of leaves) fn(leaf);
      },
    };

    const paint = readLayerPaint(tree);

    // One descent over the root and one options read per leaf is the
    // observable shape of a single walk; a per-leaf walk would multiply both.
    expect(walks).toBe(1);
    expect(optionReads).toBe(2000);
    expect(paint.colors).toHaveLength(2000);
    expect(paint.multicolor).toBe(true);
  });

  it("aggregates every leaf's own face and keeps all three colours", () => {
    const paint = readLayerPaint(
      groupOf(
        arealOf({ fillColor: "#22a06b" }),
        pathOf({ color: "#ff0000" }),
        markerOf({ markerColor: "green" }),
      ),
    );

    expect(paint.paintKind).toBe("mixed");
    expect(paint.multicolor).toBe(true);
    expect(paint.colors).toEqual(["#22a06b", "#72b026", "#ff0000"]);
  });
});

describe("readLayerPaint — degenerate trees", () => {
  it("answers the empty paint for a tree with no paintable leaf", () => {
    const paint = readLayerPaint({ options: {} });

    expect(paint.paintKind).toBe("none");
    expect(paint.color).toBe("");
    expect(paint.border).toBe("");
    expect(paint.opacity).toBe(1);
    expect(paint.multicolor).toBe(false);
    expect(paint.colors).toEqual([]);
  });

  it("answers the empty paint for an empty group and for undefined", () => {
    expect(readLayerPaint(groupOf()).paintKind).toBe("none");
    expect(readLayerPaint(undefined)).toEqual(readLayerPaint(groupOf()));
  });

  it("answers none for a tile or image carrier with no style face", () => {
    // A GridLayer/TileLayer/ImageOverlay has options but no setStyle and no
    // marker icon: it paints imagery, not a color the read can name.
    expect(readLayerPaint({ options: { opacity: 0.5 } }).paintKind).toBe("none");
    expect(readLayerPaint({ options: {}, getContainer: () => null }).paintKind).toBe(
      "none",
    );
  });

  it("returns a frozen paint", () => {
    const paint = readLayerPaint(arealOf({ fillColor: "#22a06b" }));

    expect(Object.isFrozen(paint)).toBe(true);
    expect(Object.isFrozen(paint.colors)).toBe(true);
  });

  it("does not throw on a hostile options getter", () => {
    const hostile = {
      setStyle: () => undefined,
      get options(): Record<string, unknown> {
        throw new Error("hostile options");
      },
    };
    expect(readLayerPaint(hostile).paintKind).toBe("none");
    expect(
      readLayerPaint(groupOf(hostile, arealOf({ fillColor: "#22a06b" }))).color,
    ).toBe("#22a06b");
  });
});
