// test/js/guard/shared/uiLocalStateRegistry - the machine copy of the section
// 13.4 UI-local state classification: each state's disposition, owner and, for
// the persisted UI preferences, one line of evidence per criterion.
//
// The design note's table is prose; this file is its tracked copy so the guard
// can ask "is every persisted field classified" and "does every classification
// still name a real field or a real transient state". Non-persisted rows carry a
// reason instead of criteria: a transient state has no cross-session benefit to
// argue. The four criteria judge UI preferences only - user-content rows
// (renamedNames / layers) are classified by disposition and reason.

type UiLocalDisposition =
  "layer-doc-ui" | "layer-doc-intent" | "component-private" | "transient" | "derived";

type UiLocalStatus = "implemented" | "optional" | "not-persisted";

type UiLocalCriteria = {
  readonly crossSession: string;
  readonly stableIdentity: string;
  readonly intentOnly: string;
  readonly singleRecord: string;
};

type UiLocalState = {
  readonly state: string;
  readonly owner: string;
  readonly disposition: UiLocalDisposition;
  readonly status: UiLocalStatus;
  readonly criteria?: UiLocalCriteria;
  readonly reason: string;
};

/** States section 13.4.2 calls transient even when no module is scanned for them. */
const TRANSIENT_STATES = [
  "overlaySurface",
  "hoverHighlight",
  "dragSession",
  "scrollPosition",
  "debugSurface",
] as const;

const UI_LOCAL_STATES: readonly UiLocalState[] = [
  {
    state: "foldedRoles",
    owner: "control/LayerControl/persistence/controlState.ts",
    disposition: "layer-doc-ui",
    status: "implemented",
    criteria: {
      crossSession:
        "a role fold is repeated labour on every reopen, so remembering it has net benefit",
      stableIdentity: "role names are revalidated against ROLE_ORDER before restore",
      intentOnly: "a boolean fold opinion, never the row DOM class or its height",
      singleRecord: "layer_doc ui domain: one key per map, one version, one flush",
    },
    reason: "persisted UI preference (section 13.4.1 criteria 1-4)",
  },
  {
    state: "foldedFolders",
    owner: "control/LayerControl/persistence/controlState.ts",
    disposition: "layer-doc-ui",
    status: "implemented",
    criteria: {
      crossSession:
        "folder folds are repeated labour on every reopen, so remembering has net benefit",
      stableIdentity:
        "folder keys no longer in the order doc are dropped (pruneFolderFolds)",
      intentOnly: "a boolean fold opinion, never the rendered row geometry",
      singleRecord: "layer_doc ui domain: same record as foldedRoles, one version",
    },
    reason: "persisted UI preference (section 13.4.1 criteria 1-4)",
  },
  {
    state: "panelOpen",
    owner: "control/LayerControl/ui/panelOpen.ts",
    disposition: "layer-doc-ui",
    status: "implemented",
    criteria: {
      crossSession: "the panel open intent is expected on the next visit",
      stableIdentity: "a scalar boolean: no target identity to revalidate",
      intentOnly: "the user open/closed intent, not the panel DOM state",
      singleRecord:
        "layer_doc ui domain: same record, written through controlState.schedule",
    },
    reason: "persisted UI preference (section 13.4.1 criteria 1-4)",
  },
  {
    state: "activeLayerId",
    owner: "control/LayerControl/ui/listPanel/cursor.ts",
    disposition: "layer-doc-ui",
    status: "optional",
    criteria: {
      crossSession: "low priority: the active row is cheap to rebuild",
      stableIdentity:
        "must be revalidated by layer id; a missing layer falls back to no selection",
      intentOnly: "the selected row intent, never a DOM node reference",
      singleRecord: "layer_doc ui domain if implemented",
    },
    reason: "section 13.4.2 lists it as optional (low priority); not implemented",
  },
  {
    state: "renamedNames",
    owner: "core/layer/model/layerDoc/intent.ts",
    disposition: "layer-doc-intent",
    status: "implemented",
    reason: "user rename content in the layer_doc layers domain, not a UI preference",
  },
  {
    state: "layers",
    owner: "core/layer/model/layerDoc/intent.ts",
    disposition: "layer-doc-intent",
    status: "implemented",
    reason: "user-authored per-layer intent content, not a UI preference",
  },
  {
    state: "overlaySurface",
    owner: "control/LayerControl/ui/overlayPanel/index.ts",
    disposition: "transient",
    status: "not-persisted",
    reason: "bound to a layer and field; a rename or delete makes it a stale reference",
  },
  {
    state: "hoverHighlight",
    owner: "control/LayerControl/ui/listPanel/railState.ts",
    disposition: "transient",
    status: "not-persisted",
    reason: "a momentary visual state with no cross-session meaning",
  },
  {
    state: "dragSession",
    owner: "control/LayerControl/ui/listPanel/drag.ts",
    disposition: "transient",
    status: "not-persisted",
    reason: "a process-lifetime interaction; a refresh interruption is expected",
  },
  {
    state: "scrollPosition",
    owner: "control/LayerControl/ui/listPanel/listSurface.ts",
    disposition: "transient",
    status: "not-persisted",
    reason: "row count changes make a stored position meaningless",
  },
  {
    state: "searchQuery",
    owner: "control/SearchControl/logic/history.ts",
    disposition: "component-private",
    status: "not-persisted",
    reason: "SearchControl owns its own storage; it is not part of this record",
  },
  {
    state: "debugSurface",
    owner: "core/layer/query",
    disposition: "derived",
    status: "not-persisted",
    reason: "a read-only projection of the current state; never persisted",
  },
];

export { TRANSIENT_STATES, UI_LOCAL_STATES };
export type { UiLocalCriteria, UiLocalDisposition, UiLocalState, UiLocalStatus };
