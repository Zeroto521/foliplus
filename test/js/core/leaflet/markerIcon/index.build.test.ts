// test/js/core/leaflet/markerIcon/markerIcon.build.test.ts
// markerIcon/index.ts aspect: build.
import {
  makeAuthorIcon,
  makeDefaultIconAuthor,
} from "#test/control/LayerControl/ui/fixture.js";
import {
  glyphProbeWindow,
  leafletOf,
  makeMarker,
  makeMarkerGroup,
  setupMarkerIconDom,
  teardownMarkerIconDom,
} from "./markerIcon.fixture.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyIconToLeaves,
  buildMarkerIcon,
  planIconPaint,
  registerIconReplay,
  unregisterIconReplay,
} from "#core/leaflet/index.js";

beforeEach(setupMarkerIconDom);
afterEach(teardownMarkerIconDom);

/** The face of a built marker icon the suites read: the painted options
 *  always, the element factory when the branch produced one (the default-icon
 *  branch hands back a bare options carrier). buildMarkerIcon returns
 *  `unknown` (it may hand back the author untouched), so each suite narrows
 *  to exactly this face. */
interface PaintedIcon {
  createIcon?: () => HTMLElement;
  createShadow?: () => unknown;
  options: {
    html?: string;
    iconSize?: [number, number];
    iconAnchor?: [number, number];
    [key: string]: unknown;
  };
}

/** Checked narrowing: a built icon must actually carry the painted options,
 *  and any factory it does carry must be callable; anything else is a broken
 *  build, not a cast. Plain runtime checks plus a predicate — no assertion. */
const isPaintedIcon = (value: unknown): value is PaintedIcon => {
  if (typeof value !== "object" || value === null) return false;
  if (
    "createIcon" in value &&
    value.createIcon !== undefined &&
    typeof value.createIcon !== "function"
  ) {
    return false;
  }
  if (
    "createShadow" in value &&
    value.createShadow !== undefined &&
    typeof value.createShadow !== "function"
  ) {
    return false;
  }
  if (!("options" in value)) return false;
  const options: unknown = value.options;
  return typeof options === "object" && options !== null;
};

const paintedIconOf = (value: unknown): PaintedIcon => {
  if (!isPaintedIcon(value)) {
    throw new Error("buildMarkerIcon did not return a painted icon face");
  }
  return value;
};

describe("planIconPaint", () => {
  const divBase = { width: 25, height: 41, anchorX: 12.5, anchorY: 41 };
  const spriteBase = { width: 36, height: 46, anchorX: 18, anchorY: 46 };
  const input = (extra: Record<string, unknown>) => ({
    glyph: "star",
    prefix: "fa-solid",
    base: divBase,
    ...extra,
  });

  it("decides the chassis span once for both build and apply", () => {
    expect(planIconPaint(input({})).span).toBe(false);
    // A preset hex at alpha 100 paints the library class alone: no span.
    expect(planIconPaint(input({ markerColor: "#d63e2a" })).span).toBe(false);
    // A custom hex, or a preset below 100, needs the span.
    expect(planIconPaint(input({ markerColor: "#123456" })).span).toBe(true);
    expect(
      planIconPaint(input({ markerColor: "#d63e2a", markerColorOpacity: 50 })).span,
    ).toBe(true);
    expect(planIconPaint(input({})).chassis).toBeNull();
    expect(planIconPaint(input({ markerColor: "#123456" })).chassis).toEqual({
      preset: null,
      hex: "#123456",
      opacity: 100,
    });
  });

  it("normalises the mounted glyph token once", () => {
    expect(planIconPaint(input({ glyph: null })).glyphToken).toBe("fa-circle");
    expect(planIconPaint(input({ glyph: "star" })).glyphToken).toBe("fa-star");
    expect(planIconPaint(input({ glyph: "fa-star" })).glyphToken).toBe("fa-star");
    expect(planIconPaint(input({ prefix: "fa-brands" })).glyphPrefix).toBe("fa-brands");
  });

  it("scales every source's box and anchor by one rule", () => {
    expect(planIconPaint(input({ declaredSize: 50 })).scale).toEqual({
      factor: 2,
      declared: true,
      size: [50, 82],
      anchor: [25, 82],
    });
    const sprite = planIconPaint(input({ base: spriteBase, declaredSize: 50 })).scale;
    expect(sprite.size).toEqual([50, 64]);
    expect(sprite.anchor).toEqual([25, 64]);
  });

  it("keeps the integer no-op and the invalid-size fallback", () => {
    expect(planIconPaint(input({ declaredSize: 25 })).scale).toEqual({
      factor: 1,
      declared: true,
      size: [25, 41],
      anchor: [12, 41],
    });
    for (const bad of [0, -5, Number.NaN]) {
      expect(planIconPaint(input({ declaredSize: bad })).scale, String(bad)).toEqual({
        factor: 1,
        declared: false,
        size: [25, 41],
        anchor: [12, 41],
      });
    }
  });
});

