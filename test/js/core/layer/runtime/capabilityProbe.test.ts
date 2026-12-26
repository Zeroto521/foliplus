import { asLayer } from "#test/core/fixture.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  LayerSurface,
  PaneManager,
  isLineStyleLeaf,
  isMarkerLeaf,
  probeLayerCarrier,
} from "#core/layer/index.js";

/** The public carrier probe's size tier: `native` means a pixel-radius leaf. */
const hasRadiusLeaf = (node: unknown): boolean =>
  probeLayerCarrier(node).size === "native";

// Minimal Leaflet shapes: the size probe reads only `getRadius`, `_radius`
// and `_mRadius`, so each shape carries just those. The Circle pair is the
// interesting one — Leaflet's `Circle` *extends* `CircleMarker`, inherits
// `getRadius`, and picks up a numeric `_radius` from `_project` the moment it
// is attached to a map, which is exactly when it shows up in the layer list.
// `_mRadius` is the field that keeps it out, whether attached or not.
class CircleMarkerShape {
  options: Record<string, unknown> = {};
  _radius: number;

  constructor(radius = 10) {
    this._radius = radius;
  }

  setRadius(radius: number) {
    this._radius = radius;
    return this;
  }

  getRadius() {
    return this._radius;
  }
}

class CircleShape {
  options: Record<string, unknown> = {};
  _mRadius: number;
  _radius: number | undefined = undefined;

  constructor(mRadius = 1000) {
    this._mRadius = mRadius;
  }

  setRadius(mRadius: number) {
    this._mRadius = mRadius;
    return this;
  }

  getRadius() {
    return this._mRadius;
  }

  /** `_project`, on attach: the pixel value `_radius` holds afterwards. */
  attachToMap() {
    this._radius = Math.round(this._mRadius / 25);
    return this;
  }
}

class PolyShape {
  options: Record<string, unknown> = {};
}

class MarkerShape {
  options: Record<string, unknown> = {};
  _icon: HTMLElement | null = null;
  getElement() {
    return this._icon;
  }
}

// `foliplus` declaration with no radius carrier of its own — the branch that
// reads the node before descending.
class DeclaredShape {
  options: Record<string, unknown> = {};
  foliplus: Record<string, unknown> = {};
  _layers: Record<string, unknown> = {};
}

class GridShape {
  options: Record<string, unknown> = {};
}

class GroupShape {
  options: Record<string, unknown> = {};
  /** Set by one test to exercise the foliplus-declaration branch. */
  foliplus?: Record<string, unknown>;

  constructor(private readonly kids: unknown[] = []) {}

  eachLayer(fn: (layer: L.Layer) => void) {
    for (const kid of this.kids) fn(kid as L.Layer);
  }
}

let stampId = 0;

beforeEach(() => {
  stampId = 0;
  window.L.svg = vi.fn(() => ({
    addTo: vi.fn(),
    _container: document.createElement("div"),
  }));
  window.L.stamp = vi.fn((obj: { __id?: number }) => (obj.__id ??= ++stampId));
});

const makeSurface = (
  layer: unknown,
  extra: Partial<ConstructorParameters<typeof LayerSurface>[1]> = {},
) => {
  const map = {
    getPane: () => null,
    createPane: () => {
      const el = document.createElement("div");
      el.classList.add("foliplus-layer-pane");
      return el;
    },
    hasLayer: () => true,
    removeLayer: vi.fn(),
    _panes: {} as Record<string, HTMLElement>,
    _paneRenderers: {} as Record<string, unknown>,
  };
  const host = new PaneManager(map as unknown as L.Map);
  return new LayerSurface(host, {
    id: "size",
    layer: layer as L.Layer | null,
    ...extra,
  });
};

