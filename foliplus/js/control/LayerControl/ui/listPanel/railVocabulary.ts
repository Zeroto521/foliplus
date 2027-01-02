// control/LayerControl/ui/listPanel/railVocabulary — Single-source row, rail-state, event, and DOM-attribute vocabulary.
import { ORDER_KIND, ORDER_KIND_DESCRIPTOR } from "#core/layer/index.js";

/** The document kind vocabulary, derived from the descriptor the panel already
 *  imports (its keys are exactly `OrderKind` by its `satisfies Record<...>`),
 *  so no second `typeof ORDER_KIND` derivation exists and no core-internal
 *  type path is imported. */
type OrderKind = keyof typeof ORDER_KIND_DESCRIPTOR;

/** Row kind = node kind plus the synthetic role header. Derived from the
 *  document vocabulary, so a new kind flows in without a second list.
 *  Nesting is expressed by parentKey/depth, never a fifth "child" kind. */
const rowKindsOf = <T extends Record<string, string>>(
  orderKinds: T,
): { readonly ROLE: "role" } & T => ({ ROLE: "role", ...orderKinds });

const ROW_KIND = rowKindsOf(ORDER_KIND);

type RowKind = (typeof ROW_KIND)[keyof typeof ROW_KIND];

/** The rail's inside-zone allow policy. The table is the only source of the
 *  strings: the union indexes it and every construction / compare uses its
 *  members. */
const RAIL_ALLOW = {
  ALL: "all",
  NONE: "none",
} as const;

type RailAllow = (typeof RAIL_ALLOW)[keyof typeof RAIL_ALLOW];

/** The row face of a document kind: `RowKind = OrderKind | "role"`, so the
 *  projection is identity today; it exists as the one door so the panel never
 *  re-tests a kind by hand. Exhaustiveness is pinned on the ROW_KIND type
 *  (see railVocabulary.test.ts), not on an injectable runtime table. */
const rowKindOf = (kind: OrderKind): RowKind => kind;

/** How the rail narrows the document's parent -> child capability for an
 *  inside-zone drop. The document descriptor is the capability; this policy is
 *  interaction only and can never widen it (pinned by railState.test.ts R1). */
const RAIL_INSIDE_POLICY: Readonly<
  Record<RowKind, { allow: RailAllow; reason: string }>
> = {
  [ROW_KIND.ROLE]: {
    allow: RAIL_ALLOW.NONE,
    reason: "synthetic header owns no doc node: nothing can join it",
  },
  [ROW_KIND.LAYER]: {
    allow: RAIL_ALLOW.ALL,
    reason: "the document model already answers: a leaf contains nothing",
  },
  [ROW_KIND.FOLDER]: {
    allow: RAIL_ALLOW.ALL,
    reason: "the document model is the answer",
  },
  [ROW_KIND.GROUP]: {
    allow: RAIL_ALLOW.NONE,
    reason: "group membership is physical, not a rail join",
  },
};

/** The descriptor shape the derivation needs, so a test can inject a fake
 *  table and prove this reads it instead of a copied literal. */
type ContainmentTable = Readonly<
  Record<Exclude<RowKind, "role">, { readonly canContain: readonly string[] }>
>;

/** The rail's inside-zone answer: the document capability narrowed by the rail
 *  policy. One function serves the row projection and the drop check, so the
 *  two cannot disagree. */
const railCanContain = (
  target: RowKind,
  table: ContainmentTable = ORDER_KIND_DESCRIPTOR,
): readonly RowKind[] => {
  const policy = RAIL_INSIDE_POLICY[target];
  if (target === ROW_KIND.ROLE || policy.allow === RAIL_ALLOW.NONE) return [];
  return table[target].canContain as readonly RowKind[];
};

/** Synthetic role-header keys are UI-local; layer/folder/group keys come from the order document. */
const ROW_KEY_PREFIX = {
  ROLE: "role:",
} as const;

type RowKeyPrefix = (typeof ROW_KEY_PREFIX)[keyof typeof ROW_KEY_PREFIX];

const RAIL_INTERACTION = {
  REST: "rest",
  HOVER: "hover",
  FOCUS: "focus",
  DRAG_SOURCE: "drag-source",
  DROP_VALID: "drop-valid",
  DROP_INVALID: "drop-invalid",
  HIDDEN: "hidden",
} as const;

