// test/js/guard/kit/valueAllowlist — exact deferred value-union exceptions.
// Every entry pins member counts; a new or removed site makes it stale.
export type ValueAllowlistEntry = {
  readonly file: string;
  readonly alias: string;
  readonly reason: string;
  /** Exact member -> attributed site count. A new or removed site makes the
   *  entry stale instead of silently widening the exception. */
  readonly members: Readonly<Record<string, number>>;
};

export const VALUE_ALLOWLIST: readonly ValueAllowlistEntry[] = [
  {
    file: "foliplus/js/core/layer/intent.ts",
    alias: "LayerOverride",
    reason:
      "type-level override keys intentionally mirror STYLE_KEYS, not runtime tags",
    members: {
      borderColor: 1,
      borderStyleMode: 1,
      borderValue: 1,
      borderWeight: 1,
      fillColor: 1,
      fillOpacity: 1,
      fillStyleMode: 1,
      fillValue: 1,
      icon: 1,
      iconColor: 1,
      iconColorOpacity: 1,
      isVisible: 0,
      markerColor: 1,
      markerColorOpacity: 1,
      opacity: 1,
      size: 1,
      zoomRange: 1,
    },
  },
  {
    file: "foliplus/js/core/layer/model/type.ts",
    alias: "FilterIntentSource",
    reason: "distinct source vocabulary kept separate from placement/provenance tables",
    members: { declared: 1, intent: 1 },
  },
  {
    file: "foliplus/js/control/HeatmapControl/manager/type.ts",
    alias: "FilterResetScope",
    reason: "deferred single-file reset-scope vocabulary",
    members: { all: 3, source: 2 },
  },
  {
    file: "foliplus/js/control/LayerControl/ui/projection.ts",
    alias: "ZoomWarningKind",
    reason: "deferred single-file zoom-warning vocabulary",
    members: { payload: 1, policy: 1, row: 0 },
  },
  {
    file: "foliplus/js/core/event/producer.ts",
    alias: "ControlPayloadMode",
    reason: "deferred producer payload-mode vocabulary",
    members: { json: 0, void: 2 },
  },
  {
    file: "foliplus/js/core/layer/command/present.ts",
    alias: "ReconcileState",
    reason: "deferred reconcile-state vocabulary; distinct from PresenceState",
    members: { "no-op": 1, present: 3, "role-changed": 1, tombstone: 1 },
  },
  {
    file: "foliplus/js/core/layer/resolve/filterFeature.ts",
    alias: "FieldKind",
    reason: "deferred filter field-kind vocabulary",
    members: { boolean: 1, numeric: 2, string: 1 },
  },
  {
    file: "foliplus/js/core/mapApi.ts",
    alias: "MapApiFace",
    reason: "deferred map-API face vocabulary",
    members: { CONTRACT: 1, DATA: 1, PUBLIC_ACTION: 2, PUBLIC_READ: 1 },
  },
  {
    file: "foliplus/js/core/overlay/overlayRegistry.ts",
    alias: "OverlayPhase",
    reason: "DOM press-event phase names, not a domain tag table",
    members: { click: 8, mousedown: 8 },
  },
  {
    file: "foliplus/js/ui/checkbox.ts",
    alias: "TriState",
    reason: "deferred UI-local tri-state vocabulary",
    members: { checked: 5, indeterminate: 3, unchecked: 3 },
  },
];