describe("hasRadiusLeaf", () => {
  it("accepts a CircleMarker-shaped leaf (getRadius + numeric _radius)", () => {
    expect(hasRadiusLeaf(new CircleMarkerShape(8))).toBe(true);
    expect(hasRadiusLeaf(new CircleMarkerShape(1))).toBe(true);
  });

  it("rejects a Circle before it is on the map: getRadius but no _radius", () => {
    expect(hasRadiusLeaf(new CircleShape(2000))).toBe(false);
  });

  it("still rejects a Circle after it is on the map: _project writes _radius", () => {
    // The regression the metre field guards. Once attached, Circle has every
    // CircleMarker feature except the unit, so `getRadius` + `_radius` alone
    // would hand it a pixel-size row that writes metres as pixels.
    expect(hasRadiusLeaf(new CircleShape(2000).attachToMap())).toBe(false);
  });

  it("rejects the rest of the vector family: polygon, polyline, marker, grid", () => {
    for (const leaf of [
      new PolyShape(),
      new PolyShape(),
      new MarkerShape(),
      new GridShape(),
    ]) {
      expect(hasRadiusLeaf(leaf)).toBe(false);
    }
  });

  it("rejects a leaf with a radius getter but no pixel field", () => {
    expect(hasRadiusLeaf({ getRadius: () => 4 })).toBe(false);
  });

  it("rejects a leaf whose _radius is not a finite number", () => {
    expect(hasRadiusLeaf({ getRadius: () => 4, _radius: null })).toBe(false);
  });

  it("rejects an empty tree and a null root", () => {
    expect(hasRadiusLeaf(new GroupShape())).toBe(false);
    expect(hasRadiusLeaf(null)).toBe(false);
  });

  it("finds a CircleMarker nested inside a LayerGroup", () => {
    expect(hasRadiusLeaf(new GroupShape([new CircleMarkerShape(12)]))).toBe(true);
  });

  it("descends past a group that itself has no radius", () => {
    expect(
      hasRadiusLeaf(new GroupShape([new GroupShape([new CircleMarkerShape(3)])])),
    ).toBe(true);
  });

  it("short-circuits: a metre Circle next to a CircleMarker still counts", () => {
    expect(
      hasRadiusLeaf(
        new GroupShape([new CircleShape(500).attachToMap(), new CircleMarkerShape(6)]),
      ),
    ).toBe(true);
  });
});

describe("hostile getters at the carrier probe", () => {
  // A third-party or cross-realm leaf can expose getters that throw on every
  // read. The probe is a query over an unknown tree, so one hostile leaf must
  // answer "no capability", not abort the walk with its error.
  const hostile = () =>
    new Proxy(
      {},
      {
        get() {
          throw new Error("getter boom");
        },
      },
    );

  it("probeLayerCarrier reads a hostile leaf as no radius carrier", () => {
    expect(probeLayerCarrier(hostile()).size).toBe("none");
  });

  it("hasRadiusLeaf reads a hostile leaf as no radius carrier", () => {
    expect(hasRadiusLeaf(hostile())).toBe(false);
  });

  it("answers no capability when only one property getter throws", () => {
    // A partly hostile leaf: every read answers as an empty object except one
    // radius property, which throws. The probe must catch per read, not only
    // when every getter throws.
    const singleHostile = () =>
      new Proxy(
        {},
        {
          get(target, prop, receiver) {
            if (prop === "_mRadius") throw new Error("getter boom");
            return Reflect.get(target, prop, receiver);
          },
        },
      );
    expect(probeLayerCarrier(singleHostile()).size).toBe("none");
    expect(hasRadiusLeaf(singleHostile())).toBe(false);
  });
});

describe("style face predicates", () => {
  it("claims a plain style leaf as a line and a fillable one as areal", () => {
    expect(isLineStyleLeaf({ setStyle: () => undefined })).toBe(true);
    expect(isLineStyleLeaf({ setStyle: () => undefined, getRadius: () => 5 })).toBe(
      false,
    );
  });

  it("does not claim a group, a marker or a leaf without setStyle as a line", () => {
    expect(
      isLineStyleLeaf({ setStyle: () => undefined, eachLayer: () => undefined }),
    ).toBe(false);
    expect(isLineStyleLeaf({ eachLayer: () => undefined })).toBe(false);
    expect(isLineStyleLeaf(new MarkerShape())).toBe(false);
  });

  it("reads a marker only when Leaflet's Marker is present and matches", () => {
    const previous = (window.L as unknown as { Marker?: unknown }).Marker;
    (window.L as unknown as { Marker?: unknown }).Marker = MarkerShape;
    try {
      expect(isMarkerLeaf(new MarkerShape())).toBe(true);
      expect(isMarkerLeaf({})).toBe(false);
    } finally {
      if (previous === undefined) {
        delete (window.L as unknown as { Marker?: unknown }).Marker;
      } else {
        (window.L as unknown as { Marker?: unknown }).Marker = previous;
      }
    }
  });

  it("answers false for a hostile setStyle getter", () => {
    const hostile = {
      get setStyle(): () => void {
        throw new Error("hostile setStyle");
      },
    };
    expect(isLineStyleLeaf(hostile)).toBe(false);
  });
});

