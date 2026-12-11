// control/LayerControl/domain/styleQuery — the one style-snapshot query: the SNAPSHOT_READERS table, its assembly and the host-facing snapshot.
//
// Pure relocation from controller.ts (G8 + top-level readers). The table is
// the single source of how a dimension value maps onto LayerStyleSnapshot;
// the part owns no state and takes every controller dependency explicitly.
import {
  readDeclaredIconColorOpacity,
  readDeclaredMarkerColorOpacity,
} from "../declared/index.js";
import type { LabelManager } from "../label/index.js";
import type { LayerUI } from "../ui/index.js";
import { authorGlyphName } from "../ui/style/icon.js";
import { declaredOrAuthorIconColor } from "../ui/style/iconColor.js";
import { resolveMarkerColor } from "../ui/style/markerColor.js";
import { DIM_ORDER, getDimension } from "../ui/style/registry.js";
import {
  DIM,
  type IconIntent,
  type LayerInfo,
  type LayerInfoRegistry,
  type LayerStyleSnapshot,
  STYLE_PROVENANCE,
  type StyleMode,
  type StyleProvenance,
  type ValueConfig,
  borderPatchFromProvider,
  labelFromProvider,
} from "#core/layer/index.js";

/** Table-driven style-snapshot readers — the single source of truth for
 *  how one dimension's value maps onto a LayerStyleSnapshot key.
 *  Adding a new style dimension = add a DIM enum entry + a descriptor (in
 *  dimTable.ts) + ONE row here; the getStyle() body never changes.
 *
 *  Every reader publishes the EFFECTIVE value, never just the panel intent:
 *  fill / border / size / opacity resolve it inside their value() reader,
 *  and the icon dimensions fall back to the author's declared glyph / color
 *  / chassis here when no user intent is stored. A reader that only read
 *  intent left the snapshot without a value for a layer the user never
 *  touched, even though the map paints the author's declaration.
 *
 *  Each entry receives the layer UI, id, and registry entry (fill / border
 *  use layerInfo.fillAuthor to resolve perFeature); returning undefined
 *  means the dimension is absent from the snapshot. Icon partials are
 *  shallow-merged by getStyleSnapshot so icon / iconColor / markerColor can
 *  each contribute to the same `snapshot.icon` block. */
type SnapshotReader = (
  ui: LayerUI,
  id: string,
  layerInfo: LayerInfo | undefined,
) => Partial<LayerStyleSnapshot> | undefined;

// unreachable: guards short-circuit on layer shapes getStyle() rejects via null return.
/* v8 ignore start */
const SNAPSHOT_READERS: Readonly<Record<string, SnapshotReader>> = {
  [DIM.OPACITY]: (ui, id) => {
    const v = getDimension<number>(DIM.OPACITY)?.value(ui, id);
    return typeof v === "number" ? { opacity: v } : undefined;
  },
  [DIM.ZOOM_RANGE]: (ui, id) => {
    const v = getDimension<{ min: number; max: number }>(DIM.ZOOM_RANGE)?.value(ui, id);
    return v ? { zoomRange: v } : undefined;
  },
  [DIM.SIZE]: (ui, id) => {
    const v = getDimension<number>(DIM.SIZE)?.value(ui, id);
    return typeof v === "number" ? { size: { radius: v } } : undefined;
  },
  [DIM.FILL]: (ui, id, layerInfo) => {
    const v = getDimension<{
      color?: string;
      opacity?: number | null;
      mode?: StyleMode;
      value?: ValueConfig;
    }>(DIM.FILL)?.value(ui, id);
    if (!v) return undefined;
    const perFeature =
      (getDimension(DIM.FILL)?.gate(ui, id) ?? false) &&
      // Author per-feature paint wins: color is per-leaf, not single.
      Boolean(layerInfo?.fillAuthor?.perFeature);
    return {
      fill: {
        color: perFeature ? undefined : v.color,
        opacity: v.opacity,
        mode: v.mode,
        value: v.value,
        perFeature,
        note: undefined,
      },
    };
  },
  [DIM.BORDER]: (ui, id) => {
    const v = getDimension<{
      color?: string;
      weight?: number;
      mode?: StyleMode;
      value?: ValueConfig;
    }>(DIM.BORDER)?.value(ui, id);
    if (!v) return undefined;
    return {
      border: {
        color: v.color,
        weight: v.weight,
        mode: v.mode,
        value: v.value,
        // Border per-feature is the ORIGINAL mode (author's own stroke).
        perFeature: v.mode === "original",
        note: undefined,
      },
    };
  },
  [DIM.ICON]: (ui, id) => {
    const v = getDimension<IconIntent>(DIM.ICON)?.value(ui, id);
    if (v) return { icon: { glyph: v.value } };
    // No user intent: report the author's declared glyph — the icon the map
    // actually draws. A gate-rejected surface carries no marker icon, so it
    // stays absent rather than inventing one.
    if (!getDimension(DIM.ICON)?.gate(ui, id)) return undefined;
    const author = authorGlyphName(ui, id);
    return author ? { icon: { glyph: author.name } } : undefined;
  },
  [DIM.ICON_COLOR]: (ui, id) => {
    const v = getDimension<{ value?: string; opacity?: number }>(DIM.ICON_COLOR)?.value(
      ui,
      id,
    );
    if (v) return { icon: { color: v.value, colorOpacity: v.opacity } };
    if (!getDimension(DIM.ICON_COLOR)?.gate(ui, id)) return undefined;
    const authorColor = declaredOrAuthorIconColor(ui, id);
    // The read-time default: the author-declared glyph alpha, else 100%.
    const layer = ui.c.findLayer(id);
    const declaredOpacity = layer
      ? (readDeclaredIconColorOpacity(layer, id).declared ?? 100)
      : 100;
    return authorColor
      ? { icon: { color: authorColor, colorOpacity: declaredOpacity } }
      : undefined;
  },
  [DIM.MARKER_COLOR]: (ui, id) => {
    const v = getDimension<{ value?: string; opacity?: number }>(
      DIM.MARKER_COLOR,
    )?.value(ui, id);
    if (v) return { icon: { markerColor: v.value, markerColorOpacity: v.opacity } };
    if (!getDimension(DIM.MARKER_COLOR)?.gate(ui, id)) return undefined;
    const layer = ui.c.findLayer(id);
    if (!layer) return undefined;
    // The chassis the map draws: author chassis / declared marker_color /
    // the awesome-markers default — the same resolver the row and apply use.
    // The opacity is the author-declared chassis alpha, else 100%.
    const declaredOpacity = readDeclaredMarkerColorOpacity(layer, id).declared ?? 100;
    return {
      icon: {
        markerColor: resolveMarkerColor(layer),
        markerColorOpacity: declaredOpacity,
      },
    };
  },
};

