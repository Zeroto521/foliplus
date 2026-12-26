import { walkFiles } from "./kit/sourceScan.js";
import { readFileSync, readdirSync, statSync } from "fs";
import { join, relative, resolve } from "path";
import { describe, expect, it } from "vitest";

// File-header drift guard.
//
// Canonical header: `// <rel> — <one-line description>` where <rel> is the module path
// relative to foliplus/js (no .ts extension). Barrel files (index.ts) and
// runtime/index.ts are exempt.
//
// The registry (file-header.canonical.json) lists every file that MUST carry the
// canonical header. Every non-barrel .ts module under foliplus/js/ is
// registered and checked the same way: a new module MUST be added to the
// registry, and the completeness assertion below fails when one is forgotten.
// (The tiers converged in passes — platform/ui top level first, then the
// whole core/ tree after ten headers named paths that do not exist, then
// control/ plus the js root files — until the registry covered the tree.)
//
// Why a registry and not git diff: CI checks out a shallow history (fetch-depth
// 1), so `git diff base...HEAD` cannot see which files are new. The registry is
// the stable, CI-safe source of truth for "must be canonical".
//
// script/ follows the same convention anchored at the repo root: the first line
// (line 1, or line 2 after a shebang) is `// script/<rel> — <desc>` with <rel> the
// module path from the repo root with no .mjs extension. The tooling is the code
// with the fewest readers — a reader arrives at a 500-line gate script with nothing
// to orient them — so its header is the only place that says what the file is FOR.
// There is no allow-list here: the directory is finite, every module is shipped
// tooling, and a new script without a header fails immediately.
const REPO_ROOT = resolve(".");
const JS_DIR = resolve(REPO_ROOT, "foliplus/js");
const REGISTRY_PATH = resolve(REPO_ROOT, "test/js/guard/file-header.canonical.json");

function readRegistry(): string[] {
  const raw = readFileSync(REGISTRY_PATH, "utf8");
  return JSON.parse(raw) as string[];
}

/** Stat the file, treating any error (ENOENT, EACCES, race-delete) as
 *  "not a file". The caller reports a readable problem string instead of
 *  letting the stat exception escape as an opaque stack trace. */
function isRegisteredPathAFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/** Check one registered path and push a problem string if it is missing.
 *  Returns true when the caller should continue to header checks. */
function isFileOrReport(file: string, rel: string, problems: string[]): boolean {
  if (!isRegisteredPathAFile(file)) {
    problems.push(`${rel}: registered but the file does not exist (stale entry)`);
    return false;
  }
  return true;
}

/** One file's canonical-header problem, judged from the text alone.
 *
 *  This used to also parse the module with `ts.createSourceFile` to prove the
 *  header was the *leading comment* of the first statement. That was redundant:
 *  once line 1 must literally be `// <rel> — <desc>`, it cannot be anything but
 *  the leading comment (there is no line above it), and a module whose first
 *  line is code or blank already fails the same assertion. The parse cost an
 *  AST per registered module — the load-sensitive 10 s timeout this guard kept
 *  hitting under coverage — so it is gone; the "header pushed to line 2" case
 *  is pinned in the tests below. */
function headerProblem(text: string, rel: string): string | null {
  const first = text.split(/\r?\n/, 1)[0] ?? "";
  const escaped = rel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`^// ${escaped} — .+`);
  if (pattern.test(first)) return null;
  return `first line is not "// ${rel} — <desc>": ${JSON.stringify(first)}`;
}

/** Check every registered rel path: report any that are missing, then any
 *  whose header is not canonical. Exported so the stale-entry branch is
 *  testable with a synthetic registry that names a file that does not exist
 *  (the crash-in-the-wild shape #989 hit). */
export function checkRegistryEntries(registry: string[]): string[] {
  const problems: string[] = [];
  for (const rel of registry) {
    const file = join(JS_DIR, `${rel}.ts`);
    if (!isFileOrReport(file, rel, problems)) continue;
    const problem = headerProblem(readFileSync(file, "utf8"), rel);
    if (problem) problems.push(`${rel}: ${problem}`);
  }
  return problems;
}

