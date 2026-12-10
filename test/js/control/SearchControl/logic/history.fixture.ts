// test/js/control/SearchControl/logic/history.fixture.ts
// Shared context for the history aspect tests: the control stub and the
// per-file request-clock reset the whole original suite relied on.
import { vi } from "vitest";
import { markRequest, resolveProvider } from "#core/geocode/index.js";
import type { SearchControlCtx } from "#control/SearchControl/logic/util.js";

/** Clear the resolved provider's request clock so a prior test's suggestion
 *  request cannot throttle this one (shared module state). */
export const resetRequestClock = (): void => {
  markRequest(resolveProvider().id, 0);
};

/** Control context for logic functions that receive ctrl. */
export const ctx = (): SearchControlCtx =>
  ({
    config: { name: "SearchControl", locale_code: "en", zoom: 16 },
    T: (k: string) => `SearchControl.${k}`,
    _: (k: string) => k,
    log: {
      msg: (m: string) => m,
      warn: (...args: unknown[]) =>
        console.warn(`[SearchControl] ${args[0]}`, ...args.slice(1)),
      error: vi.fn(),
    },
    _map: window.map,
  }) as unknown as SearchControlCtx;