describe("LayerSurface capabilities.size", () => {
  it("is native for a CircleMarker", () => {
    expect(makeSurface(new CircleMarkerShape(10)).capabilities.size).toBe("native");
  });

  it("is none for a Circle, before and after it is attached", () => {
    expect(makeSurface(new CircleShape(1000)).capabilities.size).toBe("none");
    expect(makeSurface(new CircleShape(1000).attachToMap()).capabilities.size).toBe(
      "none",
    );
  });

  it("is none for a polygon, a polyline, a marker and a tile layer", () => {
    for (const layer of [
      new PolyShape(),
      new PolyShape(),
      new MarkerShape(),
      new GridShape(),
    ]) {
      expect(makeSurface(layer).capabilities.size).toBe("none");
    }
  });

  it("is native for a group containing a CircleMarker", () => {
    expect(
      makeSurface(new GroupShape([new CircleMarkerShape(5)])).capabilities.size,
    ).toBe("native");
  });

  it("is none for a group that holds only metre-radius circles", () => {
    expect(
      makeSurface(new GroupShape([new CircleShape(400).attachToMap()])).capabilities
        .size,
    ).toBe("none");
  });

  it("reads the carrier through the declared-pane branch too", () => {
    // A surface that paints into a declared pane returns from the
    // hasContentPanes site, not the declaration branch, so that return value
    // is asserted independently of the one above.
    expect(
      makeSurface(new CircleMarkerShape(9), { paneName: "sub" }).capabilities.size,
    ).toBe("native");
    expect(makeSurface(new PolyShape(), { paneName: "sub" }).capabilities.size).toBe(
      "none",
    );
  });

  it("is none with no layer at all", () => {
    expect(makeSurface(null).capabilities.size).toBe("none");
  });

  it("is native for the foliplus-declaration branch (a node with _layers)", () => {
    const declared = new DeclaredShape();
    declared._layers.o = new CircleMarkerShape(7);
    expect(makeSurface(declared).capabilities.size).toBe("native");
  });

  it("is none for the declaration branch with no radius child", () => {
    expect(makeSurface(new DeclaredShape()).capabilities.size).toBe("none");
  });

  it("is native for a group with a foliplus declaration and a radius child", () => {
    const g = new GroupShape([new CircleMarkerShape(20)]);
    g.foliplus = {};
    expect(makeSurface(g).capabilities.size).toBe("native");
  });

  it("stays independent of fill and stroke", () => {
    // A CircleMarker without a setStyle carrier: fill and stroke are both
    // "none", size is still "native". The three axes are separate probes.
    const caps = makeSurface(new CircleMarkerShape(10)).capabilities;
    expect(caps.size).toBe("native");
    expect(caps.fill).toBe("none");
    expect(caps.stroke).toBe("none");
  });
});

