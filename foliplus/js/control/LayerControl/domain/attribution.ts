// control/LayerControl/domain/attribution — the surface-attribution core: which live surface owns a leaf, and which capability moves to announce.
//
// Pure relocation of the controller's attribution block. The part owns no state: the
// surface index, the child-owner probe, the remembered-owner WeakMap and the
// capability snapshot are explicit dependencies, so two LayerControllers on one
// page keep separate maps.
import {
  type EventOrigin,
  ORIGIN_KIND,
  PROGRAMMATIC_VIA,
  type SettledOperation,
  VIEW_CHANGE_HINT_KIND,
  type ViewChangeHint,
} from "#core/event/index.js";
import {
  type LayerCapabilities,
  type LayerSurface,
  type SurfaceIndex,
} from "#core/layer/index.js";

/** One string that is equal exactly when two capability projections agree.
 *  This is the snapshot key the ordering pass diffs to find the surfaces whose
 *  projection moved: every field gates a UI control (the style panel rows, the
 *  menu's enablement), so a change to any of them is worth announcing. A
 *  compact concatenation instead of `JSON.stringify` — same equality, no
 *  intermediate array per surface per pass. */
const capabilityKey = (caps: LayerCapabilities): string =>
  `${caps.opacity}|${caps.fill}|${caps.stroke}|${caps.size}|${caps.icon}|${caps.zoomRange}|${caps.visibility}|${caps.label}|${caps.relocatable ? 1 : 0}|${caps.bounds ? 1 : 0}`;

interface AttributionDeps {
  surfaceIndexOf: () => SurfaceIndex;
  childOwnerOf: (layer: L.Layer) => number | undefined;
  attributedOwnerOf: () => WeakMap<L.Layer, LayerSurface>;
  capabilitySnapshotOf: () => Map<string, string>;
  setCapabilitySnapshot: (next: Map<string, string>) => void;
  beginOperation: () => SettledOperation;
  announceViewChange: (
    hints: readonly ViewChangeHint[],
    operation: SettledOperation,
    origin: EventOrigin,
  ) => void;
}

/** Zero-state part: the controller's surface-attribution methods over injected
 *  accessors; the index, the maps and the event seam stay controller-owned. */