describe("buildMarkerIcon chassis span", () => {
  it("preset hex at alpha 100 keeps the sprite class and NO chassis span", () => {
    const author = makeAuthorIcon();
    const derived = paintedIconOf(buildMarkerIcon({
      author,
      glyph: "circle",
      markerColor: "#38aadd",
    }));
    const div = derived.createIcon!();
    expect(div.className).toContain("awesome-marker-icon-blue");
    expect(div.querySelector(".foliplus-marker-chassis")).toBeNull();
  });

  it("preset hex below 100 takes a chassis span carrying the sprite + opacity", () => {
    const author = makeAuthorIcon();
    const derived = paintedIconOf(buildMarkerIcon({
      author,
      glyph: "circle",
      markerColor: "#38aadd",
      markerColorOpacity: 50,
    }));
    const div = derived.createIcon!();
    const span = div.querySelector(".foliplus-marker-chassis") as HTMLElement;
    expect(span).not.toBeNull();
    expect(span.style.backgroundImage).toContain("url(");
    expect(span.style.opacity).toBe("0.5");
    expect(div.style.backgroundImage).toBe("none");
  });

  it("custom hex takes a chassis span with the sprite as a mask and background-color paint", () => {
    const author = makeAuthorIcon();
    const derived = paintedIconOf(buildMarkerIcon({
      author,
      glyph: "circle",
      markerColor: "#ff9900",
    }));
    const div = derived.createIcon!();
    const span = div.querySelector(".foliplus-marker-chassis") as HTMLElement;
    expect(span).not.toBeNull();
    expect(span.style.maskImage).toContain("url(");
    expect(span.style.backgroundColor).toBe("rgb(255, 153, 0)");
  });

  it("chassis opacity leaves the glyph sibling fully painted", () => {
    const author = makeAuthorIcon({ iconColor: "blue" });
    const derived = paintedIconOf(buildMarkerIcon({
      author,
      glyph: "star",
      markerColor: "#38aadd",
      markerColorOpacity: 0,
    }));
    const div = derived.createIcon!();
    const span = div.querySelector(".foliplus-marker-chassis") as HTMLElement;
    expect(span.style.opacity).toBe("0");
    const inner = div.querySelector("i") as HTMLElement;
    expect(inner).not.toBeNull();
    expect(inner.style.color).toBe("blue");
  });

  it("falls back to a probe div for a preset whose sprite is not yet readable", () => {
    // A preset not yet cached + an author with no inline background forces
    // the readChassisSprite probe-div branch (append + getComputedStyle).
    // jsdom does not resolve the class stylesheet, so no sprite is found and
    // no span is painted — but the branch must run without throwing.
    const author = makeAuthorIcon({ bg: "none" });
    const derived = paintedIconOf(buildMarkerIcon({
      author,
      glyph: "circle",
      markerColor: "#436978",
      markerColorOpacity: 50,
    }));
    const div = derived.createIcon!();
    expect(div.querySelector(".foliplus-marker-chassis")).toBeNull();
  });
  it("removes the probe div even when getComputedStyle throws (try/finally)", () => {
    // The probe-div branch attaches a probe to the body, then reads its
    // computed background. If getComputedStyle throws (a hostile or broken
    // CSS environment), the try/finally must still remove the probe — the
    // live document is never left with a stray hidden div.
    const author = makeAuthorIcon({ bg: "none" });
    const spy = vi.spyOn(window, "getComputedStyle").mockImplementation(() => {
      throw new Error("computed style unavailable");
    });
    try {
      const derived = paintedIconOf(buildMarkerIcon({
        author,
        glyph: "circle",
        markerColor: "#436978",
        markerColorOpacity: 50,
      }));
      const div = derived.createIcon!();
      expect(div.querySelector(".foliplus-marker-chassis")).toBeNull();
    } finally {
      spy.mockRestore();
    }
    // The probe div appended to body must be gone.
    const stray = Array.from(document.body.children).filter(
      el =>
        el.className === "awesome-marker-icon-preset awesome-marker" &&
        (el as HTMLElement).style.visibility === "hidden",
    );
    expect(stray.length).toBe(0);
  });
  it("skips the probe div when the document body is unavailable", () => {
    // The probe-div branch guards on document.body (a detached/headless
    // context). With no body, readChassisSprite must return null without
    // touching getComputedStyle — no throw, no span.
    const author = makeAuthorIcon({ bg: "none" });
    const body = document.body;
    Object.defineProperty(document, "body", { value: null, configurable: true });
    try {
      const derived = paintedIconOf(buildMarkerIcon({
        author,
        glyph: "circle",
        markerColor: "#ffcb92",
        markerColorOpacity: 50,
      }));
      const div = derived.createIcon!();
      expect(div.querySelector(".foliplus-marker-chassis")).toBeNull();
    } finally {
      Object.defineProperty(document, "body", { value: body, configurable: true });
    }
  });
  it("defaults an author sprite position to 0 0 when the inline position is empty", () => {
    // The readChassisSprite fallback for a missing backgroundPosition.
    // darkred is NOT cached by earlier tests (readChassisSprite caches per preset
    // name), so this exercises the inline empty-position fallback.
    const author = makeAuthorIcon({ bgPosition: "" });
    const derived = paintedIconOf(buildMarkerIcon({
      author,
      glyph: "circle",
      markerColor: "#a23336",
      markerColorOpacity: 50,
    }));
    const div = derived.createIcon!();
    const span = div.querySelector(".foliplus-marker-chassis") as HTMLElement;
    expect(span).not.toBeNull();
    expect(span.style.backgroundPosition).toBe("0px 0px");
  });
  it("no chassis write adds no span even for a preset-looking hex", () => {
    const author = makeAuthorIcon();
    const derived = paintedIconOf(buildMarkerIcon({
      author,
      glyph: "circle",
    }));
    const div = derived.createIcon!();
    expect(div.querySelector(".foliplus-marker-chassis")).toBeNull();
  });
});

