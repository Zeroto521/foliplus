// control/LayerControl/bringToFrontGuard — keep Leaflet's bringToFront off a detached path while the order pass migrates layers.
import { hasAttachedPath } from "#core/leafletAdapter.js";

// Guard Leaflet's bringToFront against null parentNode during enforceOrder
// layer migration (enforceOrder briefly removes layers from the map, and a
// concurrent mousemove event may call bringToFront on a detached path element).
const origBringToFront = L.Path.prototype.bringToFront;
// Holders sharing the prototype patch (multi-map pages): the first acquire
// installs one wrapper, and the last holder's dispose restores the original.
// Every holder owns one idempotent disposer, so this is the live-holder count:
// it can never be decremented twice for the same holder.
let bringToFrontPatchRefs = 0;
/** The wrapper this module installed, or null when no holder remains. Kept so
 *  a dispose can tell our patch from a foreign one before restoring. */
let installedWrapper: typeof origBringToFront | null = null;

/** Idempotent disposer for one holder: a duplicate or late dispose never
 *  lowers another holder's reference. */
type Disposer = () => void;

const acquireBringToFrontPatch = (): Disposer => {
  bringToFrontPatchRefs += 1;
  if (bringToFrontPatchRefs === 1) {
    installedWrapper = function (this: L.Path) {
      if (hasAttachedPath(this)) origBringToFront.call(this);
      return this;
    };
    L.Path.prototype.bringToFront = installedWrapper;
  }
  let isReleased = false;
  return () => {
    if (isReleased) return;
    isReleased = true;
    bringToFrontPatchRefs -= 1;
    if (bringToFrontPatchRefs > 0) return;
    // Never clobber a foreign patch installed while this module held the
    // prototype: only our own wrapper is restored.
    if (installedWrapper && L.Path.prototype.bringToFront === installedWrapper) {
      L.Path.prototype.bringToFront = origBringToFront;
    }
    installedWrapper = null;
  };
};

/** Run one control build under the shared patch. A throwing build disposes its
 *  own reference before rethrowing; a successful build hands the disposer to the
 *  caller, which registers it for teardown. */
const withBringToFrontPatch = <T>(build: () => T): { value: T; dispose: Disposer } => {
  const dispose = acquireBringToFrontPatch();
  try {
    return { value: build(), dispose };
  } catch (error) {
    dispose();
    throw error;
  }
};

export { withBringToFrontPatch };
