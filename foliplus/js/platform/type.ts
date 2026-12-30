// platform/type — shared platform-layer type definitions.
type LogFn = (message: string, ...args: unknown[]) => void;

/**
 * A logger with a namespaced prefix.
 *
 * The name is fixed when the logger was created from a string, or resolved on
 * every output when it was created from a thunk (`createLogger(() => CONFIG.name)`)
 * — the prefix always reflects the current value at delivery time.
 *
 * `warn` / `error` write to the console with `[<name>] `.
 * `msg` returns the same shape for a `throw new Error(...)` — it never calls
 * console. Call sites keep an explicit `throw new` so the control-flow break
 * stays visible.
 */
interface Logger {
  warn: LogFn;
  error: LogFn;
  /** Diagnostics below the user's attention — a normal-path no-op worth
   *  knowing about when tracing why a panel did not update. */
  debug: LogFn;
  msg: (message: string) => string;
}

type Debounced = ((...args: unknown[]) => void) & {
  cancel: () => void;
  flush: () => void;
};

interface FinalizeFailure {
  readonly name: string;
  readonly error: unknown;
}

interface FinalizeResult {
  /** Every failure in execution order, paired with its step name. */
  readonly failures: readonly FinalizeFailure[];
  /**
   * Raise the first failure, or return when every step succeeded. Callers that
   * owe a commit (persistence, an announcement) call this AFTER it has landed.
   */
  throwIfFailed(): void;
}

type FinalizeStep = readonly [name: string, run: () => void];

interface Floating {
  /** Re-pin in place (re-run the coordinate algorithm). */
  repin: () => void;
  /** Idempotent teardown: detach listeners, release the portal root. */
  dispose: () => void;
}

type LocaleTables = Record<string, Record<string, string>>;

/** A minimal structural view of a Leaflet map: only the container id is needed
 *  to scope a storage key. Callers pass their `map` (or a fake in tests); no
 *  helper touches the map beyond `getContainer().id`. */
type MapLike = { getContainer: () => { id: string } };

type RafLoop = {
  start(key?: string): void;
  stop(): void;
};

/**
 * A set of timers with one owner: every timer has a name, and `dispose`
 * releases the whole set. See platform/timer.
 */
interface Timers {
  /** True once `dispose` ran; scheduling after it is dropped. */
  readonly isDisposed: boolean;
  /** Schedule `fn` once after `ms`; replaces a live timer of the same name. */
  timeout(name: string, fn: () => void, ms: number): void;
  /** Schedule `fn` every `ms`; replaces a live timer of the same name. */
  interval(name: string, fn: () => void, ms: number): void;
  /** Run `fn` on the next animation frame; replaces a live timer of that name. */
  raf(name: string, fn: (time: number) => void): void;
  /** Cancel the named timer and leave the rest live. No-op when not scheduled. */
  clear(name: string): void;
  /** Names of the timers still scheduled; a one-shot leaves when it fires. */
  names(): string[];
  /** Cancel every timer and refuse later scheduling. Idempotent. */
  dispose(): void;
}

export type {
  Debounced,
  FinalizeFailure,
  FinalizeResult,
  FinalizeStep,
  Floating,
  LocaleTables,
  Logger,
  MapLike,
  RafLoop,
  Timers,
};