describe("buildMarkerIcon", () => {
  it("derives from the author and swaps only the inner symbol", () => {
    const author = makeAuthorIcon();
    const derived = paintedIconOf(buildMarkerIcon({
      author,
      glyph: "circle",
    }));
    expect(derived).not.toBe(author);
    expect(Object.getPrototypeOf(derived)).toBe(author);
    const div = derived.createIcon!();
    const authorDiv = author.createIcon();
    expect(div.className).toBe(authorDiv.className);
    expect(div.style.backgroundImage).toBe(authorDiv.style.backgroundImage);
    expect(div.style.backgroundPosition).toBe(authorDiv.style.backgroundPosition);
    expect(div.style.width).toBe(authorDiv.style.width);
    expect(div.style.height).toBe(authorDiv.style.height);
    const glyphEl = div.querySelector(".foliplus-marker-glyph") as HTMLElement;
    expect(glyphEl).not.toBeNull();
    expect(glyphEl.className).toContain("fa-solid");
    expect(glyphEl.className).toContain("fa-circle");
    expect(div.innerHTML).not.toContain("fa-map-marker");
    expect(!!derived.createShadow?.()).toBe(!!author.createShadow?.());
  });

  it("returns null when the author chassis cannot be built", () => {
    const author = { ...makeAuthorIcon(), createIcon: vi.fn(() => null) };
    const derived = paintedIconOf(buildMarkerIcon({
      author,
      glyph: "star",
    }));
    expect(derived.createIcon!()).toBeNull();
  });

  it("keeps the shadow absence identical when the author has none", () => {
    const author = makeAuthorIcon({ withShadow: false });
    const derived = paintedIconOf(buildMarkerIcon({
      author,
      glyph: "star",
    }));
    expect(derived.createShadow).toBeUndefined();
  });

  it("returns the author unchanged when it is not a Leaflet icon", () => {
    const author = { html: "raw" };
    expect(buildMarkerIcon({ author, glyph: "circle" })).toBe(author);
  });

  it("carries the author inner <i> class and color into the glyph", () => {
    // The author declares no options.iconColor, so the inner <i> inline color
    // is the fallback and must carry into the glyph.
    const author = makeAuthorIcon({ iconColor: "" });
    author.createIcon = vi.fn(() => {
      const div = document.createElement("div");
      div.className = "awesome-marker";
      div.innerHTML = '<i class="fa icon-white" style="color: rgb(255, 255, 255)"></i>';
      return div;
    });
    const derived = paintedIconOf(
      buildMarkerIcon({
        author,
        glyph: "star",
      }),
    );
    const inner = derived.createIcon!().querySelector("i") as HTMLElement;
    expect(inner.className).toContain("foliplus-marker-glyph");
    expect(inner.className).toContain("icon-white");
    expect(inner.style.color).toBe("rgb(255, 255, 255)");
  });

  it("defaults the glyph color to white when the author has none", () => {
    const author = makeAuthorIcon({ iconColor: "" });
    const derived = paintedIconOf(buildMarkerIcon({
      author,
      glyph: "star",
    }));
    expect(derived.createIcon!().querySelector("i")?.style.color).toBe(
      "rgb(255, 255, 255)",
    );
  });

  it("uses the author iconColor when the inner <i> declares no inline color", () => {
    // The author declares options.iconColor (the glyph-color face on options)
    // with NO inline style on the inner <i>. The derive must read that declared
    // glyph color, not fall through to white — otherwise Reset/derive loses an
    // awesome-markers-only author paint.
    const author = makeAuthorIcon({ iconColor: "red" });
    author.createIcon = vi.fn(() => {
      const div = document.createElement("div");
      div.className = "awesome-marker";
      div.innerHTML = '<i class="fa fa-map-marker"></i>';
      return div;
    });
    const derived = paintedIconOf(buildMarkerIcon({
      author,
      glyph: "star",
    }));
    const inner = derived.createIcon!().querySelector("i") as HTMLElement;
    expect(inner.style.color).toBe("red");
  });

  it("prefers the author inner inline color over the declared iconColor", () => {
    // The inner <i> inline color is the author's actual painted glyph (the
    // same paint the author's createIcon produced) and WINS over a declared
    // options.iconColor — the derive must reproduce the author's real glyph,
    // not an option the author may have set but never painted.
    const author = makeAuthorIcon({ iconColor: "blue" });
    author.createIcon = vi.fn(() => {
      const div = document.createElement("div");
      div.className = "awesome-marker";
      div.innerHTML = '<i class="fa icon-white" style="color: rgb(255, 0, 0)"></i>';
      return div;
    });
    const derived = paintedIconOf(buildMarkerIcon({
      author,
      glyph: "star",
    }));
    const inner = derived.createIcon!().querySelector("i") as HTMLElement;
    expect(inner.style.color).toBe("rgb(255, 0, 0)");
  });

  it("defaults to white and no author paint when the author div has no inner <i>", () => {
    const author = makeAuthorIcon({ iconColor: "" });
    author.createIcon = vi.fn(() => {
      const div = document.createElement("div");
      div.className = "awesome-marker";
      return div;
    });
    const derived = paintedIconOf(buildMarkerIcon({
      author,
      glyph: "star",
    }));
    const inner = derived.createIcon!().querySelector("i") as HTMLElement;
    expect(inner).not.toBeNull();
    expect(inner.className).toContain("foliplus-marker-glyph");
    expect(inner.className).toContain("fa-solid");
    expect(inner.className).not.toContain("fa ");
    expect(inner.style.color).toBe("rgb(255, 255, 255)");
  });

  it("keeps the author icon for a syntactically invalid name (no substitute glyph)", () => {
    // "nope!" is invalid syntax: resolveGlyph returns null, so the author icon
    // stays. (A valid-but-unpainted name is the availability branch's job.)
    const author = makeAuthorIcon();
    expect(buildMarkerIcon({ author, glyph: "nope!" })).toBe(author);
  });
  it("keeps the author icon and warns once when the stylesheet does not paint the glyph", () => {
    // A syntactically valid name the loaded FA CSS does not paint: honest
    // degradation to the author icon, with a single warn per name.
    glyphProbeWindow(window).__glyphProbePainted = false;
    const author = makeAuthorIcon();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(buildMarkerIcon({ author, glyph: "map-location-dot" })).toBe(author);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0][0]).toMatch(
      /^\[markerIcon\] glyph "map-location-dot" is not in the loaded FontAwesome stylesheet/,
    );
    // Second encounter of the same name warns no more (cache + warned set).
    expect(buildMarkerIcon({ author, glyph: "map-location-dot" })).toBe(author);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
    glyphProbeWindow(window).__glyphProbePainted = true;
  });

  it("takes a Leaflet default icon down a dedicated divIcon branch", () => {
    const author = makeDefaultIconAuthor();
    const derived = paintedIconOf(
      buildMarkerIcon({
        author,
        glyph: "map-pin",
      }),
    );
    expect(derived).toBeInstanceOf(leafletOf(window).DivIcon);
    expect(derived.options).toMatchObject({
      className: "foliplus-marker-default",
      iconSize: [25, 41],
      iconAnchor: [12, 41],
    });
    expect(derived.options.html).toContain("foliplus-marker-glyph");
    expect(derived.options.html).toContain("fa-solid");
    expect(derived.options.html).toContain("fa-map-pin");
  });
  it("scales the div-icon box and anchor by a declared icon_size", () => {
    // The author-declared icon pixel size is a WHOLE-ICON scale: the built-in
    // 25x41 box and its [12,41] anchor grow by one factor so the pin tip stays
    // pinned. A declared size that is ignored would render the built-in box.
    const author = makeDefaultIconAuthor();
    const derived = paintedIconOf(buildMarkerIcon({
      author,
      glyph: "map-pin",
      iconSize: 50,
    }));
    expect(derived.options.iconSize).toEqual([50, 82]);
    expect(derived.options.iconAnchor).toEqual([25, 82]);
  });

  it("leaves the built-in box untouched when no icon_size is declared", () => {
    // The pure-additive contract: a layer that declares no icon_size renders
    // at the built-in 25x41 / [12,41], byte-identical to before the channel.
    const author = makeDefaultIconAuthor();
    const derived = paintedIconOf(buildMarkerIcon({
      author,
      glyph: "map-pin",
    }));
    expect(derived.options.iconSize).toEqual([25, 41]);
    expect(derived.options.iconAnchor).toEqual([12, 41]);
  });
  it("is a no-op when the declared icon_size equals the built-in 25", () => {
    // The declared-size boundary: a size equal to the built-in width scales by
    // exactly 1, so the box and anchor round back to the built-in 25x41 /
    // [12,41]. A branch that rescaled unconditionally would drift the anchor
    // (round(12.5) vs floor(12.5)) even at scale 1.
    const author = makeDefaultIconAuthor();
    const derived = paintedIconOf(buildMarkerIcon({
      author,
      glyph: "map-pin",
      iconSize: 25,
    }));
    expect(derived.options.iconSize).toEqual([25, 41]);
    expect(derived.options.iconAnchor).toEqual([12, 41]);
  });

  it("falls back to the built-in box for an invalid icon_size (0 / negative / NaN)", () => {
    // A declared size that cannot scale (0, negative, NaN) degrades to the
    // built-in 25x41 / [12,41] rather than producing a zero or NaN box that
    // would drop the glyph below the point. Deleting the guard in scaleBox
    // makes every one of these produce a degenerate box and turns this red.
    const author = makeDefaultIconAuthor();
    for (const bad of [0, -5, Number.NaN]) {
      const derived = paintedIconOf(buildMarkerIcon({
        author,
        glyph: "map-pin",
        iconSize: bad,
      }));
      expect(derived.options.iconSize, String(bad)).toEqual([25, 41]);
      expect(derived.options.iconAnchor, String(bad)).toEqual([12, 41]);
    }
  });

  it("scales the awesome-markers chassis by one uniform transform (and skips it when invalid)", () => {
    // The sprite path never recomputes background geometry: it scales the WHOLE
    // rendered chassis by one uniform transform on an INNER wrapper, so the
    // sprite stays pixel-identical internally and only the drawn size changes.
    // Leaflet overwrites the OUTER div's transform when it positions the marker
    // after setIcon, so the scale must live on the inner wrapper — the outer
    // box is sized to the scaled iconSize/anchor (the Leaflet-positioned frame).
    // An invalid declared size must leave the chassis untouched (no-op).
    // Deleting the applyDeclaredIconScale call (or its guard) turns both halves
    // of this test red.
    const scaled = paintedIconOf(buildMarkerIcon({
      author: makeAuthorIcon(),
      glyph: "star",
      iconSize: 50,
    }));
    // The fixture author's base is [36,46] / [18,46], so the scale factor is
    // measured from the ACTUAL path's geometry (a hard-coded BASE_WIDTH would
    // mis-scale this sprite path — the defect this test pins).
    const baseW = 36;
    const baseH = 46;
    const scale = 50 / baseW;
    const scaledDiv = scaled.createIcon!() as HTMLElement;
    // The outer box is the Leaflet-positioned frame: sized to the scaled
    // iconSize/anchor (width/height inline, margin by the anchor).
    expect(scaledDiv.style.width).toBe("50px");
    expect(scaledDiv.style.height).toBe("64px");
    // The scale lives on the inner wrapper, anchored at the pin tip.
    const inner = scaledDiv.firstElementChild as HTMLElement;
    expect(inner).toBeTruthy();
    // Dedicated vocabulary class (P3 item 5): CSS/tests find the scale
    // wrapper by class, not by structural outer-to-inner lookup.
    expect(inner.classList.contains("foliplus-marker-scale-wrapper")).toBe(true);
    // jsdom normalizes the origin to "0px 0px" (a browser reads it the same).
    expect(inner.style.transformOrigin).toBe("0px 0px");
    // jsdom normalizes the transform to 5 decimal places; parse the factor
    // and compare approximately (a browser computes the exact ratio).
    const m = /scale\(([-\d.]+)\)/.exec(inner.style.transform);
    expect(m, inner.style.transform).toBeTruthy();
    expect(Number(m![1])).toBeCloseTo(scale, 5);
    expect(inner.style.width).toBe(`${baseW}px`);
    expect(inner.style.height).toBe(`${baseH}px`);

    for (const bad of [0, -5, Number.NaN]) {
      const untouched = paintedIconOf(buildMarkerIcon({
        author: makeAuthorIcon(),
        glyph: "star",
        iconSize: bad,
      }));
      const div = untouched.createIcon!() as HTMLElement;
      // No inner scale wrapper, no scale — the chassis renders author-identical
      // (the glyph <i> is the author's own child, never a scaled wrapper).
      const wrapper = Array.from(div.children).find(
        el => el instanceof HTMLElement && /^scale\(/.test(el.style.transform),
      );
      expect(wrapper, String(bad)).toBeUndefined();
    }
  });
  it("paints the applied glyph under the panel prefix when no author family wins (render path)", () => {
    // The control knob (coerced) reaches the build: the applied glyph renders
    // under the coerced panel family, never the hardcoded fa-solid.
    const author = makeAuthorIcon();
    const derived = paintedIconOf(buildMarkerIcon({
      author,
      glyph: "star",
      prefix: "fa-regular",
    }));
    const inner = derived.createIcon!().querySelector("i") as HTMLElement;
    expect(inner.className).toContain("fa-regular");
    expect(inner.className).toContain("fa-star");
    expect(inner.className).not.toContain("fa-solid");
  });

  it("renders the author family verbatim when the author declares a non-table prefix (render path)", () => {
    // An author who writes prefix="fas" (a real family outside GLYPH_PREFIXES)
    // must be painted as fas — the author intent is not coerced away.
    const author = makeAuthorIcon();
    const derived = paintedIconOf(
      buildMarkerIcon({
        author,
        glyph: "star",
        prefix: "fas",
      }),
    );
    const inner = derived.createIcon!().querySelector("i") as HTMLElement;
    expect(inner.className).toContain("fas");
    expect(inner.className).toContain("fa-star");
    expect(inner.className).not.toContain("fa-solid");
  });
});
it("paints a user color and opacity on the default-icon divIcon branch", () => {
  const author = makeDefaultIconAuthor();
  const derived = paintedIconOf(buildMarkerIcon({
    author,
    glyph: "star",
    color: "#ff0000",
    opacity: 50,
  }));
  expect(derived).toBeInstanceOf(leafletOf(window).DivIcon);
  // The style string carries the composed rgba paint.
  expect(derived.options.html).toContain("color:rgba(255, 0, 0, 0.5)");
});
it("paints a default-icon author white when the user sets no color", () => {
  const author = makeDefaultIconAuthor();
  const derived = paintedIconOf(buildMarkerIcon({
    author,
    glyph: "map-pin",
  }));
  expect(derived).toBeInstanceOf(leafletOf(window).DivIcon);
  // No user color, no opacity — the default-icon branch paints the glyph
  // white (the same default the derive path uses), never an empty style.
  expect(derived.options.html).toContain("color:#fff");
});

