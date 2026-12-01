// core/layer/search — pure text search over the public LayerView projection.
//
// Layer view rows are read-only; this module indexes the layer-only identity
// (id) and ranks deterministic prefix tiers. No DOM, no hints, no map calls.
import type { LayerView } from "./query/type.js";

// The captured author name has exactly one authoritative writer (the
// registry); a consumer projection copies it through this computed key.
const AUTHOR_NAME_KEY = "authorName" as const;

type LayerMatchTier = "name" | "authorName" | "path" | "id" | "substring";

interface LayerSearchEntry {
  readonly id: string;
  readonly name: string;
  readonly role: string;
  readonly authorName?: string;
  readonly path: readonly string[];
  readonly order: number;
}

interface LayerMatch {
  readonly entry: LayerSearchEntry;
  readonly matchedBy: LayerMatchTier;
}

/** Unicode casefold + trim + full-width punctuation normalization. No regex,
 *  no fuzzy distance: the layer index is a deterministic, local lookup. */
const normalizeLayerQuery = (raw: string): string =>
  raw.normalize("NFKC").trim().toLocaleLowerCase();

/** One index build per LAYER_VIEW_CHANGE. Only rows with a public layer id
 *  are searchable; folders/groups carry their names on each layer's path. */
const buildLayerSearchIndex = (view: LayerView): readonly LayerSearchEntry[] =>
  view.rows
    .filter(row => row.id !== undefined)
    .map(row => ({
      id: row.id!,
      name: row.name,
      role: row.role,
      ...(row[AUTHOR_NAME_KEY] === undefined
        ? {}
        : { [AUTHOR_NAME_KEY]: row[AUTHOR_NAME_KEY] }),
      path: row.path,
      order: row.order,
    }));

const tierOf = (entry: LayerSearchEntry, q: string): LayerMatchTier | null => {
  // Both sides of every comparison go through the same normalizer: a query
  // typed in half-width form must find a full-width registered name (and vice
  // versa), for name, author name, path components and id alike.
  const name = normalizeLayerQuery(entry.name);
  const author = entry.authorName && normalizeLayerQuery(entry.authorName);
  const path = entry.path.map(normalizeLayerQuery);
  const id = normalizeLayerQuery(entry.id);
  if (name.startsWith(q)) return "name";
  if (author?.startsWith(q)) return "authorName";
  if (path.some(part => part.startsWith(q))) return "path";
  if (id.startsWith(q)) return "id";
  if (
    name.includes(q) ||
    author?.includes(q) ||
    path.some(part => part.includes(q)) ||
    id.includes(q)
  ) {
    return "substring";
  }
  return null;
};

const TIER: Record<LayerMatchTier, number> = {
  name: 0,
  [AUTHOR_NAME_KEY]: 1,
  path: 2,
  id: 3,
  substring: 4,
};

/** Prefix tiers first, stable within a tier by the supplied view order. */
const rankLayerSearch = (
  index: readonly LayerSearchEntry[],
  raw: string,
  cap: number,
): readonly LayerMatch[] => {
  const q = normalizeLayerQuery(raw);
  if (!q) {
    return index.map(entry => ({ entry, matchedBy: "name" as const })).slice(0, cap);
  }
  const found: Array<LayerMatch & { order: number }> = [];
  for (const entry of index) {
    const matchedBy = tierOf(entry, q);
    if (matchedBy) found.push({ entry, matchedBy, order: entry.order });
  }
  found.sort((a, b) => TIER[a.matchedBy] - TIER[b.matchedBy] || a.order - b.order);
  return found.slice(0, cap);
};

/** The one dispatch payload for click-reveal and Enter-toggle. */
const layerVisibilityCommand = (id: string, visible: boolean) =>
  ({
    kind: "visibility",
    id,
    visible,
    uiIntent: "reveal",
    source: "search",
  }) as const;

export {
  buildLayerSearchIndex,
  layerVisibilityCommand,
  normalizeLayerQuery,
  rankLayerSearch,
};
export type { LayerMatch, LayerMatchTier, LayerSearchEntry };
