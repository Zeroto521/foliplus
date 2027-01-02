// control/LayerControl/domain/styleQuery — the one style-snapshot query: the
// DIM_ORDER walk over each descriptor's snapshot face and the host-facing snapshot.
//
// Pure relocation from controller.ts (G8 + top-level readers). A dimension's
// snapshot face lives on its descriptor (ui/style/*.ts), so the mapping from a
// dimension value to LayerStyleSnapshot has one owner, not a parallel table;
// the part owns no state and takes every controller dependency explicitly.
import type { LabelManager } from "../label/index.js";
import type { LayerDimension } from "../type.js";
import type { LayerUi } from "../ui/index.js";
import { DIM_ORDER, getDimension } from "../ui/style/registry.js";
import {
  DIM,
  type LayerRecord,
  type LayerRegistry,
  type LayerStyleSnapshot,
  STYLE_PROVENANCE,
  type StyleProvenance,
  borderPatchFromProvider,
} from "#core/layer/index.js";

/** Construction face of a published readonly value: fields are assembled
 *  locally and handed out readonly, so construction never mutates a value a
 *  consumer may already hold. */
type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** One DIM_ORDER descriptor with both query faces narrowed: every layer-role
 *  descriptor registers them (the dimension-registry guard locks DIM_ORDER
 *  against the built-ins), so the optional slots never widen the walk into a
 *  missing-descriptor / missing-face branch no test can reach. */
type QueryDimension = LayerDimension & {
  snapshot: NonNullable<LayerDimension["snapshot"]>;
  valueSource: NonNullable<LayerDimension["valueSource"]>;
};

/** The one lookup the snapshot walk and provenance walk share. The registry
 *  guard pins every DIM_ORDER key to a registered descriptor, so the cast
 *  states that contract instead of branching on a null no test can reach
 *  (the same contract gatedRows in ui/style/registry.ts states). */
const dimensionOf = (key: string): QueryDimension =>
  getDimension(key) as QueryDimension;

/** Assemble the value shape of a LayerStyleSnapshot by walking DIM_ORDER
 *  and asking each descriptor's snapshot face. Icon partials shallow-merge on the
 *  nested icon block. Provenance is filled in separately by getStyle().
 *  Label is NOT in DIM_ORDER (it is the content dimension of the Label
 *  role, not a paint dimension of the layer role) — the caller adds it. */
const getStyleSnapshot = (
  ui: LayerUi,
  id: string,
  layerInfo: LayerRecord | undefined,
): Partial<LayerStyleSnapshot> => {
  const out: Partial<Mutable<LayerStyleSnapshot>> = {};
  for (const key of DIM_ORDER) {
    // The descriptor owns its snapshot face (dimTable/type.ts): this walk is
    // the only consumer, so a dimension cannot be registered without one and
    // a reader cannot exist without a dimension.
    const partial = dimensionOf(key).snapshot(ui, id, layerInfo);
    if (!partial) continue;
    if (Object.hasOwn(partial, "icon") && partial.icon) {
      out.icon = { ...(out.icon ?? {}), ...partial.icon };
    } else {
      Object.assign(out, partial);
    }
  }
  return out;
};

interface StyleQueryDeps {
  uiOf: () => LayerUi | null;
  registryOf: () => LayerRegistry;
  labelOf: () => LabelManager;
  warn: (message: string, ...args: unknown[]) => void;
}

