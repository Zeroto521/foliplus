// core/layer/model/kind — the node-kind and node-key-prefix vocabulary.
//
// The order document's node kinds and their key prefixes are single-source
// here; the engine and the view adapter must not spell a bare "layer" /
// "folder" / "group" literal or concatenate a "layer:"-style prefix by hand
// (guarded by test/js/guard/order-vocabulary.test.ts).
//
// ORDER_KIND_DESCRIPTOR is the kind registry: every kind fact in one table -
// key prefix, parent-to-child permission, role ownership, depth and z
// contribution, and the kind faces (projectRow / projectBranch / validate).
// The faces read and return model-level fragments only: the view adapter owns
// the shared row frame, so a model module never imports the view tier. A
// physical Leaflet container is a runtime fact (traverse/isGroupLayer) and is
// deliberately NOT a doc kind; the two vocabularies never mix.
import type { LayerRole } from "../role.js";

const ORDER_KIND = {
  LAYER: "layer",
  FOLDER: "folder",
  GROUP: "group",
} as const;

type OrderKind = (typeof ORDER_KIND)[keyof typeof ORDER_KIND];
type BranchKind = Exclude<OrderKind, typeof ORDER_KIND.LAYER>;

/** The node facts a kind face may read. Deliberately narrower than OrderNode
 *  so this model module does not depend on the document module. */
interface KindNode {
  readonly kind: OrderKind;
  readonly name?: string;
  readonly tombstone?: true;
  readonly role?: LayerRole;
}

/** The kind-owned fields of one panel row; the view adapter owns the shared
 *  frame (key, depth, parent, ancestors, sibling flag). */
interface KindRowFace {
  readonly name?: string;
  readonly hidden?: true;
}

/** The kind-owned fields of one branch block; the view adapter owns the
 *  frame around them. */
interface KindBranchFace {
  readonly name: string;
  readonly children: readonly string[];
}

/** A structural reason a node is illegal for its kind, or null when it is
 *  legal. Words, not sentences: the caller owns the message. */
type KindReason = "role-required" | "role-forbidden";

type KindDescriptor = {
  prefix: string;
  canContain: readonly OrderKind[];
  depthCost: 1;
  zContribution: "none";
  roleScoped: boolean;
  /** The row face this kind projects. */
  projectRow(node: KindNode): KindRowFace;
  /** The branch face, or null for a kind that never opens a branch. */
  projectBranch(node: KindNode, leaves: readonly string[]): KindBranchFace | null;
  /** The kind-owned structural validation. Parent/child permission stays
   *  canContain's; this is the field contract the document model states
   *  (a role is required on role-scoped kinds and forbidden elsewhere). */
  validate(node: KindNode): KindReason | null;
};

/** A leaf never opens a branch, but keeps the descriptor's two-argument
 *  signature so every kind answers the same call. */
const noBranch: KindDescriptor["projectBranch"] = () => null;

/** The single capability table for parent → child permission. Validation and
 *  cleanup consult this table; neither infers capacity from a DOM tree or a
 *  key prefix. The root level accepts every kind. */
/** Widen a permission list so a union of literal tuples never narrows
 *  .includes to never at the validation call site. */
const contains = (...children: OrderKind[]): readonly OrderKind[] => children;

const ORDER_KIND_DESCRIPTOR = {
  [ORDER_KIND.LAYER]: {
    prefix: "layer:",
    canContain: contains(),
    depthCost: 1,
    zContribution: "none",
    roleScoped: false,
    // The doc fact is the tombstone; the row fact is that it is not shown.
    projectRow: node => (node.tombstone === true ? { hidden: true } : {}),
    projectBranch: noBranch,
    validate: node => (node.role === undefined ? null : "role-forbidden"),
  },
  [ORDER_KIND.FOLDER]: {
    prefix: "folder:",
    canContain: contains(ORDER_KIND.LAYER),
    depthCost: 1,
    zContribution: "none",
    roleScoped: true,
    projectRow: node => (node.name === undefined ? {} : { name: node.name }),
    projectBranch: (node, leaves) => ({
      name: node.name ?? "",
      children: leaves,
    }),
    validate: node => (node.role === undefined ? "role-required" : null),
  },
  [ORDER_KIND.GROUP]: {
    prefix: "group:",
    canContain: contains(ORDER_KIND.LAYER, ORDER_KIND.GROUP),
    depthCost: 1,
    zContribution: "none",
    roleScoped: false,
    projectRow: node => (node.name === undefined ? {} : { name: node.name }),
    projectBranch: (node, leaves) => ({
      name: node.name ?? "",
      children: leaves,
    }),
    validate: node => (node.role === undefined ? null : "role-forbidden"),
  },
} as const satisfies Record<OrderKind, KindDescriptor>;

/** All kinds, in the fixed order used for key parsing and validation. */
const ORDER_KINDS: readonly OrderKind[] = Object.values(ORDER_KIND);

/** Upper-cased kind is the historical key spelling of NODE_KEY_PREFIX. */
type NodeKeyPrefix = { readonly [K in OrderKind as Uppercase<K>]: string };