const createAttributionPart = (deps: AttributionDeps) => {
  const {
    surfaceIndexOf,
    childOwnerOf,
    attributedOwnerOf,
    capabilitySnapshotOf,
    setCapabilitySnapshot,
    beginOperation,
    announceViewChange,
  } = deps;

  /** Whether `surface` provably still owns `layer`, in O(1).
   *
   *  Two facts are cheap enough to re-check on every attributed event: the
   *  layer IS the surface's own root (identity), and the surface root holds it
   *  as a DIRECT child (`hasLayer` is a stamp lookup in Leaflet, not a tree
   *  walk). A nested leaf cannot be confirmed in O(1); the caller falls back
   *  to the all-surface mark, which is the conservative answer — a stale
   *  attribution is what leaves the real owner reporting a capability the tree
   *  no longer supports, the failure this confirmation exists to prevent. */
  const confirmsOwnership = (surface: LayerSurface, layer: L.Layer): boolean => {
    if (surface.layer === layer) return true;
    const host = surface.layer as L.LayerGroup | null;
    if (!host || typeof host.hasLayer !== "function") return false;
    try {
      return host.hasLayer(layer);
    } catch {
      // A hostile third-party role: "cannot confirm" is the answer.
      return false;
    }
  };

  /** Mark every live surface whose tree owns `layer`.
   *
   *  Three O(1) signals answer first: the registered layer itself (stamp
   *  index), `createLayers`' write-point index, and a previously attributed
   *  owner that the *current* ownership still confirms. A direct-membership
   *  scan (O(surfaces) stamp tests) then catches a leaf that moved into
   *  another surface root. Only when none of that answers — a third-party
   *  tree, a nested group, a leaf that changed owner without its `layerremove`
   *  — is every live surface marked dirty. Never scan every registered tree
   *  for the owner: O(surfaces) marks per event and one tree walk per dirty
   *  surface in the pass that follows, instead of O(total nodes) per event and
   *  again on every re-add. A nested group has no parent pointer in Leaflet
   *  and no index row (the write point only records the direct child of the
   *  registered group), so it takes the mark-all fallback.
   *
   *  Retired surfaces are skipped: teardown can still emit the events that
   *  would otherwise walk a layer whose leases are gone.
   *
   *  @param includeSelf - true for `layeradd` (the registered layer itself is a
   *    content arrival), false for `layerremove` (the layer leaving the map is
   *    a membership change, not a tree change).
   *  @returns whether at least one live surface was marked. */
  const markOwningSurfaceDirty = (
    layer: L.Layer,
    opts: { includeSelf?: boolean } = {},
  ): boolean => {
    const includeSelf = opts.includeSelf !== false;
    const index = surfaceIndexOf();
    const owner = attributedOwnerOf();
    let claimed = false;
    // 1. The registered layer itself — one stamp lookup.
    const direct = index.getByStamp(L.stamp(layer));
    if (includeSelf && direct && !direct.retired) {
      direct.markContentDirty();
      claimed = true;
    }
    // 2. The `createLayers` write-point index (child -> registered group).
    //    It is maintained by the factory's add / remove / clear overrides,
    //    the same way Leaflet maintains its own `_layers`, so it is
    //    membership data, not a heuristic: the leaves it records live in a
    //    sub-group the factory owns, which `hasLayer` on the surface root
    //    cannot confirm.
    const parentStamp = childOwnerOf(layer);
    const indexed =
      parentStamp !== undefined ? index.getByStamp(parentStamp) : undefined;
    if (indexed && indexed !== direct && !indexed.retired) {
      indexed.markContentDirty();
      owner.set(layer, indexed);
      claimed = true;
    }
    if (claimed) return true;
    // 3. Remembered attribution, trusted only after re-confirming that the
    //    surface still owns the layer. A leaf can change owner with no
    //    `layerremove` to re-attribute it (a group removed from the map does
    //    not propagate child removals; a third-party group can re-parent
    //    directly), so a blind hit marked the old owner and left the new one
    //    reporting a stale capability.
    const remembered = owner.get(layer);
    if (remembered) {
      const isOwnRoot = remembered.layer === layer;
      if (remembered.retired || (!includeSelf && isOwnRoot)) {
        owner.delete(layer);
      } else if (confirmsOwnership(remembered, layer)) {
        remembered.markContentDirty();
        return true;
      } else {
        // Stale: never steer the mark from it, but the old owner is still a
        // candidate for "the content I held changed" — if the leaf really
        // moved, the old tree lost a child; if it never was there the extra
        // mark only costs one re-audit. The direct scan below then finds the
        // surface that holds the leaf now.
        remembered.markContentDirty();
        owner.delete(layer);
      }
    }
    // 4. Direct membership: O(surfaces) `hasLayer` lookups, which Leaflet
    //    answers with a stamp test — the cheap scan stays, the tree walk it
    //    used to fall back to does not.
    for (const surface of index.values()) {
      // Retired surfaces never stay in `surfaces`: `unregisterEntry` destroys
      // the face and deletes it from the map in the same synchronous step, and

      if (!includeSelf && surface.layer === layer) continue;
      if (!confirmsOwnership(surface, layer)) continue;
      surface.markContentDirty();
      owner.set(layer, surface);
      claimed = true;
    }
    if (claimed) return true;
    // A registered layer's own hide/show is map membership, not content: the
    // `includeSelf: false` contract exists so a visibility toggle does not
    // pay a full sweep. Its parent-tree case (a registered layer nested inside
    // another registered tree) is already answered by the direct scan above;
    // nothing the tree walk used to find is left here.
    if (!includeSelf && direct) return false;
    // 5. No evidence at all (a third-party tree, a nested group): mark every
    //    live surface that actually carries a tree and let the pass re-audit
    //    each once. This is the O(surfaces)-marks counterpart of the removed
    //    per-surface tree scan. Declaration-derived surfaces (canvas / color,
    //    `layer === null`) have no tree whose change could move a capability.
    for (const surface of index.values()) {
      if (surface.retired || !surface.layer) continue;
      if (!includeSelf && surface.layer === layer) continue;
      surface.markContentDirty();
      claimed = true;
    }
    return claimed;
  };

  const notifyCapabilityChanges = (): void => {
    const next = new Map<string, string>();
    const changed: string[] = [];
    for (const [id, surface] of surfaceIndexOf().entries()) {
      const key = capabilityKey(surface.capabilities);
      next.set(id, key);
      const previous = capabilitySnapshotOf().get(id);
      if (previous !== undefined && previous !== key) changed.push(id);
    }
    setCapabilitySnapshot(next);
    if (changed.length > 0) {
      const operation = beginOperation();
      announceViewChange(
        changed.map(id => ({ kind: VIEW_CHANGE_HINT_KIND.VIEW, key: id })),
        operation,
        { kind: ORIGIN_KIND.PROGRAMMATIC, via: PROGRAMMATIC_VIA.SELF },
      );
    }
  };

  return { markOwningSurfaceDirty, notifyCapabilityChanges };
};

export { createAttributionPart };
