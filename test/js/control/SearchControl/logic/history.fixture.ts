// test/js/control/SearchControl/logic/history.fixture.ts
// Shared context for the SearchControl logic tests: the single ctrl stub
// every suite spreads into its own fixture, plus the per-file request-clock
// reset the whole original suite relied on. The stub's warn is a silent
// vi.fn() — a test that asserts on a warning injects its own spy through
// the fixture override instead of forwarding to the real console.
import { asDouble } from "#test/fixture.js";
import { vi } from "vitest";
import { markRequest, resolveProvider } from "#core/geocode/index.js";
import type { SearchControlContext } from "#control/SearchControl/logic/util.js";

/** Clear the resolved provider's request clock so a prior test's suggestion
 *  request cannot throttle this one (shared module state). */
export const resetRequestClock = (): void => {
  markRequest(resolveProvider().id, 0);
};

/** Control context for logic functions that receive ctrl. */
export const ctx = (): SearchControlContext =>
  asDouble<SearchControlContext>({
    config: { name: "SearchControl", localeCode: "en", zoom: 16 },
    translate: (k: string) => `SearchControl.${k}`,
    _: (k: string) => k,
    log: {
      msg: (m: string) => m,
      warn: vi.fn(),
      error: vi.fn(),
    },
    _map: window.map,
  });
