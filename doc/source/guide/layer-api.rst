Layer API
=========

.. currentmodule:: foliplus

First-party and third-party controls both reach layer state through
``map.foliplus.LayerAPI``. Obtain it with ``requireLayerAPI(map)``; the
lightweight stub and the full LayerController implement the same surface, so a
consumer never has to branch on which one is mounted (with the documented
fallbacks below).

Version and capabilities
------------------------

``api.version`` is the API contract version (currently ``"1"``), independent of
the foliplus package version. ``api.capabilities`` is a frozen descriptor of API
*shape* - not of how many layers are on the map. Feature-detect a new slot there
instead of sniffing the implementation or trying the slot and catching errors.

Public surface
--------------

.. layer-api-surface-start

.. list-table::
   :header-rows: 1
   :widths: 24 12 64

   * - Slot
     - Kind
     - Contract
   * - ``isLayerControl``
     - read
     - Diagnostic marker only. `true` for LayerController, `false` for the lightweight stub; dependency checks use `isRealLayerControl`, never this flag.
   * - ``capabilities``
     - read
     - Frozen API-shape descriptor (`version`, `register`, `filter`, `extensions`). Feature-detect here instead of inferring from mounted controls or map contents.
   * - ``visibilityOf``
     - read
     - Effective visibility verdict `{ visible, reason }`, or `null` for an unknown id. `reason` is internal vocabulary: declared then container then zoom then opacity then filter then ancestor.
   * - ``layers``
     - read
     - Frozen snapshot of registered layers, not a live reference. Re-read it; do not hold it across registrations.
   * - ``registerLayer``
     - write
     - Register a layer and obtain its panel row element (legacy diagnostic; do not retain or mutate the DOM). The row state itself is read through `view()`.
   * - ``unregisterLayer``
     - write
     - Remove a layer from the registry without erasing its stored user state.
   * - ``deleteLayer``
     - write
     - Remove a layer and drop every persisted value the user set for it. The single destructive deletion path.
   * - ``forgetSavedOrder``
     - write
     - Drop one id's saved order slot so its next registration lands at the top instead of returning to the arranged position.
   * - ``dropPersistedLayerState``
     - write
     - Drop all persisted user values for an id while leaving it registered; used by component clear paths.
   * - ``bringLayerToFront``
     - write
     - Move a registered overlay layer to the front of its role.
   * - ``setVisible``
     - write
     - Set a layer's visibility through the same funnel as the panel checkbox; returns `false` for unknown ids.
   * - ``setLabel``
     - write
     - Write a label patch through the core label seam; returns `false` when no owned surface accepts it.
   * - ``setBorder``
     - write
     - The single public border write; a delegated layer receives the validated patch from its style hook.
   * - ``view``
     - read
     - The ordered, read-only layer view derived from the same resolve facade as the panel rows. Both implementations provide it.
   * - ``getLayer``
     - read
     - One layer's view row by id, or `null` when unregistered. Both implementations provide it.
   * - ``dispatch``
     - write
     - Submit a visibility command through the one apply funnel; returns `false` for unknown commands, ids or pre-attach calls.
   * - ``reveal``
     - UI intent
     - Unfold, scroll to and briefly highlight a layer's panel row. Never changes visibility or persisted state.
   * - ``intentVisible``
     - read
     - The user's stored visibility choice, or the declared default when untouched. This is intent, not effective paint state.
   * - ``createCanvas``
     - factory
     - Create a canvas-owned layer from the shared canvas seam.
   * - ``createLayers``
     - factory
     - Create the standard layer set owned by a component.
   * - ``extractPoints``
     - read
     - Read a layer's point coordinates for geometric scans; a snapshot, not a live marker handle.
   * - ``forEachPoint``
     - read
     - Traverse point markers without allocating coordinate objects. Falls back to `extractPoints` on older runtimes.
   * - ``getLayerPanes``
     - read
     - Pane names used by one Leaflet layer.
   * - ``getLayersByType``
     - read
     - Layers of a given type as lightweight `{ id, name, layer }` snapshots.
   * - ``getFeatureCount``
     - read
     - Number of countable features: `null` for an unknown id, `undefined` when the layer has no countable provider.
   * - ``touchLayer``
     - write
     - Stamp a runtime mutation that did not re-register the layer.
   * - ``moveLayerUp``
     - write
     - Move a layer one slot toward index 0 within its role; `false` at a boundary or for an unknown id.
   * - ``moveLayerDown``
     - write
     - Move a layer one slot away from index 0 within its role; `false` at a boundary or for an unknown id.
   * - ``getStyle``
     - read
     - One layer's effective style snapshot with per-dimension provenance; the only public style read.
   * - ``dataChanged``
     - write
     - The single content-change funnel: bump the layer's revision and publish the item-content event.

.. layer-api-surface-end

The table above is the complete public surface: a new interface slot must be
added here in the same change, and a row without a slot is an error. Everything
else - ``window.foliplus.core.*``, the tier barrels, panel DOM and the internal
command/doc types - is non-contract implementation detail and may disappear
without a version bump.

Reading and writing
-------------------

Read effective state from ``view()``, ``getLayer(id)``, ``visibilityOf(id)`` and
``getStyle(id)``; read user intent from ``intentVisible(id)``. Never reconstruct
state from panel DOM, row order or class names. Writes go through the named
methods above; they are the only supported way to change layer state, and they
share the panel's funnel so the persisted document, map and panel stay in sync.
