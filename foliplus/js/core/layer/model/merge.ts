// core/layer/model/merge — merge the saved order document over the defaults.
// Transient home; no new logic here.
//
// The saved doc (user intent) wins per node: for every key the saved doc has, the
// saved node replaces the default node (rank / parent / name / hidden). Keys the
// saved doc has but the defaults do not are KEPT — a declared layer that has not
// registered yet (dormant) or a layer removed from CONF but still re-registerable
// (tombstone) must come back at its recorded position. The merged doc is sanitized
// (over-depth subtrees dropped) so an invalid saved parent chain cannot poison it.
import { type OrderDoc, sanitizeOrderDoc } from "./doc.js";
import { isValidRank, rankAfter, rankStart } from "./order.js";

/** The last valid rank across the saved doc; a hand-edited non-fractional rank
 *  is never fed to rankAfter (the default-only tail is clamped past valid ranks). */
const orderLastRank = (saved: OrderDoc): string => {
  let last = rankStart();
  for (const node of Object.values(saved.nodes)) {
    const rank = node.rank;
    // A hand-edited record can carry a non-empty rank that is not a fractional
    // key. Clamp it out of the ladder instead of throwing in rankAfter: the
    // saved node itself stays, only the default-only tail is re-ranked.
    if (isValidRank(rank) && rank > last) last = rank;
  }
  return last;
};

const mergeOrderDocs = (saved: OrderDoc, defaults: OrderDoc): OrderDoc => {
  const nodes: OrderDoc["nodes"] = { ...defaults.nodes };
  for (const [key, node] of Object.entries(saved.nodes)) {
    nodes[key] = node;
  }
  // A default-only node must not collide with a saved rank: the saved doc is
  // the user's intent, so its ranked slots come first and the defaults fill in
  // AFTER them (declaration order). Re-rank default-only nodes past the saved
  // nodes' ranks so a saved first slot (rankFirst) does not share a rank with
  // the declared first layer.
  const savedKeys = new Set(Object.keys(saved.nodes));
  const defaultOnly = Object.entries(nodes).filter(([k]) => !savedKeys.has(k));
  if (defaultOnly.length > 0) {
    let cursor = orderLastRank(saved);
    for (const [k, node] of defaultOnly) {
      cursor = rankAfter(cursor);
      nodes[k] = { ...node, rank: cursor };
    }
  }
  const merged: OrderDoc = { nodes };
  // merged is structurally valid (the saved doc was validated on load), so
  // sanitizeOrderDoc cannot return null here.
  return sanitizeOrderDoc(merged) as OrderDoc;
};

export { mergeOrderDocs };
