import { afterEach, describe, expect, it, vi } from "vitest";
import { publishDevicePixel } from "#core/leaflet/index.js";

// The custom property is a contract with css/common/tile.css, so the test
// spells it out instead of importing the module's private constant.
const PROPERTY = "--foliplus-device-pixel";

type Listener = () => void;

class FakeMediaQueryList {
  readonly media: string;
  matches = false;
  readonly listeners = new Set<Listener>();

  constructor(media: string) {
    this.media = media;
  }

  addEventListener = (_type: "change", fn: Listener): void => {
    this.listeners.add(fn);
  };

  removeEventListener = (_type: "change", fn: Listener): void => {
    this.listeners.delete(fn);
  };

  /** Simulate the browser reporting that this query's condition now holds. */
  fire(): void {
    this.matches = true;
    for (const fn of [...this.listeners]) fn();
  }
}

/** Install a matchMedia stub that records every armed query. */
const installMatchMedia = () => {
  const queries: FakeMediaQueryList[] = [];
  const matchMedia = vi.fn((media: string) => {
    const query = new FakeMediaQueryList(media);
    queries.push(query);
    return query as unknown as MediaQueryList;
  });
  vi.stubGlobal("matchMedia", matchMedia);
  return { queries, matchMedia };
};

const dprDescriptor = Object.getOwnPropertyDescriptor(window, "devicePixelRatio");

const setDpr = (value: number): void => {
  Object.defineProperty(window, "devicePixelRatio", {
    configurable: true,
    value,
  });
};

const published = (): string =>
  document.documentElement.style.getPropertyValue(PROPERTY);

afterEach(() => {
  vi.unstubAllGlobals();
  if (dprDescriptor) {
    Object.defineProperty(window, "devicePixelRatio", dprDescriptor);
  } else {
    Reflect.deleteProperty(window, "devicePixelRatio");
  }
  document.documentElement.style.removeProperty(PROPERTY);
});

describe("publishDevicePixel", () => {
  it("publishes one device pixel only for a fractional ratio", () => {
    installMatchMedia();
    setDpr(2.2);
    publishDevicePixel();
    expect(published()).toBe(`${1 / 2.2}px`);

    setDpr(1.5);
    publishDevicePixel();
    expect(published()).toBe(`${1 / 1.5}px`);
  });

  it("publishes no clip for an integer ratio", () => {
    // At an integer ratio tile edges land on device-pixel boundaries: there is
    // no blended edge to remove, and a clip would cut an uncovered strip.
    installMatchMedia();
    for (const ratio of [1, 2, 3]) {
      setDpr(ratio);
      publishDevicePixel();
      expect(published()).toBe("0px");
    }
  });

  it("publishes no clip for a non-positive or non-finite ratio", () => {
    installMatchMedia();
    for (const ratio of [0, -2, Number.NaN, Number.POSITIVE_INFINITY]) {
      setDpr(ratio);
      publishDevicePixel();
      expect(published()).toBe("0px");
    }
  });

  it("arms the resolution query for the current ratio", () => {
    const { matchMedia } = installMatchMedia();
    setDpr(2);
    publishDevicePixel();
    expect(matchMedia).toHaveBeenCalledWith("(resolution: 2dppx)");
  });

  it("writes to an explicit root element instead of the documentElement", () => {
    installMatchMedia();
    setDpr(2.2);
    const root = document.createElement("div");
    publishDevicePixel(root);
    expect(root.style.getPropertyValue(PROPERTY)).toBe(`${1 / 2.2}px`);
    expect(published()).toBe("");
  });

  it("re-publishes and re-arms after a ratio change", () => {
    const { queries } = installMatchMedia();
    setDpr(2.2);
    const release = publishDevicePixel();
    expect(queries).toHaveLength(1);

    setDpr(2);
    queries[0].fire();

    expect(published()).toBe("0px");
    expect(queries).toHaveLength(2);
    expect(queries[1].media).toBe("(resolution: 2dppx)");
    // The fired query no longer matches the new ratio; its listener is gone.
    expect(queries[0].listeners.size).toBe(0);

    // Release after a re-arm still detaches the current query, not the first.
    release();
    expect(queries[1].listeners.size).toBe(0);
    expect(published()).toBe("");
  });

  it("release removes the property and stops listening, idempotently", () => {
    const { queries } = installMatchMedia();
    setDpr(2.2);
    const release = publishDevicePixel();
    expect(queries[0].listeners.size).toBe(1);

    release();

    expect(published()).toBe("");
    expect(queries[0].listeners.size).toBe(0);
    queries[0].fire();
    expect(published()).toBe("");

    expect(() => release()).not.toThrow();
    expect(queries).toHaveLength(1);
  });
});