it("paints a user color at the user's opacity", () => {
  const author = makeAuthorIcon({ iconColor: "" });
  const derived = paintedIconOf(buildMarkerIcon({
    author,
    glyph: "star",
    color: "#ff0000",
    opacity: 50,
  }));
  expect(derived.createIcon!().querySelector("i")?.style.color).toBe(
    "rgba(255, 0, 0, 0.5)",
  );
});
it("paints a user color opaque by default", () => {
  const author = makeAuthorIcon({ iconColor: "" });
  const derived = paintedIconOf(buildMarkerIcon({
    author,
    glyph: "star",
    color: "#12abef",
  }));
  // jsdom normalizes the inline style color to rgb().
  expect(derived.createIcon!().querySelector("i")?.style.color).toBe(
    "rgb(18, 171, 239)",
  );
});
it("keeps the author's translucent alpha when only the color is re-derived", () => {
  // The author's inner <i> paints rgba(0, 255, 0, 0.4) inline; re-deriving
  // the glyph (no user color/opacity) must carry that alpha, not reset to 1.
  const author = makeAuthorIcon({ iconColor: "" });
  author.createIcon = vi.fn(() => {
    const div = document.createElement("div");
    div.className = "awesome-marker";
    div.innerHTML =
      '<i class="fa fa-map-marker" style="color: rgba(0, 255, 0, 0.4)"></i>';
    return div;
  });
  const derived = paintedIconOf(buildMarkerIcon({ author, glyph: "star" }));
  expect(derived.createIcon!().querySelector("i")?.style.color).toBe(
    "rgba(0, 255, 0, 0.4)",
  );
});
it("paints a user color at opacity 0 as fully transparent", () => {
  const author = makeAuthorIcon({ iconColor: "" });
  const derived = paintedIconOf(buildMarkerIcon({
    author,
    glyph: "star",
    color: "#0000ff",
    opacity: 0,
  }));
  expect(derived.createIcon!().querySelector("i")?.style.color).toBe(
    "rgba(0, 0, 255, 0)",
  );
});

