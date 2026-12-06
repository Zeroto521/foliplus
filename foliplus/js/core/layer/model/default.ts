// core/layer/model/default — build the default order document from declarations.
// Transient home; no new logic here.
//
// The default is a pure function of CONF.data (declaration order): each layer gets
// a rank by its declaration index, so the default layout is independent of the JS
// bundle execution / registration order (design note: the default rank comes from
// the declaration order, not the registration order). A declared folder becomes a
// folder node at the position of its first member; members nest under it. A root
// layer without a folder declaration has no declared folder to own its placement;
// its rank still follows the declaration index, i.e. the folium registration order,
// and the node carries PLACEMENT_SOURCE.DECLARED (the foliplus read-time fact).
// "author" is reserved for genuinely folium-native facts, not for this projection.
import type { LayerRole } from "../role.js";
import {
  type OrderDoc,
  type OrderNode,
  PLACEMENT_SOURCE,
  folderDocKey,
} from "./doc.js";
import { normalizeFolderName } from "./folderName.js";
import { NODE_KEY_PREFIX, ORDER_KIND } from "./kind.js";
import { rankAfter, rankStart } from "./order.js";

/** One layer declaration as the panel receives it (CONF.data row, folded). */
interface LayerDeclaration {
  id: string;
  role: LayerRole;
  /** Author-declared folder display spelling (null = root). */
  folder?: string | null;
}

/** The normalized folder name: the spelling two names are matched by, and the
 *  name a NEW folder's key is built from (NFC + whitespace fold + casefold, see
 *  {@link normalizeFolderName}). It is NOT a folder's identity - a rename keeps
 *  the stored key - so it must not be used to look an existing folder up
 *  (folderKeyByName owns that). The normalization is a document-model fact, not
 *  a UI one, so it reuses the single source rather than folding a second copy. */
const folderKeyOf = (name: string): string => normalizeFolderName(name);

/** The doc node key for a layer id. */
const layerKeyOf = (id: string): string => `${NODE_KEY_PREFIX.LAYER}${id}`;

/** Build the default document from CONF.data declaration order. Folders are
 *  created at the position of their first member; a layer's rank encodes its
 *  declaration index, so a late registration lands at its default slot (design note: a late registration lands at its declared slot, not at the end). */
const defaultDoc = (declarations: readonly LayerDeclaration[]): OrderDoc => {
  const nodes: Record<string, OrderNode> = {};
  const rootOrder: string[] = [];
  const folderOrder = new Map<string, string[]>();
  const appendRoot = (key: string, node: Omit<OrderNode, "rank">): void => {
    const prev =
      rootOrder.length > 0 ? nodes[rootOrder[rootOrder.length - 1]].rank : null;
    const rank = prev === null ? rankStart() : rankAfter(prev);
    nodes[key] = { ...node, rank };
    rootOrder.push(key);
  };
  const appendChild = (
    folderKey: string,
    key: string,
    node: Omit<OrderNode, "rank">,
  ): void => {
    const order = folderOrder.get(folderKey) ?? [];
    const prev = order.length > 0 ? nodes[order[order.length - 1]].rank : null;
    const rank = prev === null ? rankStart() : rankAfter(prev);
    nodes[key] = { ...node, rank };
    order.push(key);
    folderOrder.set(folderKey, order);
  };
  for (const decl of declarations) {
    const key = layerKeyOf(decl.id);
    if (nodes[key] !== undefined) continue;
    if (decl.folder && folderKeyOf(decl.folder) !== "") {
      const folderKey = folderDocKey(decl.role, folderKeyOf(decl.folder));
      if (nodes[folderKey] === undefined) {
        appendRoot(folderKey, {
          kind: ORDER_KIND.FOLDER,
          parent: null,
          name: decl.folder,
          role: decl.role,
          assignment: PLACEMENT_SOURCE.DECLARED,
        });
      }
      appendChild(folderKey, key, {
        kind: ORDER_KIND.LAYER,
        parent: folderKey,
        assignment: PLACEMENT_SOURCE.DECLARED,
      });
    } else {
      appendRoot(key, {
        kind: ORDER_KIND.LAYER,
        parent: null,
        assignment: PLACEMENT_SOURCE.DECLARED,
      });
    }
  }
  return { nodes };
};

export type { LayerDeclaration };

export { folderKeyOf, layerKeyOf, defaultDoc };