/** The node-key prefix for each kind - DERIVED from the descriptor, never a
 *  second literal table. The one assertion covers Object.fromEntries losing
 *  the key correlation; the mapped type keeps the map total over ORDER_KIND. */
const NODE_KEY_PREFIX = Object.fromEntries(
  ORDER_KINDS.map(
    kind => [kind.toUpperCase(), ORDER_KIND_DESCRIPTOR[kind].prefix] as const,
  ),
) as NodeKeyPrefix;

/** Parse a node key through the descriptor's prefixes (one read seam). */
const kindOfKey = (key: string): OrderKind | null =>
  ORDER_KINDS.find(kind => key.startsWith(ORDER_KIND_DESCRIPTOR[kind].prefix)) ?? null;

/** The layer id encoded in a layer node key, or null when the key is not a
 *  layer key. The one decoder: no caller slices a key prefix by hand. */
const layerIdOf = (key: string): string | null =>
  key.startsWith(NODE_KEY_PREFIX.LAYER)
    ? key.slice(NODE_KEY_PREFIX.LAYER.length)
    : null;

/** The body after the group prefix ("role:entryKey"), or null when the key is
 *  not a group key. The one place that slices the group prefix. */
const groupBodyOf = (key: string): string | null =>
  kindOfKey(key) === ORDER_KIND.GROUP ? key.slice(NODE_KEY_PREFIX.GROUP.length) : null;

/** The role and entry key encoded in a group key, or null when the key is not a
 *  group key. Splits on the FIRST separator: the entry key is itself a branch
 *  key and may contain ':'. A separator-less body is preserved as a role with
 *  an empty entry key - the shape the document may already hold. */
const parseGroupKey = (key: string): { role: string; entryKey: string } | null => {
  const body = groupBodyOf(key);
  if (body === null) return null;
  const sep = body.indexOf(":");
  return sep < 0
    ? { role: body, entryKey: "" }
    : { role: body.slice(0, sep), entryKey: body.slice(sep + 1) };
};

/** A branch is a kind whose descriptor accepts at least one child kind.
 *
 *  This is the one leaf/branch face: a leaf is simply `!isBranchKind(kind)`.
 *  No caller compares a kind to `ORDER_KIND.LAYER` to ask the same question -
 *  that re-derives this table row by hand and drifts when a kind is added
 *  (pinned by test/js/guard/layer-kind-vocabulary.test.ts). */
const isBranchKind = (
  kind: OrderKind,
  table: typeof ORDER_KIND_DESCRIPTOR = ORDER_KIND_DESCRIPTOR,
): kind is BranchKind => table[kind]?.canContain.length > 0;

/** A leaf is a kind whose descriptor accepts no child kind - the complement of
 *  isBranchKind over the same table, so the two can never disagree. Takes the
 *  table as an argument for the same injection reason as isBranchKind. */
const isLeafKind = (
  kind: OrderKind,
  table: typeof ORDER_KIND_DESCRIPTOR = ORDER_KIND_DESCRIPTOR,
): kind is Exclude<OrderKind, BranchKind> => !isBranchKind(kind, table);

/** Narrow a kind-discriminated node to its leaf arm.
 *
 *  `isLeafKind` answers for a kind VALUE; a boolean cannot carry that answer
 *  into the parent object, so a caller that needs `entry.layer` after the test
 *  would have to compare the kind by hand again. This is the object-level form
 *  of the same face - it delegates to isLeafKind and owns no second table.
 *  Only meaningful for a union: on a single-interface node the extract is
 *  `never`, so use isLeafKind(node.kind) there instead. */
const isLeafNode = <T extends { readonly kind: OrderKind }>(
  node: T,
  table: typeof ORDER_KIND_DESCRIPTOR = ORDER_KIND_DESCRIPTOR,
): node is Extract<T, { readonly kind: typeof ORDER_KIND.LAYER }> =>
  isLeafKind(node.kind, table);

/** True when a kind's branch keys carry the folder prefix. Derived from the
 *  descriptor's prefix, the one spelling of a kind's node keys. */
const isFolderKind = (
  kind: OrderKind,
  table: typeof ORDER_KIND_DESCRIPTOR = ORDER_KIND_DESCRIPTOR,
): boolean => table[kind]?.prefix === NODE_KEY_PREFIX.FOLDER;

/** The doc node key of a branch entry: the descriptor's prefix plus the role
 *  and the verbatim entry key. The caller never re-tests the kind to choose a
 *  folder or group key. */
const branchDocKeyOf = (
  kind: BranchKind,
  role: string,
  entryKey: string,
  table: typeof ORDER_KIND_DESCRIPTOR = ORDER_KIND_DESCRIPTOR,
): string => `${table[kind].prefix}${role}:${entryKey}`;

export {
  ORDER_KIND,
  ORDER_KINDS,
  NODE_KEY_PREFIX,
  ORDER_KIND_DESCRIPTOR,
  isBranchKind,
  isFolderKind,
  isLeafKind,
  isLeafNode,
  branchDocKeyOf,
  kindOfKey,
  layerIdOf,
  parseGroupKey,
};
export type { BranchKind, OrderKind };
