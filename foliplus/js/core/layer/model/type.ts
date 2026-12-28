// core/layer/model/type — pure model-side types for the registry record's
// runtime-facing shape.
//
// LayerRecord (model/layer.ts) carries paint-carrier, pane and delegated-style
// fields. Their types used to live in runtime/type.ts, which made the model
// depend upward on the runtime tier. These are shape facts of the record, so
// they live in the model: the runtime tier imports and re-exports them, and a
// consumer never has to read a model type through the runtime barrel.
//
// Pure types only — no DOM / Leaflet value, no runtime module import. The
// carrier/pane shapes are the projection the registry builds at the
// registration edge; the delegated-style patch is the one public patch shape.
import type { PANE_ROLE } from "../const.js";
import type { LabelConfig } from "../intent.js";

/** Pane-role names — the `PaneSpec.role` vocabulary. Derived from `PANE_ROLE`
 *  (const.ts) so the runtime vocabulary and the type are one definition —
 *  changing a role name updates both or neither, same rule as `CapTier`. */
type PaneRole = (typeof PANE_ROLE)[keyof typeof PANE_ROLE];

/** One public style write through `LayerApi.setStyle`. Writes are grouped by
 *  the domain that owns them and every domain is optional: a call naming no
 *  domain writes nothing.
 *
 *  `label` is the label config patch (the same fields the panel's Label rows
 *  write). `border` is the stroke color / width patch.
 *
 *  Extension rule: a future label field (for example a label position) only
 *  extends {@link LabelConfig} - no new API method. A new style domain adds a
 *  key here plus one `publicPatch` row in the core dimension registry
 *  (`core/layer/command/dimensionRegistry.ts`), so the public surface and the
 *  owner routing stay one table. */
type LayerStylePatch = {
  label?: Partial<LabelConfig>;
  border?: Partial<{ color: string; weight: number }>;
};

/** One delegated-style write patch: the public style patch shape, reused so a
 *  component hook and the LayerApi contract cannot drift into two shapes. A
 *  group is absent when the caller wrote nothing for it, so the component
 *  keeps its current value. */
type DelegatedStylePatch = LayerStylePatch;

/** The component's single delegated-style write. LayerApi.setStyle validates
 *  the patch against the core seams and hands it here; the component owns the
 *  value, the repaint and its own persistence, and returns whether it painted
 *  anything. It does not announce: the LayerApi funnel
 *  (core/layer/runtime/styleCommit) publishes LAYER_STYLE_CHANGED once for an
 *  accepted patch, so the event cannot double when a component repaints. */
type StyleApply = (patch: DelegatedStylePatch) => boolean;

/** Where a layer's paint actually lives. `LayerRegistry.carrierFor` builds it
 *  once at the registration edge from the flat registration fields, and it is
 *  never written again — the flat `layer` / `canvas` / `color` on `LayerRecord`
 *  are read-only snapshots of this projection, kept for the many existing read
 *  sites rather than a second, driftable source of truth. */
interface LayerCarrier {
  layer?: L.Layer | null;
  canvas?: HTMLCanvasElement | null;
  /** DOM face for a solid-color basemap (its pane canvas). */
  element?: HTMLElement | null;
  /** Third-party carrier payload for `kind: "custom"`. Opaque here — the
   *  public extension door is deferred. */
  custom?: unknown;
}

/** One pane a surface declares: what it is for, where it sits in the layer's
 *  own draw stack, and the pane it paints into.
 *
 *  `role` and `order` are a **frozen contract whose readers have not landed
 *  yet — read this before deleting either as unused**:
 *    - `order` is the draw offset z arithmetic reads. It replaced the flat
 *      `subPanes: string[]` whose position was re-derived at every z write
 *      (the removed `bumpPanes` + `CHILD_PANE_STEP` pair).
 *    - `role` is what the planned z convergence (`z = f(layerIndex, role)`)
 *      and the per-role renderer defaults will read, and it is where the
 *      `label` / `preview` panes get their name once the components that
 *      declare them exist.
 *
 *  Today `LayerFactory` derives both from the entry's index, so nothing
 *  branches on them yet. That is why they look write-only. */
interface PaneSpec {
  role: PaneRole;
  /** Draw offset above the layer's base z. Unique within one surface, 0 for
   *  the base pane. This is the value z arithmetic reads. */
  order: number;
  name: string;
  /** Marks the leaves routed here as labels (`isLabel`), which
   *  `countFeatureGeometry` / `getGeometryType` exclude from
   *  feature-geometry counts. */
  isLabel?: boolean;
}

export type {
  PaneRole,
  LayerStylePatch,
  DelegatedStylePatch,
  StyleApply,
  LayerCarrier,
  PaneSpec,
};