type RailInteraction = (typeof RAIL_INTERACTION)[keyof typeof RAIL_INTERACTION];

const RAIL_FOLD = {
  NONE: "none",
  EXPANDED: "expanded",
  COLLAPSED: "collapsed",
  HIDDEN: "hidden",
} as const;

type RailFold = (typeof RAIL_FOLD)[keyof typeof RAIL_FOLD];

const RAIL_OCCUPANT = {
  ABSENT: "absent",
  HIDDEN: "hidden",
  SHOWN: "shown",
} as const;

type RailOccupant = (typeof RAIL_OCCUPANT)[keyof typeof RAIL_OCCUPANT];

const RAIL_DROP_ZONE = {
  BEFORE: "before",
  INSIDE: "inside",
  AFTER: "after",
} as const;

type RailDropZone = (typeof RAIL_DROP_ZONE)[keyof typeof RAIL_DROP_ZONE];

const RAIL_EVENT = {
  POINTER_OVER: "pointer-over",
  POINTER_OUT: "pointer-out",
  FOCUS_ROW: "focus-row",
  BLUR_ROW: "blur-row",
  FOCUS_PANEL: "focus-panel",
  BLUR_PANEL: "blur-panel",
  DRAG_START: "drag-start",
  DRAG_OVER: "drag-over",
  DRAG_CLEAR: "drag-clear",
  DRAG_END: "drag-end",
  PANEL_OPEN: "panel-open",
  PANEL_CLOSE: "panel-close",
  SET_FOLD: "set-fold",
} as const;

/** #1365 insertion-gap vocabulary. The adapter derives this channel from the same reducer snapshot. */
const RAIL_DROP_STATE = {
  SOURCE: "source",
  BEFORE: "before",
  AFTER: "after",
  JOIN: "join",
  REFUSE: "refuse",
} as const;

type RailDropState = (typeof RAIL_DROP_STATE)[keyof typeof RAIL_DROP_STATE];

const RAIL_PUSH = {
  TOP: "top",
  BOTTOM: "bottom",
} as const;

type RailPush = (typeof RAIL_PUSH)[keyof typeof RAIL_PUSH];

/** Why the reducer cleared a structurally illegal drop target. */
const RAIL_DROP_REJECTION = {
  SELF: "self",
  DESCENDANT: "descendant",
  HIDDEN: "hidden",
  CROSS_CONTAINER: "cross-container",
  CAPABILITY: "capability",
} as const;

type RailDropRejection = (typeof RAIL_DROP_REJECTION)[keyof typeof RAIL_DROP_REJECTION];

/** DOM contract shared by the future adapter, CSS, and browser probes. */
const RAIL_ATTRIBUTE = {
  INTERACTION: "data-foliplus-rail-interaction",
  GRIP: "data-foliplus-rail-grip",
  TREE: "data-foliplus-rail-tree",
  DEPTH: "data-foliplus-rail-depth",
  LAST: "data-foliplus-rail-last",
  STEMS: "data-foliplus-rail-stems",
  FOLD: "data-foliplus-rail-fold",
  HIDDEN_BY: "data-foliplus-rail-hidden-by",
  RAISED: "data-foliplus-rail-raised",
  DRAGGABLE: "data-foliplus-rail-draggable",
  FOLDABLE: "data-foliplus-rail-foldable",
  DROP: "data-foliplus-rail-drop",
  PANEL_FOCUS: "data-foliplus-rail-panel-focus",
  PUSH: "data-foliplus-rail-push",
  DRAG_FOLDED: "data-foliplus-rail-drag-folded",
} as const;

type RailAttribute = (typeof RAIL_ATTRIBUTE)[keyof typeof RAIL_ATTRIBUTE];

export type {
  RailAttribute,
  RailDropRejection,
  RailDropState,
  RailDropZone,
  RailFold,
  RailInteraction,
  RailOccupant,
  RailPush,
  RowKeyPrefix,
  RowKind,
};
export {
  RAIL_ATTRIBUTE,
  RAIL_DROP_REJECTION,
  RAIL_DROP_STATE,
  RAIL_DROP_ZONE,
  RAIL_EVENT,
  RAIL_FOLD,
  RAIL_INTERACTION,
  RAIL_OCCUPANT,
  RAIL_PUSH,
  ROW_KEY_PREFIX,
  ROW_KIND,
  railCanContain,
  rowKindOf,
};
