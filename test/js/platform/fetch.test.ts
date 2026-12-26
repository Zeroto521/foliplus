import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GEOCODE_TIMEOUT_MS, fetchWithTimeout } from "#platform/fetch.js";

const jsonResponse = (data: unknown) =>
  ({ json: () => Promise.resolve(data) }) as Response;

/**
 * A mock fetch that stays pending until the composed signal aborts it.
 * Used by timeout-abort and caller-signal-abort tests so the abort fires
 * before any synchronous resolution.
 */
const pendingFetch = vi.fn(
  async (_input: string | URL | Request, _opts?: RequestInit) => {
    return new Promise<Response>((resolve, reject) => {
      if (_opts?.signal?.aborted) {
        reject(new DOMException("aborted", "AbortError"));
        return;
      }
      _opts?.signal?.addEventListener("abort", () => {
        reject(new DOMException("aborted", "AbortError"));
      });
      void resolve;
    });
  },
);

const mockFetch = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.restoreAllMocks();
  mockFetch.mockReset();
  globalThis.fetch = mockFetch;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("fetchWithTimeout", () => {
  it("exports GEOCODE_TIMEOUT_MS as a numeric default", () => {
    expect(GEOCODE_TIMEOUT_MS).toBe(10_000);
    expect(typeof GEOCODE_TIMEOUT_MS).toBe("number");
  });

  it("passes through success responses and applies cache: force-cache", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ ok: true }));
    await fetchWithTimeout("https://example.com/api");

    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(globalThis.fetch).toHaveBeenCalledWith(
      "https://example.com/api",
      expect.objectContaining({
        cache: "force-cache",
      }),
    );
  });

  it("sets HTTP cache headers on every request", async () => {
    mockFetch.mockResolvedValue(jsonResponse({}));
    await fetchWithTimeout("https://example.com/api");

    const call = mockFetch.mock.calls[0];
    const headers = (call[1] as RequestInit).headers as Record<string, string>;
    expect(headers["Cache-Control"]).toBe("max-age=86400");
    expect(typeof headers["Expires"]).toBe("string");
    expect(headers["Expires"]).toMatch(/GMT$/);
  });

  it("merges caller headers (caller values override defaults)", async () => {
    mockFetch.mockResolvedValue(jsonResponse({}));
    await fetchWithTimeout("https://example.com/api", {
      headers: { Authorization: "Bearer token" },
    });

    const headers = (mockFetch.mock.calls[0][1] as RequestInit).headers as Record<
      string,
      string
    >;
    expect(headers["Cache-Control"]).toBe("max-age=86400");
    expect(headers["Authorization"]).toBe("Bearer token");
  });

  it("aborts the request when the timeout elapses", async () => {
    vi.useFakeTimers();
    mockFetch.mockImplementation(pendingFetch);

    const promise = fetchWithTimeout("https://example.com/api", {
      timeoutMs: 50,
    });
    // Advance fake timers past the 50ms timeout so onTimeout fires.
    vi.advanceTimersByTime(51);
    vi.runOnlyPendingTimers();

    await expect(promise).rejects.toMatchObject({ name: "AbortError" });
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it("cancels the timeout when the request resolves in time", async () => {
    vi.useFakeTimers();
    mockFetch.mockResolvedValue(jsonResponse({ value: 1 }));

    await fetchWithTimeout("https://example.com/api", { timeoutMs: 10_000 });
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(10_001);
    vi.runOnlyPendingTimers();
  });

  it("aborts via a caller-supplied AbortSignal", async () => {
    vi.useFakeTimers();
    mockFetch.mockImplementation(pendingFetch);

    const ac = new AbortController();
    const promise = fetchWithTimeout("https://example.com/api", {
      signal: ac.signal,
      timeoutMs: 10_000,
    });
    ac.abort(new DOMException("user cancel", "AbortError"));
    await expect(promise).rejects.toMatchObject({ name: "AbortError" });
  });

  it("aborts via a pre-aborted caller signal", async () => {
    vi.useFakeTimers();
    mockFetch.mockImplementation(pendingFetch);

    const ac = new AbortController();
    ac.abort();
    await expect(
      fetchWithTimeout("https://example.com/api", {
        signal: ac.signal,
        timeoutMs: 10_000,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("skips the timeout wrapper when timeoutMs is 0", async () => {
    mockFetch.mockResolvedValue(jsonResponse({}));

    await fetchWithTimeout("https://example.com/api", { timeoutMs: 0 });

    const call = mockFetch.mock.calls[0];
    const opts = call[1] as RequestInit;
    expect(opts.signal).toBeUndefined();
  });

  it("passes through caller timeoutMs override", async () => {
    mockFetch.mockResolvedValue(jsonResponse({}));
    await fetchWithTimeout("https://example.com/api", { timeoutMs: 3000 });

    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it("preserves other RequestInit options (method, body)", async () => {
    mockFetch.mockResolvedValue(jsonResponse({}));
    await fetchWithTimeout("https://example.com/api", {
      method: "POST",
      body: "hello",
    });

    expect(globalThis.fetch).toHaveBeenCalledWith(
      "https://example.com/api",
      expect.objectContaining({
        method: "POST",
        body: "hello",
        cache: "force-cache",
      }),
    );
  });

  // --- settle cleanup (gate 1: must be RED before the fix) -----------------

  it("clears the timeout timer and removes the parent abort listener after a normal resolve", async () => {
    vi.useFakeTimers();
    const ac = new AbortController();
    const addSpy = vi.spyOn(ac.signal, "addEventListener");
    const removeSpy = vi.spyOn(ac.signal, "removeEventListener");

    mockFetch.mockResolvedValue(jsonResponse({ ok: true }));

    await fetchWithTimeout("https://example.com/api", {
      signal: ac.signal,
      timeoutMs: 10_000,
    });

    // The 10s setTimeout must be cleared so it cannot fire after the fetch
    // already settled. Before the fix, cleanup() only ran inside the two
    // abort callbacks, so on a normal resolve the handle stayed pending.
    expect(vi.getTimerCount()).toBe(0);

    // The parent's "abort" listener must be removed so the parent signal is
    // not kept alive by our (now-stale) listener.
    const addedAbort = addSpy.mock.calls.filter(c => c[0] === "abort");
    expect(addedAbort).toHaveLength(1);
    expect(removeSpy).toHaveBeenCalledWith("abort", addedAbort[0][1]);
  });

  // --- protection gates (must stay GREEN after the fix) --------------------

  it("propagates the parent signal's reason on parent-abort", async () => {
    vi.useFakeTimers();
    // Unlike `pendingFetch` above, this mock rejects with the composed
    // signal's own reason rather than a hard-coded DOMException, so the
    // assertion below actually verifies parent-reason propagation.
    const reasonFetch = vi.fn(
      async (_input: string | URL | Request, rOpts?: RequestInit) => {
        return new Promise<Response>((resolve, reject) => {
          if (rOpts?.signal?.aborted) {
            reject(rOpts.signal.reason);
            return;
          }
          rOpts?.signal?.addEventListener("abort", () => {
            reject(rOpts.signal!.reason);
          });
          void resolve;
        });
      },
    );
    mockFetch.mockImplementation(reasonFetch);

    const ac = new AbortController();
    const parentReason = new DOMException("user cancel", "AbortError");
    const promise = fetchWithTimeout("https://example.com/api", {
      signal: ac.signal,
      timeoutMs: 10_000,
    });
    ac.abort(parentReason);

    await expect(promise).rejects.toBe(parentReason);
  });
});
