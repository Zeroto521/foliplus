// test/js/guard/shared/depthClampCheck — an over-depth order doc and the depth invariant.
//
// The fixture is a shape no legal write creates but a stale or hand-edited doc
// can. The checker is the post-clamp invariant, so the same predicate proves
// both that the clamp output is clean and that the checker can report on an
// unclamped input.
import {
  ORDER_KIND,
  ORDER_MAX_DEPTH,
  type OrderDoc,
  layerKeyOf,
  orderDepth,
} from "#core/layer/index.js";

/** f(1) -> g(2) -> h(3) -> x(4): the leaf sits one level past the render cap. */
const overDepthDoc = (): OrderDoc => ({
  nodes: {
    "folder:overlay:f": {
      kind: ORDER_KIND.FOLDER,
      parent: null,
      rank: "a0",
      name: "F",
      role: "overlay",
    },
    "folder:overlay:g": {
      kind: ORDER_KIND.FOLDER,
      parent: "folder:overlay:f",
      rank: "a0",
      name: "G",
      role: "overlay",
    },
    "folder:overlay:h": {
      kind: ORDER_KIND.FOLDER,
      parent: "folder:overlay:g",
      rank: "a0",
      name: "H",
      role: "overlay",
    },
    [layerKeyOf("x")]: {
      kind: ORDER_KIND.LAYER,
      parent: "folder:overlay:h",
      rank: "a0",
    },
    [layerKeyOf("a")]: {
      kind: ORDER_KIND.LAYER,
      parent: null,
      rank: "a1",
    },
  },
});

/** Every node deeper than the render cap, in key order. */
const overDepthKeys = (doc: OrderDoc): string[] =>
  Object.keys(doc.nodes).filter(key => orderDepth(doc, key) > ORDER_MAX_DEPTH);

export { overDepthDoc, overDepthKeys };
