// core/overlay/hint — per-map toast system.
// Each map gets its own HintManager instance (via ensureHint), attached to
// `map.foliplus.hint` as `{ set, clear, registerIcon }`. No global state leaks
// to `window.foliplus`.
//
// Ownership is explicit on both axes: one Map owns the icon markup every
// manager reads, and one per-map mount record owns the manager together with
// the exact unload handler that retires it. A manager destroyed directly is a
// terminal state (`set`/`clear` no-op), and an unload handler from an earlier
// generation can no longer unmount or stub the manager that replaced it.
import { parseSVG } from "../sanitize.js";
import { HINT_CLASS } from "./hintClassName.js";
import { mountMapApi, unmountMapApi } from "#core/mapApi.js";
import { cssVar } from "#platform/cssvar.js";
import { dom } from "#platform/dom.js";
import { type FinalizeStep, finalize } from "#platform/finalize.js";
import { fullscreenSurface, onFullscreenSurfaceChange } from "#platform/fullscreen.js";
import { ICON_LOADING } from "#platform/icon.js";
import { createLogger } from "#platform/log.js";
import { createTimers } from "#platform/timer.js";
import type { Timers } from "#platform/type.js";

const log = createLogger("Hint");

const BASE = { BOTTOM: 20, STACK_GAP: 40 };
const CLASS = HINT_CLASS.SHELL;
const DEFAULT_HINT_Z_INDEX = 10000;

/** Hint z-index base, read once from the --foliplus-z-index-hint token (fallback 10000). */
let hintZIndex: number | null = null;
const zIndexBase = (): number => {
  hintZIndex ??=
    Number(
      cssVar(
        document.documentElement,
        "--foliplus-z-index-hint",
        String(DEFAULT_HINT_Z_INDEX),
      ),
    ) || DEFAULT_HINT_Z_INDEX;
  return hintZIndex;
};

/** Make a non-body target a positioned ancestor so absolutely-positioned hints
 *  anchor to it (the default body/fullscreen root is already positioned). */
const anchorRelative = (target: HTMLElement): void => {
  if (target === document.body || target === document.documentElement) return;
  const cs = window.getComputedStyle(target);
  if (cs.position === "static") target.style.position = "relative";
};

/** Hint duration constants (shared by components and the toast system). */
const HINT_DURATION = { SHORT: 1200, MEDIUM: 2500, LONG: 4000, PERSIST: 0 };
/** Non-negative finite duration gate for the hint action input. Kept local so
 *  the overlay cluster does not import value and close a core cluster cycle. */
const isNonNegativeFinite = (value: number): boolean =>
  Number.isFinite(value) && value >= 0;

interface HintEntry {
  element: HTMLElement;
  /** The text the entry currently paints. This — together with `icon` — is the
   *  dedupe source: a caller that pushes its state every apply re-sends the
   *  same pair and must not rebuild the DOM or restart the timer. */
  text: string;
  /** The icon markup the entry currently paints ("" = no icon). */
  icon: string;
  /** The auto-dismiss delay this entry was last set with (0 = persist).
   *  Stored so an identical push with a different duration realigns the timer
   *  instead of being treated as a no-op. */
  duration: number;
}

/** The timer name an entry owns: the store key names the hint, so a leak report
 *  reads `hint:<key>|<slot>` and the teardown can release one hint's timer
 *  without touching the others. */
const timerName = (storeKey: string): string => `hint:${storeKey}`;

/** Icon choice for {@link HintManager.set}. Omitted = the key's registered
 *  icon; `"loading"` = the built-in spinner; another string = that registry
 *  key's icon; `null` = no icon. */
type HintIcon = "loading" | string | null;

interface HintOptions {
  /** Auto-dismiss delay in ms (see HINT_DURATION); 0 keeps the hint until it is
   *  cleared. Defaults to HINT_DURATION.MEDIUM. */
  duration?: number;
  /** Icon override; see {@link HintIcon}. */
  icon?: HintIcon;
}

/** The per-map public hint API, attached as `map.foliplus.hint`.
 *
 *  Two members, one registry: `set`/clear` address a (key, slot) pair in the
 *  manager's own `hintMap` — there is no second store to keep in sync, and a
 *  caller that re-applies its state every frame is a no-op instead of a DOM
 *  rebuild (see {@link HintManager.set}). */
interface HintAPI {
  /** Set the hint in one slot; identical text + icon is a no-op. */
  set: (key: string, slot: string, text: string, opts?: HintOptions) => void;
  /** Clear one slot, or every slot of the key when `slot` is omitted. */
  clear: (key: string, slot?: string) => void;
  /** Register an SVG icon for a hint key (sanitised; propagates to live maps). */
  registerIcon: (key: string, iconSvg: string) => void;
}

