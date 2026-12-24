// core/perMap — one lazily created instance per map, shared by every caller.
//
// Several core modules keep a `WeakMap<L.Map, X>` and repeat the same
// get-or-create dance. Each copy is a place to forget the map unload hook or to
// let one mutable instance serve two maps. This module is that mechanism once:
// the map object is the key, the factory runs at most once per map, and the
// optional unload cleanup is installed and retired in one place.
//
// The WeakMap key is the map itself, so a dropped map (and its instance) stays
// collectable: nothing here holds a map strongly.

/** The Leaflet surface the unload policy needs. A stub map or a `MapLike`
 *  without it simply gets no hook, which is what the call sites already did. */
interface UnloadHost {
  on?: (event: string, handler: () => void) => unknown;
  off?: (event: string, handler: () => void) => unknown;
}

interface PerMapOptions<T> {
  /** Run when the map unloads. The entry is retired and its hook unbound
   *  before this runs, so a later `get` builds a fresh instance instead of
   *  resurrecting a torn-down one, a rebuild accumulates no inert listener,
   *  and a throwing hook cannot leave a half-torn entry behind. Runs at most
   *  once per instance. */
  readonly onUnload?: (value: T) => void;
}

interface PerMap<M extends object, T> {
  /** The map's instance, created on first use. Idempotent. */
  get(map: M): T;
  /** The instance if it exists, without creating one. */
  peek(map: M): T | undefined;
  /** Retire the instance and unbind its unload hook. */
  delete(map: M): boolean;
}

interface Mount<T> {
  readonly value: T;
  readonly unload?: () => void;
}

const perMap = <M extends object, T>(
  factory: (map: M) => T,
  options: PerMapOptions<T> = {},
): PerMap<M, T> => {
  const mounts = new WeakMap<M, Mount<T>>();

  const retire = (map: M): boolean => {
    const mount = mounts.get(map);
    if (mount === undefined) return false;
    mounts.delete(map);
    if (mount.unload !== undefined) (map as UnloadHost).off?.("unload", mount.unload);
    return true;
  };

  return {
    get(map) {
      const existing = mounts.get(map);
      if (existing !== undefined) return existing.value;
      const value = factory(map);
      const host = map as UnloadHost;
      let unload: (() => void) | undefined;
      if (options.onUnload !== undefined && typeof host.on === "function") {
        unload = (): void => {
          // A replacement may own the map by now; only this generation runs.
          if (mounts.get(map)?.value !== value) return;
          // Retire before the hook runs: the handler that just fired is
          // unbound, so a rebuild cannot accumulate one inert listener per
          // generation, and the hook sees an entry that is already gone.
          retire(map);
          options.onUnload?.(value);
        };
        // listener-exempt: the map's own unload hook; it lives as long as the map.
        host.on("unload", unload);
      }
      mounts.set(map, { value, unload });
      return value;
    },
    peek(map) {
      return mounts.get(map)?.value;
    },
    delete: retire,
  };
};

export { perMap };