/** Assemble the value shape of a LayerStyleSnapshot by walking DIM_ORDER
 *  and consulting SNAPSHOT_READERS. Icon partials shallow-merge on the
 *  nested icon block. Provenance is filled in separately by getStyle().
 *  Label is NOT in DIM_ORDER (it is the content dimension of the Label
 *  role, not a paint dimension of the layer role) — the caller adds it. */
const getStyleSnapshot = (
  ui: LayerUI,
  id: string,
  layerInfo: LayerInfo | undefined,
): Partial<LayerStyleSnapshot> => {
  const out: Partial<LayerStyleSnapshot> = {};
  for (const key of DIM_ORDER) {
    const reader = SNAPSHOT_READERS[key];
    if (!reader) continue;
    const partial = reader(ui, id, layerInfo);
    if (!partial) continue;
    if ("icon" in partial && partial.icon) {
      out.icon = { ...(out.icon ?? {}), ...partial.icon };
    } else {
      Object.assign(out, partial);
    }
  }
  return out;
};

interface StyleQueryDeps {
  uiOf: () => LayerUI | null;
  registryOf: () => LayerInfoRegistry;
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
     *  second walk, never a copy of the colour-reading logic.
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
     *  @internal read surface; controller.getStyle is the public LayerAPI. */
    snapshot(id: string): LayerStyleSnapshot | null {
      const ui = uiOf();
      if (!ui) return null;
      const layerInfo = registryOf().get(id);
      if (!layerInfo) return null;
      // unreachable: prov() keys come from DIM_ORDER; getDimension always finds a match.
      /* v8 ignore start */
      const prov = (key: string): StyleProvenance => {
        const dim = getDimension(key);
        if (!dim) return STYLE_PROVENANCE.NONE;
        if (!dim.gate(ui, id)) return STYLE_PROVENANCE.NONE;
        const src = dim.valueSource?.(ui, id);
        if (src === STYLE_PROVENANCE.INTENT) return STYLE_PROVENANCE.INTENT;
        if (src === STYLE_PROVENANCE.AUTHOR) return STYLE_PROVENANCE.AUTHOR;
        return STYLE_PROVENANCE.DECLARED;
      };
      const snapshot: LayerStyleSnapshot = {
        id,
        ...getStyleSnapshot(ui, id, layerInfo),
        provenance: {},
      };
      // Provenance: walk DIM_ORDER via the same prov() helper. The label
      // content dimension is not in DIM_ORDER — handled below.
      for (const key of DIM_ORDER) {
        snapshot.provenance[key as keyof LayerStyleSnapshot["provenance"]] = prov(key);
      }
      // Label — content dimension, not in DIM_ORDER: the Label role's own
      // paint channel (labelManager), not a layer-role paint dimension. Its
      // merge (defaults -> declaration -> intent) and the delegated provider
      // translation live in the core seam, so the panel and this snapshot
      // cannot disagree; the gate only decides whether the read is reported.
      const labelRes = labelOf().resolveConfig(id);
      const labelGate = prov(DIM.LABEL);
      snapshot.provenance.label =
        labelGate === STYLE_PROVENANCE.NONE
          ? STYLE_PROVENANCE.NONE
          : labelRes.provenance;
      snapshot.label = { ...labelRes.value };
      // Delegated style provider (Heatmap/Measure): merge their values under
      // the same keys so a host reads one shape regardless of who owns the
      // paint. The provider wins on its own keys; registry values stay.
      const provider = layerInfo.styleProvider;
      if (typeof provider === "function") {
        try {
          const values = (provider() ?? {}) as Record<string, unknown>;
          // Border provider merge goes through the core seam's provider-key
          // translator, so the read value and a later write-back share one key
          // table. The label keys are translated by the core label seam below,
          // so this file maps neither vendor vocabulary itself.
          const borderValues = borderPatchFromProvider(values);
          if (borderValues) {
            snapshot.border = { ...(snapshot.border ?? {}), ...borderValues };
          }
          const mergedLabel = labelFromProvider(labelRes, values);
          snapshot.label = { ...mergedLabel.value };
          // A provider-supplied label key is the component's own declaration:
          // it overrides the capability gate this controller cannot see.
          if (mergedLabel.supplied) {
            snapshot.provenance.label = STYLE_PROVENANCE.DECLARED;
          }
        } catch (err) {
          // Provider threw (canvas layer in a bad state) — return the
          // registry values we already have; the delegated panel shows the
          // same fallback.
          warn(`styleProvider threw for "${id}":`, err);
        }
      }
      return snapshot;
    },
    /* v8 ignore stop */
  };
};

export { createStyleQuery };