describe("file headers follow the canonical form", () => {
  it("every registered file exists and carries the canonical header", () => {
    expect(checkRegistryEntries(readRegistry())).toEqual([]);
  });

  it("rejects a header that is not on the first line", () => {
    const rel = "platform/color";
    expect(headerProblem("// platform/color — colors.\n", rel)).toBeNull();
    // The removed AST branch proved "leading comment"; the first-line rule
    // alone already catches everything that branch was protecting against: a
    // blank line, an import, or a shebang pushes the header down and the first
    // line no longer matches. These are the cases that branch existed for.
    expect(headerProblem("\n// platform/color — colors.\n", rel)).toMatch(
      /first line is not/,
    );
    expect(
      headerProblem('import x from "y";\n// platform/color — colors.\n', rel),
    ).toMatch(/first line is not/);
    expect(headerProblem("#!/usr/bin/env node\n// platform/color — c.\n", rel)).toMatch(
      /first line is not/,
    );
    expect(headerProblem("// platform/color — \n", rel)).toMatch(/first line is not/);
    expect(headerProblem("// platform/other — colors.\n", rel)).toMatch(
      /first line is not/,
    );
  });

  it("reports a stale registry entry by path + 'does not exist', not ENOENT", () => {
    // The regression: a registry entry whose file was deleted used to escape
    // as a raw statSync ENOENT stack. The guard must name the path and say
    // the file does not exist instead.
    const rel = "core/layer/filterOwnerGone";
    expect(checkRegistryEntries([rel])).toEqual([
      `${rel}: registered but the file does not exist (stale entry)`,
    ]);
  });

  it("every non-barrel foliplus/js module is registered", () => {
    // The whole-tree pass: platform/ui top level, then core/, then control/
    // plus the js root files converged one tier at a time (each pass found
    // headers naming paths that do not exist, or no header at all). The
    // registry is now the whole tree, so a new module anywhere under
    // foliplus/js that forgets its entry fails here.
    const registry = new Set(readRegistry());
    const missing: string[] = [];
    for (const file of walkFiles(JS_DIR, { extensions: [".ts"] })) {
      if (file.split(/[\\/]/).pop() === "index.ts") continue;
      const rel = relative(JS_DIR, file).split("\\").join("/").replace(/\.ts$/, "");
      if (!registry.has(rel)) missing.push(rel);
    }
    expect(missing).toEqual([]);
  });

  it("registry has no stale entries", () => {
    const registry = readRegistry();
    const missing: string[] = [];
    for (const rel of registry) {
      if (!isRegisteredPathAFile(join(JS_DIR, `${rel}.ts`))) missing.push(rel);
    }
    expect(missing).toEqual([]);
  });
});

// ── script/ tooling ─────────────────────────────────────────────────────────
//
// The repo-root tooling carries the same header, anchored at the repo root:
// line 1 (line 2 after a shebang) is `// script/<rel> — <desc>`, <rel> being
// the module path from the root with no .mjs extension. The tooling is the
// code with the fewest readers — a gate script has no imports to orient one —
// so this header is the only statement of what the file is FOR. No registry:
// every module under script/ is shipped tooling, so the whole directory is
// scanned. script/sonda is generated build output, not tooling, and is skipped.

const SCRIPT_DIR = resolve(REPO_ROOT, "script");

/** Sorted .mjs modules under script/, skipping generated report output. */
const scriptModules = (dir = SCRIPT_DIR): string[] =>
  [...walkFiles(dir, { skip: new Set(["sonda"]), extensions: [".mjs"] })].sort();

/** The problem with one script module's header, or null when it is canonical.
 *  Pure over the file text so the shebang and stale-path cases are testable. */
function scriptHeaderProblem(text: string, rel: string): string | null {
  const lines = text.split(/\r?\n/);
  const at = lines[0]?.startsWith("#!") ? 1 : 0;
  const expected = `// ${rel} — `;
  const line = lines[at] ?? "";
  if (!line.startsWith(expected)) {
    return `line ${at + 1} is not "// ${rel} — <desc>": ${JSON.stringify(line)}`;
  }
  if (line.slice(expected.length).trim().length === 0) {
    return `line ${at + 1} has no description after the em dash`;
  }
  return null;
}

describe("script/ headers follow the canonical form", () => {
  it("every script module carries the canonical header", () => {
    const problems: string[] = [];
    for (const file of scriptModules()) {
      const rel = relative(REPO_ROOT, file)
        .replaceAll("\\", "/")
        .replace(/\.mjs$/, "");
      const problem = scriptHeaderProblem(readFileSync(file, "utf8"), rel);
      if (problem) problems.push(`${rel}.mjs: ${problem}`);
    }
    expect(problems).toEqual([]);
  });

  it("scans a non-vacuous tree (the walk cannot silently empty)", () => {
    expect(scriptModules().length).toBeGreaterThanOrEqual(30);
  });

  it("rejects a missing header, a stale path, a code-first file and an empty description", () => {
    expect(
      scriptHeaderProblem(
        "#!/usr/bin/env node\n// script/check/x — does y\n",
        "script/check/x",
      ),
    ).toBeNull();
    expect(scriptHeaderProblem("const x = 1;\n", "script/check/x")).toMatch(
      /line 1 is not/,
    );
    expect(
      scriptHeaderProblem("#!/usr/bin/env node\nconst x = 1;\n", "script/check/x"),
    ).toMatch(/line 2 is not/);
    expect(
      scriptHeaderProblem("// script/check/old — does y\n", "script/check/x"),
    ).toMatch(/line 1 is not/);
    expect(scriptHeaderProblem("// script/check/x — \n", "script/check/x")).toMatch(
      /no description/,
    );
  });
});
