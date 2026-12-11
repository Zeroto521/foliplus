// floating.ts — the shared floating-layer lifecycle primitive.
//
// The primitive owns the mount/re-pin/re-seat/wheel mechanics; the consumer
// owns the coordinate algorithm (`position`). These tests pin the lifecycle
// invariants the listbox engine and the search panel rely on. The covering
// surface itself is resolved by platform/fullscreen (`fullscreenSurface`),
// which `hostFor` defers to when the caller passes no explicit surface.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountFloating } from "#platform/floating.js";

describe("mountFloating", () => {
  let surfaceChange: (() => void) | null;
  let host: HTMLElement;

  beforeEach(() => {
    surfaceChange = null;
    host = document.createElement("div");
    document.body.appendChild(host);
  });

  afterEach(() => {
    host.remove();
  });

  const surface = {
    resolveHost: () => host,
    onSurfaceChange: (cb: () => void) => {
      surfaceChange = cb;
      return () => {
        surfaceChange = null;
      };
    },
  };

  it("mounts the root on the host and re-pins on a window resize", () => {
    const root = document.createElement("div");
    const position = vi.fn();
    const floating = mountFloating({ root, anchor: host, position, surface });
    expect(root.parentElement).toBe(host);
    window.dispatchEvent(new Event("resize"));
    expect(position).toHaveBeenCalledTimes(1);
    floating.release();
  });

  it("does not re-pin on a scroll that starts inside the root", () => {
    const root = document.createElement("div");
    const inner = document.createElement("div");
    root.appendChild(inner);
    document.body.appendChild(root);
    const position = vi.fn();
    const floating = mountFloating({ root, anchor: host, position, surface });
    // A scroll inside the root is the root's own overflow — it must not re-pin.
    inner.dispatchEvent(new Event("scroll", { bubbles: true }));
    expect(position).not.toHaveBeenCalled();
    floating.release();
    root.remove();
  });

  it("re-seats on the new host when the surface changes", () => {
    const root = document.createElement("div");
    const position = vi.fn();
    const nextHost = document.createElement("div");
    document.body.appendChild(nextHost);
    const floating = mountFloating({ root, anchor: host, position, surface });
    expect(root.parentElement).toBe(host);
    host = nextHost;
    surfaceChange?.();
    expect(root.parentElement).toBe(nextHost);
    expect(position).toHaveBeenCalled();
    floating.release();
    nextHost.remove();
  });

  it("release is idempotent and detaches the re-pin listeners", () => {
    const root = document.createElement("div");
    const position = vi.fn();
    const floating = mountFloating({ root, anchor: host, position, surface });
    floating.release();
    floating.release();
    expect(() => floating.release()).not.toThrow();
    // After release a resize must not re-pin.
    window.dispatchEvent(new Event("resize"));
    expect(position).not.toHaveBeenCalled();
  });

  it("releases the portal root even when one cleanup throws", () => {
    const root = document.createElement("div");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      // One teardown step that throws: a scroll target whose removal fails.
      const badTarget = document.createElement("div");
      (badTarget as { removeEventListener: unknown }).removeEventListener = vi.fn(
        () => {
          throw new Error("cleanup boom");
        },
      );
      const releasePortalRoot = vi.fn();
      const floating = mountFloating({
        root,
        anchor: host,
        position: vi.fn(),
        surface,
        scrollTargets: [badTarget],
        registerPortalRoot: () => releasePortalRoot,
      });
      // No assertion wrapper: a throwing release fails the test by itself, and
      // the portal root must still be released after the failing step.
      floating.release();
      expect(releasePortalRoot).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });
});