// Module-level icon registry seeded by createControlEnv. It is the single
// owner of icon markup: a manager reads it while painting a hint, so an icon
// registered before or after a manager exists reaches it without a per-manager
// copy and without a fan-out over live instances. A Map because the key is
// external input: `__proto__`/`constructor` are ordinary keys here, not
// prototype holes a plain object would expose on write or read.
const hintIconRegistry = new Map<string, string>();

/** Register an SVG icon for a hint type. Icons may be registered AFTER a
 *  manager was created (a later control's createControlEnv): managers read the
 *  registry lazily, so there is no re-seeding step to forget.
 *
 *  This is a public runtime API — a plugin author reaches it through
 *  `map.foliplus.hint.registerIcon(key, svg)` (hint.ts ensureHint), and the
 *  value lands in an innerHTML sink on every hint that carries this key. Clean
 *  it on the way in so no caller can bypass the allowlist. */
const registerHintIcon = (key: string, iconSvg: string) => {
  hintIconRegistry.set(key, parseSVG(iconSvg));
};

/** One map's hint ownership: the live manager and the exact `unload` handler
 *  that retires it. The WeakMap keeps a dropped map collectable; storing the
 *  handler lets teardown unbind it (no accumulation) and lets a stale
 *  generation recognise that it no longer owns the map before touching the
 *  API or the manager that replaced it. */
interface HintMount {
  readonly mgr: HintManager;
  readonly unload: () => void;
}

const instances = new WeakMap<L.Map, HintMount>();

class HintManager {
  hintMap: Map<string, HintEntry>;
  /** Terminal-state flag: once `destroy` ran, no write may grow the DOM again
   *  and a second destroy is a no-op. */
  private destroyed = false;
  /** The map container this manager belongs to — scopes surface resolution so
   *  hints never land in a sibling map's pseudo container. Null when the
   *  manager is constructed directly (tests, page-level use). */
  private readonly surfaceScope: HTMLElement | null;
  private readonly detachSurface: () => void;
  /** Every auto-dismiss timer this manager owns. `destroy` releases the set in
   *  one call instead of walking the entries and clearing each one. */
  private readonly timers: Timers;

  constructor(surfaceScope: HTMLElement | null = null) {
    this.hintMap = new Map();
    this.timers = createTimers();
    this.surfaceScope = surfaceScope;
    // When a covering surface activates (native fullscreen or pseudo-fullscreen,
    // see platform/fullscreen.ts), only that surface's subtree is visible — hints
    // appended to document.body would be buried under the opaque map. Move
    // them onto the surface (and back again on exit). Pseudo mode changes a
    // class and fires no DOM event, so this subscribes to the shared surface
    // announcement rather than the native event: a hint that already exists
    // when fullscreen starts must re-seat immediately, not wait for the next
    // showHint. Standard API only — the webkit prefix is dropped (see
    // FullscreenControl/api.ts).
    this.detachSurface = onFullscreenSurfaceChange(() => this.reattachHints());
  }

  /** True once {@link destroy} reached its terminal state. The per-map mount
   *  uses it to tell a live manager from one a public-class caller destroyed. */
  get isDestroyed(): boolean {
    return this.destroyed;
  }

  /** Resolve the host for this manager's overlays. Scoped to the map
   *  container when one was supplied. */
  private surface(): HTMLElement {
    return fullscreenSurface(this.surfaceScope);
  }

  private reattachHints() {
    const target = this.surface();
    let moved = false;
    for (const entry of this.hintMap.values()) {
      // Disconnected elements are stale (removed externally), not stranded on
      // an exited surface — re-attaching those would resurrect dead hints.
      if (!entry.element?.isConnected) continue;
      if (entry.element.parentElement !== target) {
        target.appendChild(entry.element);
        moved = true;
      }
    }
    if (moved) anchorRelative(target);
  }

  /** Resolve the icon markup for a `set` call.
   *
   *  The icon is the only HTML in a hint (`registerHintIcon` sanitises at
   *  entry); the text stays a TextNode, so a rogue locale value cannot turn a
   *  hint into markup. */
  private iconMarkup(key: string, icon?: HintIcon): string {
    if (icon === "loading") return ICON_LOADING;
    if (icon === null) return "";
    // A Map has no inherited keys, so an unregistered name (including
    // `__proto__`/`constructor`) reads as "no icon" instead of an
    // Object.prototype member that would be inserted as HTML.
    return hintIconRegistry.get(icon ?? key) ?? "";
  }