/** Zero-state part: one snapshot function over injected controller accessors. */
const createStyleQuery = (deps: StyleQueryDeps) => {
  const { uiOf, registryOf, labelOf, warn } = deps;
  return {
    /** Read one layer's current effective style through the dimension
     *  registry — the single source of truth the style panel already
     *  publishes. Aggregates every dimension's `value()` reader; never a
     *  second walk, never a copy of the color-reading logic.
     *
     *  Boundary:
     *  - Unregistered id → `null` (mirrors setVisible / getFeatureCount
     *    for an unknown id).
     *  - No-capability dimension → absent field + provenance "none"
     *    (the surface cannot carry it, so the value is not reported).
     *  - Delegated layer (Heatmap/Measure declare styleProvider) → the
     *    provider's values are merged in under the same fill / border /
     *    label keys so a host reads one shape regardless of owner.
     *
     *  Before attach (`this.ui` null) the panel has not been wired, so
     *  this returns null — callers that need a snapshot before the panel
     *  is ready should wait for the control's attach.
     *
     *  @internal read surface; controller.getStyle is the public LayerApi. */
    snapshot(id: string): LayerStyleSnapshot | null {
      const ui = uiOf();
      if (!ui) return null;
      const layerInfo = registryOf().get(id);
      if (!layerInfo) return null;
      // Provenance has ONE derivation: each descriptor's valueSource
      // (installed by defineDimension from its gate + intent keys). Snapshot
      // provenance reads it directly. A dimension without a valueSource
      // (the label content dimension) reports "declared" here; a missing
      // descriptor (unreachable — the registry guard pins completeness)
      // takes the same declared outlet.
      const provenanceOf = (key: string): StyleProvenance =>
        dimensionOf(key).valueSource(ui, id);
      const style = getStyleSnapshot(ui, id, layerInfo);
      // Provenance: walk DIM_ORDER via the same helper. The label
      // content dimension is not in DIM_ORDER — handled below.
      const provenance: Mutable<LayerStyleSnapshot["provenance"]> = {};
      for (const key of DIM_ORDER) {
        provenance[key as keyof LayerStyleSnapshot["provenance"]] = provenanceOf(key);
      }
      // Label — content dimension, not in DIM_ORDER: the Label role's own
      // paint channel (labelManager), not a layer-role paint dimension. Its
      // merge (defaults -> declaration -> intent) lives in the core seam and
      // is the ONLY source of this value: a delegated provider's own label
      // keys stay with the component that renders them, never on this read.
      // The gate only decides whether the provenance is reported.
      const labelRes = labelOf().resolveConfig(id);
      // The label descriptor has no valueSource by design (content
      // dimension); its gate alone decides whether provenance is reported.
      // The registry guard pins the label descriptor to a registered entry.
      const labelGate = (getDimension(DIM.LABEL) as LayerDimension).gate(ui, id)
        ? STYLE_PROVENANCE.DECLARED
        : STYLE_PROVENANCE.NONE;
      provenance.label =
        labelGate === STYLE_PROVENANCE.NONE
          ? STYLE_PROVENANCE.NONE
          : labelRes.provenance;
      const label = { ...labelRes.value };
      // Delegated style provider (Heatmap/Measure): merge its BORDER keys so
      // a host reads one shape regardless of who owns the paint. Its label
      // keys are deliberately not merged: the label dimension has one owner
      // above, and a provider value would be the second priority chain.
      let border = style.border;
      const provider = layerInfo.styleProvider;
      if (typeof provider === "function") {
        try {
          const values = (provider() ?? {}) as Record<string, unknown>;
          // Border provider merge goes through the core seam's provider-key
          // translator, so the read value and a later write-back share one key
          // table. This file maps no vendor vocabulary itself.
          const borderValues = borderPatchFromProvider(values);
          if (borderValues) {
            border = { ...(border ?? {}), ...borderValues };
          }
        } catch (err) {
          // Provider threw (canvas layer in a bad state) — return the
          // registry values we already have; the delegated panel shows the
          // same fallback.
          warn(`styleProvider threw for "${id}":`, err);
        }
      }
      // One construction: every field is final before the value exists, so the
      // readonly contract is the type's, not a cast over a later mutation.
      const snapshot: LayerStyleSnapshot = {
        id,
        ...style,
        provenance,
        label,
        ...(border ? { border } : {}),
      };
      return snapshot;
    },
  };
};

export { createStyleQuery };
