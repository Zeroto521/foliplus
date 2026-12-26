// test/js/control/SearchControl/logic/search.url.test.ts - suggestion URL
// resolution for custom providers: relative endpoints resolve against the page
// URL, and a provider that cannot build a URL degrades through the existing
// suggestion-failure path instead of throwing out of the debounced callback.
import { flushMacrotask } from "#test/helper/flush.js";
import { ctx } from "./history.fixture.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { markRequest, resolveProvider } from "#core/geocode/index.js";
import { Cache } from "#platform/cache.js";
import { createTimers } from "#platform/timer.js";
import { MODE } from "#control/SearchControl/const.js";
import { fetchSuggestions } from "#control/SearchControl/logic/search.js";
import type { SearchControlCtx } from "#control/SearchControl/logic/util.js";

beforeEach(() => {
  // Reset the default identity's request clock so a prior test never throttles.
  markRequest(resolveProvider().id, 0);
});

const makeFixture = <E extends Partial<SearchControlCtx>>(
  extra: E = {} as E,
): SearchControlCtx & E =>
  ({
    ...ctx(),
    mode: MODE.ADDR,
    cachedSuggestions: new Cache<string, object>(50),
    panelWrap: null,
    timers: createTimers(),
    selectedIdx: -1,
    lastSuggestFetch: 0,
    suggestSeq: 0,
    suggestAbortController: null,
    ctrl: {
      getBoundingClientRect: () => ({ left: 0, bottom: 50, width: 100 }),
    },
    inp: { value: "abc" },
    ...extra,
  }) as SearchControlCtx & E;

/** A panel already in the document, so a removal is observable. */
const attachedPanel = () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  return el;
};

describe("fetchSuggestions provider URL", () => {
  it("resolves a relative suggest URL against the page URL", async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve([]) }),
    ) as unknown as typeof fetch;
    const ctrl = makeFixture({
      config: {
        ...ctx().config,
        provider: {
          id: "relative-suggest",
          suggest: { url: "/suggest?q={q}", params: { format: "json" } },
        },
      },
    });

    fetchSuggestions(ctrl, "abc");
    await flushMacrotask();

    const [url] = vi.mocked(globalThis.fetch).mock.calls[0];
    expect(url).toBe(
      new URL("/suggest?q=abc&format=json", window.location.href).toString(),
    );
  });

  it("does not fetch the current page when the suggest URL is missing", async () => {
    const warn = vi.fn();
    globalThis.fetch = vi.fn() as unknown as typeof fetch;
    const el = attachedPanel();
    const ctrl = makeFixture({
      panelWrap: el,
      config: { ...ctx().config, provider: { id: "no-suggest" } },
      log: { ...ctx().log, warn },
    });

    fetchSuggestions(ctrl, "abc");
    await flushMacrotask();

    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(ctrl.panelWrap).toBeNull();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("suggestion fetch failed"),
      expect.anything(),
    );
  });

  it("degrades instead of throwing when the suggest URL cannot be parsed", async () => {
    const warn = vi.fn();
    globalThis.fetch = vi.fn() as unknown as typeof fetch;
    const el = attachedPanel();
    const ctrl = makeFixture({
      panelWrap: el,
      config: {
        ...ctx().config,
        provider: {
          id: "broken-suggest",
          suggest: { url: "http://[", params: { a: "1" } },
        },
      },
      log: { ...ctx().log, warn },
    });

    fetchSuggestions(ctrl, "abc");
    await flushMacrotask();

    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(ctrl.panelWrap).toBeNull();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("suggestion fetch failed"),
      expect.anything(),
    );
  });

  it("reports a throwing provider through the suggestion-failure path", async () => {
    const warn = vi.fn();
    globalThis.fetch = vi.fn() as unknown as typeof fetch;
    const el = attachedPanel();
    // A built-in provider with an unparsable base_url still throws inside its
    // URL builder; the guarded construction must hand that to the chain.
    const ctrl = makeFixture({
      panelWrap: el,
      config: {
        ...ctx().config,
        provider: "nominatim",
        provider_config: { id: "nominatim", base_url: "not a url" },
      },
      log: { ...ctx().log, warn },
    });

    fetchSuggestions(ctrl, "abc");
    await flushMacrotask();

    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(ctrl.panelWrap).toBeNull();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("suggestion fetch failed"),
      expect.anything(),
    );
  });
});