  /** Set the hint in one slot — the single public write entry.
   *
   *  A slot is the unit of identity under a key: two surfaces of one component
   *  use two slots and never clobber each other, and the same slot pushed with
   *  the same text + icon is a true no-op (no DOM rebuild, no timer restart).
   *  A changed text/icon rebuilds the entry in place, so the stack order of the
   *  other hints is preserved.
   *
   *  @param key - Owning component name (also selects its registered icon).
   *  @param slot - Slot within the key; `""` is the key's default slot.
   *  @param text - Hint text (a TextNode, never markup).
   *  @param opts.duration - Auto-dismiss delay; 0 persists until cleared.
   *  @param opts.icon - Icon override; see {@link HintIcon}.
   */
  set(key: string, slot: string, text: string, opts: HintOptions = {}) {
    if (this.destroyed) return;
    const { duration = HINT_DURATION.MEDIUM, icon } = opts;
    const storeKey = slot ? `${key}|${slot}` : key;
    const iconMarkup = this.iconMarkup(key, icon);
    const previous = this.hintMap.get(storeKey);
    if (
      previous?.text === text &&
      previous.icon === iconMarkup &&
      previous.element?.isConnected
    ) {
      // Identical push: the caller is re-applying its state, not changing it.
      // The DOM stays as it is; only a changed duration realigns the timer
      // (otherwise a switch to/from PERSIST would keep the stale one).
      if (previous.duration !== duration) {
        this.timers.clear(timerName(storeKey));
        if (duration !== 0) {
          this.timers.timeout(
            timerName(storeKey),
            () => this.clear(key, slot),
            duration,
          );
        }
        previous.duration = duration;
      }
      return;
    }

    // Re-seat live hints first: a PERSIST hint shown inside a surface that has
    // since exited (pseudo-fullscreen toggled off) would otherwise stay
    // stranded in the map container.
    this.reattachHints();
    const hintTarget = this.surface();
    // `{ html }` must be a CHILD, not an attr — `dom.el` sets an attr for any
    // unrecognised key.
    const el = dom.el(
      "div",
      {
        class: slot ? `${CLASS} ${CLASS}-${key}-${slot}` : `${CLASS} ${CLASS}-${key}`,
        parent: hintTarget,
      },
      ...(iconMarkup
        ? [dom.el("span", { class: HINT_CLASS.ICON }, { html: iconMarkup })]
        : []),
      text,
    );
    if (previous) {
      this.timers.clear(timerName(storeKey));
      // Replace in place so a re-rendered slot keeps its stack position.
      if (previous.element.parentElement) previous.element.replaceWith(el);
    }
    anchorRelative(hintTarget);
    this.hintMap.set(storeKey, { element: el, text, icon: iconMarkup, duration });
    this.repositionHints();

    if (duration !== 0) {
      this.timers.timeout(timerName(storeKey), () => this.clear(key, slot), duration);
    }
  }

  /** Drop the hint in one slot, or every slot of a key when `slot` is omitted.
   *  Removes the node and its pending timer, then re-stacks what is left. */
  clear(key: string, slot?: string) {
    if (this.destroyed) return;
    if (slot !== undefined) {
      // `""` is the key's default slot, exactly as `set` encodes it; only an
      // omitted slot clears every slot of the key.
      this.dropEntry(slot === "" ? key : `${key}|${slot}`);
      this.repositionHints();
      return;
    }
    for (const storeKey of [...this.hintMap.keys()]) {
      if (storeKey === key || storeKey.startsWith(`${key}|`)) {
        this.dropEntry(storeKey);
      }
    }
    this.repositionHints();
  }

  /** Drop one entry by its store key. Guards a malformed entry (no element) so
   *  external mutation cannot make teardown throw. */
  private dropEntry(storeKey: string) {
    const entry = this.hintMap.get(storeKey);
    if (!entry) return;
    this.timers.clear(timerName(storeKey));
    if (entry.element) entry.element.remove();
    this.hintMap.delete(storeKey);
  }

  private repositionHints() {
    let idx = 0;
    for (const v of this.hintMap.values()) {
      v.element.style.bottom = `${BASE.BOTTOM + idx * BASE.STACK_GAP}px`; // placement-adapter: hint stack, not an anchored popup
      v.element.style.zIndex = String(zIndexBase() + idx);
      idx++;
    }
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    // One named step per hint, so a single unremovable node cannot strand the
    // listener below. The timers come out as one step: they are a single owned
    // set, so releasing them cannot be partial and does not need a step per
    // entry.
    const steps: FinalizeStep[] = [...this.hintMap].map(
      ([key, entry]): FinalizeStep => [
        `hint:${key}`,
        () => {
          if (entry.element) entry.element.remove();
        },
      ],
    );
    finalize(
      [
        [
          "timers",
          () => {
            this.timers.dispose();
          },
        ],
        ...steps,
        [
          "detach-surface",
          () => {
            this.detachSurface();
          },
        ],
      ],
      failure => log.warn(`destroy step "${failure.name}" threw`, failure.error),
    );
    this.hintMap.clear();
  }
}