describe("icon replay handlers (setLeafIcon post-build dispatch)", () => {
  it("fires every registered handler after setLeafIcon and supports unregister", () => {
    const leaf = makeMarker();
    const seen: unknown[] = [];
    const handler = (l: unknown) => seen.push(l);
    registerIconReplay(handler);
    // applyIconToLeaves walks a group and calls setLeafIcon per marker.
    applyIconToLeaves(makeMarkerGroup(leaf), "star");
    expect(seen).toContain(leaf);
    unregisterIconReplay(handler);
    const before = seen.length;
    applyIconToLeaves(makeMarkerGroup(leaf), "star");
    expect(seen.length).toBe(before);
  });

  it("a rebuilt element loses the class unless a handler re-applies it (kill-test contract)", () => {
    // The contract the filter-hidden PR pins: after setLeafIcon swaps the
    // element, a registered handler must be able to re-apply the hidden
    // class, because Leaflet's rebuilt element starts classless.
    let iconEl: HTMLElement | null = null;
    const leaf: any = {
      options: {},
      getElement: () => iconEl,
      setIcon: vi.fn((next: unknown) => {
        leaf.options.icon = next;
        iconEl =
          typeof (next as { createIcon?: unknown })?.createIcon === "function"
            ? (next as { createIcon: () => HTMLElement }).createIcon()
            : document.createElement("div");
        return leaf;
      }),
    };
    const rebuilt: HTMLElement[] = [];
    const handler = (l: unknown) => {
      const el = (l as { getElement?: () => HTMLElement }).getElement?.();
      if (el) rebuilt.push(el);
    };
    registerIconReplay(handler);
    applyIconToLeaves(makeMarkerGroup(leaf), "star");
    unregisterIconReplay(handler);
    expect(rebuilt.length).toBe(1);
    // The rebuilt element is a fresh node (not the one setIcon started with)
    // and the handler saw it — so it can re-apply the class there.
    expect(rebuilt[0]).toBe(iconEl);
  });
});

// ── Non-glyph icon sources (task #1181 / P1 slice): a user URL and an
// authorized divIcon className. These render WHOLE icons (not a glyph swap
// inside the author's chassis), so applyIconToLeaves routes them through
// buildUrlIcon / buildDivIconClassIcon and the leaf's setIcon receives a
// different shape than the derive path produces.