describe("LayerSurface capabilities.iconColor (glyph-color probe)", () => {
  // A marker whose icon createIcon reads this.options — the awesome-markers contract.
  // If the probe calls createIcon detached, this is undefined and the call throws,
  // which safeRead swallows into "none". The probe must call createIcon bound.
  class AwMarker {
    options = {
      icon: {
        options: { markerColor: "red", iconColor: "white", icon: "star" },
        createIcon() {
          const self = this as { options?: Record<string, unknown> };
          if (!self || !self.options) {
            throw new TypeError(
              "Cannot read properties of undefined (reading 'options')",
            );
          }
          return document.createElement("div");
        },
      },
    };
    setIcon() {
      return this;
    }
  }

  class ImgMarker {
    options = {
      icon: {
        createIcon() {
          const img = document.createElement("img");
          img.src = "data:image/png;base64,x";
          return img;
        },
      },
    };
    setIcon() {
      return this;
    }
  }

  it("is native for an awesome-markers-style icon (createIcon reads this.options)", () => {
    expect(makeSurface(new AwMarker()).capabilities.iconColor).toBe("native");
  });
  it("is native for a folium snake_case chassis (marker_color)", () => {
    // folium emits options.marker_color (snake); the markerColor capability
    // gate must accept it so a folium chassis row is not shown as disabled.
    class SnakeMarker {
      options = { icon: { options: { marker_color: "red" } } };
      setIcon() {
        return this;
      }
    }
    expect(makeSurface(new SnakeMarker()).capabilities.markerColor).toBe("native");
  });

  it("is native for a plain divIcon (no glyph node yet)", () => {
    class DivMarker {
      options = { icon: { createIcon: () => document.createElement("div") } };
      setIcon() {
        return this;
      }
    }
    expect(makeSurface(new DivMarker()).capabilities.iconColor).toBe("native");
  });

  it("is none for an img-based icon (Icon.Default / iconUrl)", () => {
    expect(makeSurface(new ImgMarker()).capabilities.iconColor).toBe("none");
  });

  it("is none for a marker with no icon at all", () => {
    class NoIconMarker {
      options = {};
      setIcon() {
        return this;
      }
    }
    expect(makeSurface(new NoIconMarker()).capabilities.iconColor).toBe("none");
  });

  it("is none for a non-marker (no setIcon)", () => {
    expect(makeSurface(new PolyShape()).capabilities.iconColor).toBe("none");
  });

  it("propagates through a LayerGroup", () => {
    expect(makeSurface(new GroupShape([new AwMarker()])).capabilities.iconColor).toBe(
      "native",
    );
  });

  it("short-circuits: an img marker next to a div marker still counts", () => {
    expect(
      makeSurface(new GroupShape([new ImgMarker(), new AwMarker()])).capabilities
        .iconColor,
    ).toBe("native");
  });

  it("probeLayerCarrier reports iconColor native for the aw marker", () => {
    expect(probeLayerCarrier(new AwMarker()).iconColor).toBe("native");
  });

  it("probeLayerCarrier reports iconColor none for an img marker", () => {
    expect(probeLayerCarrier(new ImgMarker()).iconColor).toBe("none");
  });

  it("caches the glyph probe result per icon instance", () => {
    const marker = new AwMarker();
    expect(probeLayerCarrier(marker).iconColor).toBe("native");
    expect(probeLayerCarrier(marker).iconColor).toBe("native");
  });

  it("retries a transiently failing glyph probe instead of caching false", () => {
    let calls = 0;
    const icon = {
      createIcon() {
        calls += 1;
        if (calls === 1) throw new Error("transient createIcon failure");
        return document.createElement("div");
      },
    };
    const marker = {
      options: { icon },
      setIcon() {
        return this;
      },
    };
    // The first read fails: this query answers "nothing said".
    expect(probeLayerCarrier(marker).iconColor).toBe("none");
    // But the failure is not remembered as a negative answer: the retry sees
    // the icon's real capability.
    expect(probeLayerCarrier(marker).iconColor).toBe("native");
    expect(calls).toBe(2);
  });

  it("caches a determined negative glyph answer", () => {
    let calls = 0;
    const icon = {
      createIcon() {
        calls += 1;
        return document.createElement("img");
      },
    };
    const marker = {
      options: { icon },
      setIcon() {
        return this;
      },
    };
    expect(probeLayerCarrier(marker).iconColor).toBe("none");
    expect(probeLayerCarrier(marker).iconColor).toBe("none");
    // A completed probe is a property of the icon type: one read, two answers.
    expect(calls).toBe(1);
  });

  it("is none for an icon object whose createIcon is not a function", () => {
    class OddIconMarker {
      options = { icon: { createIcon: "not-a-function" } };
      setIcon() {
        return this;
      }
    }
    expect(makeSurface(new OddIconMarker()).capabilities.iconColor).toBe("none");
  });
});

describe("probeLayerCarrier projection", () => {
  const TIER_SLOTS = [
    "stroke",
    "fill",
    "size",
    "icon",
    "iconColor",
    "markerColor",
  ] as const;

  it("answers one tier per probe-backed slot", () => {
    const probe = probeLayerCarrier({ options: {} } as L.Layer);
    expect(Object.keys(probe).sort()).toEqual([...TIER_SLOTS, "migratable"].sort());
    for (const slot of TIER_SLOTS) {
      expect(["native", "none"]).toContain(probe[slot]);
    }
    expect(["mixed", "ok", "empty"]).toContain(probe.migratable);
  });

  it("fills the tiers the table recognises, not a hand-listed subset", () => {
    const circle = { options: {}, setStyle: () => undefined, getRadius: () => 5 };
    const probe = probeLayerCarrier(asLayer(circle));
    expect(probe.stroke).toBe("native");
    expect(probe.fill).toBe("native");
    expect(probe.markerColor).toBe("none");
  });
});