/** The hint face a torn-down map keeps: every call is inert, and `set` says why
 *  instead of silently appending to a manager whose nodes and timers are gone. */
const INERT_HINT_API: HintAPI = {
  set: () => log.warn("hint.set called after the map unloaded"),
  /* eslint-disable-next-line @typescript-eslint/no-empty-function -- post-unload: clear/register are harmless, set warns */
  clear: () => {},
  /* eslint-disable-next-line @typescript-eslint/no-empty-function -- post-unload: clear/register are harmless, set warns */
  registerIcon: () => {},
};

/** Retire one generation of a map's hint ownership.
 *
 *  The exact `unload` handler is unbound first, so a rebuild cannot accumulate
 *  one listener per generation. The identity check is the ownership gate: only
 *  the mount that still names *this* manager may clear the entry and replace the
 *  map API. A stale generation (an earlier manager of the same map) is unbound
 *  and then leaves the current owner completely untouched. */
const destroyManager = (map: L.Map, mgr: HintManager, unload: () => void): void => {
  map.off("unload", unload);
  if (instances.get(map)?.mgr !== mgr) return;
  instances.delete(map);
  mgr.destroy();
  unmountMapApi(map, "hint", INERT_HINT_API);
};

/** The mounted hint actions: documented PUBLIC_ACTION API with argument
 *  validation. Invalid input is warned about and ignored (never thrown into a
 *  caller's render pass); `registerIcon` still sanitises the SVG through
 *  `parseSVG` inside `registerHintIcon`. */
const validatedHintApi = (mgr: HintManager): HintAPI => ({
  set(key, slot, text, opts) {
    if (
      typeof key !== "string" ||
      key.length === 0 ||
      typeof slot !== "string" ||
      typeof text !== "string"
    ) {
      log.warn("hint.set ignored: key (non-empty) and slot/text must be strings");
      return;
    }
    if (opts !== undefined) {
      if (typeof opts !== "object" || opts === null) {
        log.warn("hint.set ignored: opts must be an object");
        return;
      }
      const duration = opts.duration;
      if (duration !== undefined) {
        if (typeof duration !== "number" || !isNonNegativeFinite(duration)) {
          log.warn("hint.set ignored: duration must be a finite non-negative number");
          return;
        }
      }
      if (
        opts.icon !== undefined &&
        opts.icon !== null &&
        typeof opts.icon !== "string"
      ) {
        log.warn("hint.set ignored: icon must be a string or null");
        return;
      }
    }
    mgr.set(key, slot, text, opts);
  },
  clear(key, slot) {
    if (
      typeof key !== "string" ||
      key.length === 0 ||
      (slot !== undefined && typeof slot !== "string")
    ) {
      log.warn("hint.clear ignored: key must be a non-empty string and slot a string");
      return;
    }
    mgr.clear(key, slot);
  },
  registerIcon(key, iconSvg) {
    if (typeof key !== "string" || key.length === 0 || typeof iconSvg !== "string") {
      log.warn("hint.registerIcon ignored: key and SVG must be strings");
      return;
    }
    registerHintIcon(key, iconSvg); // one registry write; managers read it lazily
  },
});

/** Ensure `map.foliplus` has a per-map HintManager.  Idempotent. */
const ensureHint = (map: L.Map): HintManager => {
  const existing = instances.get(map);
  if (existing && !existing.mgr.isDestroyed) return existing.mgr;
  if (existing) {
    // A public-class caller destroyed the manager directly. Unbind that
    // generation before the replacement claims the map.
    destroyManager(map, existing.mgr, existing.unload);
  }
  // Scope surface resolution to this map's container. A manager built without
  // a map (tests, standalone use) keeps the document-wide resolver.
  const mgr = new HintManager(
    typeof map.getContainer === "function" ? map.getContainer() : null,
  );
  mountMapApi(map, "hint", validatedHintApi(mgr));
  // On map unload, tear down hints and drop the surface subscription. Without
  // this the manager outlives its map: the WeakMap entry frees the instance,
  // but document.body hints, the open setTimeout timers, and the surface
  // subscription all leak. Mirrors the per-map cleanup pattern used by
  // core/mode and core/interaction.
  const unload = (): void => destroyManager(map, mgr, unload);
  instances.set(map, { mgr, unload });
  map.on("unload", unload);
  return mgr;
};

export { ensureHint, HINT_DURATION, HintManager, registerHintIcon };
export type { HintAPI };
