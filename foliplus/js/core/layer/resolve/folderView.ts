// core/layer/resolve/folderView — the read-only folder layout view derived from the order doc.
//
// The order document (core/layer/model + core/layer/command) is the single order source; this module is the
// READ-side projection the panel consumes (the resolve facade derives a FolderView
// from the doc, and the controller holds it as the derived mirror). It owns:
//   - the FolderView / FolderEntry / FolderMember view shapes,
//   - the pure read helpers over a layout (folderOf / folderKeysOfRole /
//     nextFolderDefaultName / folderEntries / rootLayerEntry).
//
// There is NO persistence here: the order doc is persisted (model/layerDoc/order),
// the layout mirror is never written, and a folder's create / rename / delete /
// move now goes through the core/layer/command commands + applyOrder.
//
// A folder's identity is the order doc's node key, which a rename never
// rewrites; the display name is the node's name. normalize = NFC → whitespace
// fold → trim → lowercase (locale-independent) is the name spelling used for
// matching and for the key a NEW folder is created under. displayName =
// first-seen original (trim only) — never used for identity / sort / store.
import { layerKeyOf } from "../model/default.js";
import { FOLDER_NAME_MAX, normalizeFolderName } from "../model/folderName.js";
import { NODE_KEY_PREFIX } from "../model/kind.js";
import type { LayerRecord } from "../model/layer.js";
import type { LayerRole } from "../role.js";

/** One folder identity entry: stable key + the display name a rename rewrites
 *  (rename never touches the key — see the order command). */
interface FolderEntry {
  /** The stable doc key (bare form); a rename never rewrites it. */
  readonly key: string;
  /** The display spelling (trim only); the first-seen spelling wins. */
  readonly name: string;
}

/** One member assignment. `folder` is the identity KEY (not the display
 *  spelling); an empty string is the materialised ROOT pin — a user action
 *  that returns a layer to root even when the author declared a folder. */
interface FolderMember {
  readonly role: LayerRole;
  readonly folder: string;
}

/** The derived folder layout view. The controller builds it from the order doc
 *  (resolveOrderView) and never persists it; folder identity, branch order and
 *  member assignment are projections of the doc's node tree. */
interface FolderView {
  /** Folder identity directory: stable keys + display names. */
  readonly folders: readonly FolderEntry[];
  /** Per-role ordered folder key array = branch order (the order is the truth:
   *  a drag re-writes the doc, and this mirror re-projects it). */
  readonly order: Readonly<Partial<Record<LayerRole, readonly string[]>>>;
  /** layerId → assignment (derived from the doc's node parent). */
  readonly members: Readonly<Record<string, FolderMember>>;
}

/** Prefix that marks a ROOT-LAYER entry in a role's branch order.
 *
 *  A branch order entry is either a folder key or `layer:<id>`. Root layers
 *  used to be appended after every folder branch, so a layer could never sit
 *  between two folders; carrying the layer in the order is what makes that
 *  position expressible. The prefix keeps the two namespaces apart — a folder
 *  may legally be named like a layer id. */
const rootLayerEntry = (layerId: string): string => layerKeyOf(layerId);

const isRootLayerEntry = (entry: string): boolean =>
  entry.startsWith(NODE_KEY_PREFIX.LAYER);

/** The folder keys of a branch order, with the root-layer entries removed. */
const folderEntries = (order: readonly string[]): string[] =>
  order.filter(entry => !isRootLayerEntry(entry));

/** Resolve a layer's effective folder assignment from the layout. A derived
 *  members entry is the single source of truth (an empty string = materialised
 *  root); only when NO members entry exists does the author's declaration seed
 *  the assignment.
 *
 *  The fallback is a SEED, not a branch lookup: it returns the normalized
 *  declaration spelling, i.e. the key a folder created under that name would
 *  have. It deliberately does not resolve by current display name (a renamed
 *  branch keeps its old key, so declaring the NEW name yields a key no branch
 *  holds) and does not apply folderKeyByName's duplicate tie-break. Once the
 *  doc has a members entry for the layer, that entry wins and these cases are
 *  gone; the panel's reference resolution (folderKeyOfRef) owns the by-name
 *  question. */
const folderOf = (layout: FolderView, layer: LayerRecord): string | null => {
  const assigned = layout.members[layer.id];
  const folder = assigned !== undefined ? assigned.folder : (layer.folder ?? "");
  // The folder's IDENTITY is its normalized key: order, folders and every
  // branch map are keyed by it, so a raw author spelling ("Roads") must never
  // leak out of here — a caller comparing it to a key would silently miss the
  // layer.
  return folder === "" ? null : normalizeFolderName(folder);
};

/** Every folder key one role holds: its branch order plus its live member
 *  assignments, unioned. An empty folder (created but not yet holding a layer)
 *  is in the order; an author-declared folder the user has not touched is only
 *  in `members`. Reading one of the two would miss the other. */
const folderKeysOfRole = (layout: FolderView, role: LayerRole): string[] => {
  const keys = new Set<string>(folderEntries(layout.order[role] ?? []));
  for (const m of Object.values(layout.members)) {
    if (m.role === role && m.folder) keys.add(m.folder);
  }
  return [...keys];
};

/** The default name for a new folder: `base`, or the smallest free ordinal
 *  suffix so a second create never collides with the first. */
const nextFolderDefaultName = (
  layout: FolderView,
  role: LayerRole,
  base: string,
): string => {
  // Occupied identities: the branch keys plus the display spellings of the
  // folders this role holds. A rename never rewrites the key but changes the
  // display name, so a fresh folder whose base equals a renamed branch's
  // current spelling would collide even though no key matches.
  const taken = new Set(folderKeysOfRole(layout, role));
  for (const folder of layout.folders) {
    if (taken.has(folder.key)) taken.add(normalizeFolderName(folder.name));
  }
  if (!taken.has(normalizeFolderName(base))) return base;
  // Bounded by construction: `taken.size + 1` distinct candidates cannot all
  // be taken, so the loop provably terminates instead of relying on "it will
  // run out eventually". The stem is shortened to leave room for the suffix —
  // a base near FOLDER_NAME_MAX would otherwise produce an over-long candidate
  // that createFolder rejects as `too-long`, and "new folder" would look like
  // it did nothing.
  for (let n = 2; n <= taken.size + 2; n += 1) {
    const suffix = ` ${n}`;
    const room = FOLDER_NAME_MAX - [...suffix].length;
    const stem = [...base].slice(0, room).join("").trimEnd();
    const candidate = `${stem}${suffix}`;
    if (!taken.has(normalizeFolderName(candidate))) return candidate;
  }
  // unreachable: the range holds `taken.size + 1` distinct candidates while
  // `taken` holds `taken.size` keys, so one candidate is always free.
  /* v8 ignore next */
  return base;
};

/** Group one role's folder members into branches, keyed by normalize(name).
 *  `registryEntries` is the WHOLE registry in anchor order; the branch anchor
 *  is the member's GLOBAL index in it (not a per-role index), matching
 *  invariant 3's `rail@1 / Roads@3 / Roads@7` shape.
 *
 *  The member assignment is read from `members[layerId]` when present — the
 *  single source of truth once a layout exists — and falls back to the
 *  author's `layerInfo.folder` declaration ONLY when the layout has no entry
 *  for that layer (the seed rule). A persisted assignment never loses to an
 *  author declaration. */
export {
  folderEntries,
  folderKeysOfRole,
  folderOf,
  nextFolderDefaultName,
  rootLayerEntry,
};
export type { FolderView };
