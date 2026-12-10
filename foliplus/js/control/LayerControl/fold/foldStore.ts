// control/LayerControl/fold/foldStore — the one accessor and writer over the panel's fold stores.
//
// ListPanel owns the four fold maps (foldedRoles / foldedFolders and their
// author-default counterparts). Everything else — cursor, list rendering,
// drag, rail projection, reveal, the folder menu — reads or writes fold facts
// through these functions instead of reaching into the maps, so the priority
// chain (user opinion > author default > expanded) has exactly one
// implementation. The store is structural and every map is optional, so a
// partial test double that omits a mirror still reads as "no opinion".
import { effectiveFolderFolded, folderFoldKey } from "./folder.js";
import { effectiveRoleFolded } from "./role.js";

/** The fold maps a caller reads from — ListPanel satisfies this; every map is
 *  optional so a stub with no mirror reads as the built-in default. */
interface FoldStore {
  readonly foldedRoles?: Readonly<Record<string, boolean>>;
  readonly authorDefaultFoldedRoles?: Readonly<Record<string, boolean>>;
  readonly foldedFolders?: Readonly<Record<string, boolean>>;
  readonly authorFoldedFolders?: ReadonlySet<string>;
}

/** The four maps as the rows-model projection consumes them. */
interface FoldFacts {
  readonly intentRoles: Readonly<Record<string, boolean>>;
  readonly authorRoles: Readonly<Record<string, boolean>>;
  readonly authorFolders: ReadonlySet<string>;
  readonly intentFolders: Readonly<Record<string, boolean>>;
}

/** Effective fold state of one role header. */
const readRoleFold = (store: FoldStore, role: string): boolean =>
  effectiveRoleFolded(
    store.foldedRoles ?? {},
    store.authorDefaultFoldedRoles ?? {},
    role,
  );

/** Effective fold state of one folder row; name is the display name the row
 *  carries (the key is derived inside the resolver). */
const readFolderFold = (store: FoldStore, role: string, name: string): boolean =>
  effectiveFolderFolded(
    store.authorFoldedFolders ?? new Set(),
    store.foldedFolders ?? {},
    role,
    name,
  );

/** The four maps as fold facts, for the pure rows-model projection. */
const readFoldFacts = (store: FoldStore): FoldFacts => ({
  intentRoles: store.foldedRoles ?? {},
  authorRoles: store.authorDefaultFoldedRoles ?? {},
  authorFolders: store.authorFoldedFolders ?? new Set<string>(),
  intentFolders: store.foldedFolders ?? {},
});

/** Write one explicit user opinion (both directions — an explicit expand over
 *  an author fold stays distinguishable from "never touched"). */
const writeRoleFold = (
  store: { foldedRoles: Record<string, boolean> },
  role: string,
  folded: boolean,
): void => {
  store.foldedRoles[role] = folded;
};

/** Write one explicit folder opinion; the key goes through folderFoldKey so
 *  the user opinion and the author default compare on one vocabulary. */
const writeFolderFold = (
  store: { foldedFolders: Record<string, boolean> },
  role: string,
  name: string,
  folded: boolean,
): void => {
  store.foldedFolders[folderFoldKey(role, name)] = folded;
};

/** Whether the user holds an explicit role fold opinion (drives Reset). */
const hasRoleFoldOpinion = (store: FoldStore, role: string): boolean =>
  (store.foldedRoles ?? {})[role] !== undefined;

/** Whether the user holds an explicit folder fold opinion (drives Reset). */
const hasFolderFoldOpinion = (store: FoldStore, role: string, name: string): boolean =>
  (store.foldedFolders ?? {})[folderFoldKey(role, name)] !== undefined;

/** Drop the user's role fold opinion (Reset). Returns whether one existed. */
const clearRoleFold = (
  store: { foldedRoles: Record<string, boolean> },
  role: string,
): boolean => {
  if (store.foldedRoles[role] === undefined) return false;
  delete store.foldedRoles[role];
  return true;
};

/** Drop the user's folder fold opinion (Reset). Returns whether one existed. */
const clearFolderFold = (
  store: { foldedFolders: Record<string, boolean> },
  role: string,
  name: string,
): boolean => {
  const key = folderFoldKey(role, name);
  if (store.foldedFolders[key] === undefined) return false;
  delete store.foldedFolders[key];
  return true;
};

export {
  clearFolderFold,
  clearRoleFold,
  hasFolderFoldOpinion,
  hasRoleFoldOpinion,
  readFolderFold,
  readFoldFacts,
  readRoleFold,
  writeFolderFold,
  writeRoleFold,
};
