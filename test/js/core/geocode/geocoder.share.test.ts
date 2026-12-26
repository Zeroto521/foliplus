import * as RealLeaflet from "leaflet";
// test/js/core/geocode/geocoder.share.test.ts - one page-level runtime across maps.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  geocode,
  lastRequestAt,
  resolveProvider,
  reverseGeocode,
} from "#core/geocode/index.js";
import type { ProviderConfig } from "#foliplus/config-schema.js";

// Genuine WGS84 (EPSG:3857) maps: toWgs84 passes coordinates through
// unchanged. The id is carried on the container element the map bound to.
const liveContainers: HTMLElement[] = [];
const mapOf = (id: string): RealLeaflet.Map => {
  const el = document.createElement("div");
  el.id = id;
  Object.defineProperties(el, {
    clientWidth: { value: 800, configurable: true },
    clientHeight: { value: 600, configurable: true },
  });
  el.getBoundingClientRect = () =>
    ({
      width: 800,
      height: 600,
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 800,
      bottom: 600,
      toJSON: () => ({}),
    }) as DOMRect;
  document.body.appendChild(el);
  liveContainers.push(el);
  return RealLeaflet.map(el, {
    zoomAnimation: false,
    fadeAnimation: false,
    markerZoomAnimation: false,
  }).setView([0, 0], 2);
};
afterEach(() => {
  for (const el of liveContainers.splice(0)) el.remove();
});

const mapA = mapOf("a");
const mapB = mapOf("b");

const jsonResponse = (data: unknown) =>
  ({ ok: true, status: 200, json: () => Promise.resolve(data) }) as Response;

beforeEach(() => {
  vi.restoreAllMocks();
  globalThis.fetch = vi.fn();
  (window as Window & { foliplus?: unknown }).foliplus = { localeTables: { en: {} } };
});

describe("page-level geocode runtime", () => {
  it("serves a second map from the first map's cache", async () => {
    // One shared cache is the decided contract (option A): the second map on
    // the page must not pay for the same upstream request.
    vi.mocked(globalThis.fetch).mockResolvedValue(
      jsonResponse({ display_name: "Shared,City" }),
    );
    const a = await reverseGeocode(mapA, 111.11, 31.11, "en");
    const b = await reverseGeocode(mapB, 111.11, 31.11, "en");
    expect(a).toBe("Shared,City");
    expect(b).toBe("Shared,City");
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it("buckets by provider identity, so two providers do not share", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue(
      jsonResponse([{ lat: "1", lon: "2", display_name: "X" }]),
    );
    await geocode(mapA, "Provider Bucket Address", "en", "photon");
    await geocode(mapA, "Provider Bucket Address", "en", "pelias");
    // Two identities, two requests, two recorded clocks.
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    expect(lastRequestAt(resolveProvider("photon").id)).toBeGreaterThan(0);
    expect(lastRequestAt(resolveProvider("pelias").id)).toBeGreaterThan(0);
  });

  it("does not cache a failure", async () => {
    vi.mocked(globalThis.fetch).mockRejectedValue(new Error("network"));
    const fast: ProviderConfig = {
      id: "fast-fail",
      throttle_ms: 0,
      base_url: "https://fail.example",
      search: { url: "/search?q={q}" },
    };
    const first = await geocode(mapA, "Failing Address", "en", fast);
    const second = await geocode(mapA, "Failing Address", "en", fast);
    expect(first).toBeNull();
    expect(second).toBeNull();
    // A cached failure would answer the second call without a request.
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });

  it("warns once when a provider spec cannot resolve, and still falls back", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.mocked(globalThis.fetch).mockResolvedValue(
      jsonResponse([{ lat: "1", lon: "2", display_name: "Fallback" }]),
    );
    const result = await geocode(mapA, "Fallback Address", "en", "no-such-provider");
    expect(result).not.toBeNull();
    // The CRS path may warn independently (gcoord in this environment), so
    // count only the provider-fallback line.
    const providerWarns = warn.mock.calls.filter(call =>
      String(call[0]).includes("geocode provider"),
    );
    expect(providerWarns).toHaveLength(1);
    expect(String(providerWarns[0][0])).toContain("no-such-provider");
    // A second failing call with the same spec must not warn again: the
    // dedupe, not just the first call, is the contract.
    await geocode(mapA, "Fallback Address 2", "en", "no-such-provider");
    expect(
      warn.mock.calls.filter(call => String(call[0]).includes("geocode provider")),
    ).toHaveLength(1);
    // Falling back is not a failure of the search: the default provider answers.
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });

  it("survives a cyclic provider spec while warning", async () => {
    // JSON.stringify throws on a cycle; the fallback path must not turn that
    // into a second failure.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.mocked(globalThis.fetch).mockResolvedValue(
      jsonResponse([{ lat: "1", lon: "2", display_name: "Fallback" }]),
    );
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const result = await geocode(mapA, "Cyclic Address", "en", cyclic as never);
    expect(result).not.toBeNull();
    const providerWarns = warn.mock.calls.filter(call =>
      String(call[0]).includes("geocode provider"),
    );
    expect(providerWarns).toHaveLength(1);
    expect(String(providerWarns[0][0])).toContain("[object Object]");
  });
});
