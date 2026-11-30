// core/layer/model/kind — the node-kind and node-key-prefix vocabulary.
//
// The order document's node kinds and their key prefixes are single-source
// here; the engine and the view adapter must not spell a bare "layer" /
// "folder" / "group" literal or concatenate a "layer:"-style prefix by hand
// (guarded by test/js/guard/order-vocabulary.test.ts).
const ORDER_KIND = {
  LAYER: "layer",
  FOLDER: "folder",
  GROUP: "group",
} as const;

type OrderKind = (typeof ORDER_KIND)[keyof typeof ORDER_KIND];

/** The single capability table for parent → child permission. Validation and
 *  cleanup consult this table; neither infers capacity from a DOM tree or a
 *  key prefix. The root level accepts every kind. */
const ORDER_KIND_DESCRIPTOR: Record<OrderKind, { canContain: readonly OrderKind[] }> = {
  [ORDER_KIND.LAYER]: { canContain: [] },
  [ORDER_KIND.FOLDER]: { canContain: [ORDER_KIND.LAYER] },
  [ORDER_KIND.GROUP]: { canContain: [ORDER_KIND.LAYER, ORDER_KIND.GROUP] },
};

/** The node-key prefix for each kind (a layer key is "layer:<id>"). */
const NODE_KEY_PREFIX = {
  LAYER: "layer:",
  FOLDER: "folder:",
  GROUP: "group:",
} as const;

export { ORDER_KIND, NODE_KEY_PREFIX, ORDER_KIND_DESCRIPTOR };
export type { OrderKind };
