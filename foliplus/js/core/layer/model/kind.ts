// core/layer/model/kind — the node-kind and node-key-prefix vocabulary.
//
// The order document's node kinds and their key prefixes are single-source
// here; the engine and the view adapter must not spell a bare "layer" /
// "folder" / "group" literal or concatenate a "layer:"-style prefix by hand
// (guarded by test/js/guard/order-vocabulary.test.ts).
//
// ORDER_KIND_DESCRIPTOR is the kind registry: the declarative facts every
// read path shares (key prefix, parent-to-child permission, role ownership, depth
// and z contribution). Projection functions (projectRow/projectBranch) stay in
// resolve/tree.ts — a model module must not import the view tier. A physical
// Leaflet container is a runtime fact (traverse/isGroupLayer) and is deliberately
// NOT a doc kind; the two vocabularies never mix.
const ORDER_KIND = {
  LAYER: "layer",
  FOLDER: "folder",
  GROUP: "group",
} as const;

type OrderKind = (typeof ORDER_KIND)[keyof typeof ORDER_KIND];
type BranchKind = Exclude<OrderKind, typeof ORDER_KIND.LAYER>;

type KindDescriptor = {
  prefix: string;
  canContain: readonly OrderKind[];
  depthCost: 1;
  zContribution: "none";
  roleScoped: boolean;
};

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
  },
  [ORDER_KIND.FOLDER]: {
    prefix: "folder:",
    canContain: contains(ORDER_KIND.LAYER),
    depthCost: 1,
    zContribution: "none",
    roleScoped: true,
  },
  [ORDER_KIND.GROUP]: {
    prefix: "group:",
    canContain: contains(ORDER_KIND.LAYER, ORDER_KIND.GROUP),
    depthCost: 1,
    zContribution: "none",
    roleScoped: false,
  },
} as const satisfies Record<OrderKind, KindDescriptor>;

/** All kinds, in the fixed order used for key parsing and validation. */
const ORDER_KINDS: readonly OrderKind[] = Object.values(ORDER_KIND);

/** The node-key prefix for each kind — DERIVED from the descriptor, never a
 *  second literal table. */
const NODE_KEY_PREFIX = {
  LAYER: ORDER_KIND_DESCRIPTOR[ORDER_KIND.LAYER].prefix,
  FOLDER: ORDER_KIND_DESCRIPTOR[ORDER_KIND.FOLDER].prefix,
  GROUP: ORDER_KIND_DESCRIPTOR[ORDER_KIND.GROUP].prefix,
} as const;

/** Parse a node key through the descriptor's prefixes (one read seam). */
const kindOfKey = (key: string): OrderKind | null =>
  ORDER_KINDS.find(kind => key.startsWith(ORDER_KIND_DESCRIPTOR[kind].prefix)) ?? null;

/** The layer id encoded in a layer node key, or null when the key is not a
 *  layer key. The one decoder: no caller slices a key prefix by hand. */
const layerIdOf = (key: string): string | null =>
  key.startsWith(NODE_KEY_PREFIX.LAYER)
    ? key.slice(NODE_KEY_PREFIX.LAYER.length)
    : null;

/** The doc node key of a group branch: role-scoped, entry key verbatim. */
const groupKeyOf = (role: string, entryKey: string): string =>
  `${NODE_KEY_PREFIX.GROUP}${role}:${entryKey}`;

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

/** A branch is a kind whose descriptor accepts at least one child kind. */
const isBranchKind = (kind: OrderKind): kind is BranchKind =>
  ORDER_KIND_DESCRIPTOR[kind]?.canContain.length > 0;

export {
  ORDER_KIND,
  ORDER_KINDS,
  NODE_KEY_PREFIX,
  ORDER_KIND_DESCRIPTOR,
  isBranchKind,
  groupBodyOf,
  groupKeyOf,
  kindOfKey,
  layerIdOf,
  parseGroupKey,
};
export type { BranchKind, OrderKind };
