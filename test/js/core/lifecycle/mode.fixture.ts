// test/js/core/lifecycle/mode.fixture.ts — shared mode-service stub factories
// for control suites that mock `#core/lifecycle/mode.js`.
//
// The vi.mock(vi.hoisted()) directives themselves must stay in each test file
// (compile-time directives cannot be registered by a fixture on the caller's
// behalf); these pure factories only build the stub state. Each consumer
// calls one inside its own `vi.hoisted(async () => ...)` and keeps the
// returned spies to drive per-test overrides, exactly as the hand-copied
// stubs did.
import { vi } from "vitest";

/** Minimal surface: only the `guardBlocked` gate, defaulting to unblocked. */
export const createGuardOnlyModeMocks = () => ({
  guardBlocked: vi.fn(() => false),
});

/** Reduced stub: a stable `ensureModes` whose `setMode` is one shared spy. */
export const createStableModeMocks = () => {
  const setMode = vi.fn();
  return {
    guardBlocked: vi.fn(() => false),
    setMode,
    ensureModes: vi.fn(() => ({ setMode })),
    ModeManager: vi.fn(),
  };
};

/**
 * Stateful stub: Map-backed mode state with live spies for `setMode` /
 * `getMode` / `guardBlocked` / `peekMode`, plus a `_reset` that clears the
 * state without touching spy call history. Pass `{ peekMode: true }` for
 * suites whose production path reads `peekMode`.
 */
export const createStatefulModeMocks = (opts: { peekMode?: boolean } = {}) => {
  const states = new Map<string, string | null>();
  const setMode = vi.fn((component: string, mode: string | null) => {
    if (mode === null) states.delete(component);
    else states.set(component, mode);
  });
  const getMode = vi.fn((component: string) => states.get(component) ?? null);
  const guardBlocked = vi.fn(() => false);
  const clear = vi.fn(() => states.clear());
  const ensureModes = vi.fn(() => ({
    setMode,
    getMode,
    isBlocked: vi.fn(() => false),
    clear,
  }));
  const peekMode = vi.fn(
    (_map: unknown, component: string) => states.get(component) ?? null,
  );
  return {
    ensureModes,
    guardBlocked,
    ...(opts.peekMode ? { peekMode } : {}),
    ModeManager: vi.fn(),
    _setMode: setMode,
    _getMode: getMode,
    _reset: (): void => {
      states.clear();
    },
  };
};
