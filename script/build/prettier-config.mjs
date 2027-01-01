// script/build/prettier-config — the repo Prettier config, resolved once for every emitter
/**
 * Emitters format their generated output through Prettier, and `format()` does
 * not load the repo config on its own: bare defaults would emit a file that
 * `format:check` rejects.
 *
 * The argument must be a *file* path, not a directory: `resolveConfig()` looks
 * up from the directory *containing* the path, so a directory argument skips
 * that directory. That once resolved a parent checkout's config locally and
 * nothing at all in CI, leaving `format()` on bare defaults. Anchoring on
 * package.json puts a file in the repo root, next to .prettierrc.cjs.
 *
 * Shared by every emitter instead of copied: the three copies could drift and
 * only one of them would be exercised.
 */
import { repoRoot } from "./build-path.mjs";
import { resolve } from "node:path";
import { resolveConfig } from "prettier";

const PRETTIER_OPTIONS =
  (await resolveConfig(resolve(repoRoot(import.meta.url), "package.json"), {
    editorconfig: false,
  })) ?? {};

export { PRETTIER_OPTIONS };
