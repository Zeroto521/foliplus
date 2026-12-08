// test/js/guard/fold-store-accessor — fold opinions are read and written through the ListPanel accessor.
//
// ListPanel owns the four fold maps (foldedRoles / foldedFolders and their
// author-default counterparts) and control/LayerControl/fold/foldStore exposes
// accessor per fact (readRoleFold / readFolderFold / readFoldFacts) plus the
// two writers (writeRoleFold / writeFolderFold). Cursor, list rendering, drag,
// rail, reveal and the folder menu used to read or assign the raw maps directly,
// which is the "panel UI state read around its accessor" drift the design
// forbids: a second reader can re-implement the priority chain (user opinion
// > author default > expanded) and silently disagree. This guard fails on any
// raw member access outside the two owner files. Comments are stripped first
// (prose names the fields naturally); the scan is line-based so a violation
// reports its exact line.
import { stripComments } from "./shared/source-scan.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { globSync } from "tinyglobby";
import { describe, expect, it } from "vitest";

const ROOT = resolve(".");
const DIR = "foliplus/js/control/LayerControl";
const FILES = globSync(`${DIR}/**/*.ts`, { cwd: ROOT }).map(p => p.replace(/\\/g, "/"));

/** The only files allowed to touch the raw maps, with the reason each owns
 *  the storage or the load/save route. */
const ALLOWED: Record<string, string> = {
  "foliplus/js/control/LayerControl/ui/listPanel/index.ts":
    "the ListPanel owner: declares the four maps the accessor reads and writes",
  "foliplus/js/control/LayerControl/ui/state.ts":
    "the load/save router: seeds the maps from the persisted control record and schedules the next write",
};

/** Raw fold-store member access: reaching into the ListPanel store. */
const RAW =
  /\bui\.listPanel\.(foldedRoles|foldedFolders|authorFoldedFolders|authorDefaultFoldedRoles)\b/;

/** The destructuring form of the same read: it never spells the member path. */
const RAW_DESTRUCTURE =
  /\{[^}]*\b(foldedRoles|foldedFolders|authorFoldedFolders|authorDefaultFoldedRoles)\b[^}]*\}\s*=\s*ui\.listPanel/;

const readSources = (): Record<string, string> =>
  Object.fromEntries(
    FILES.map(file => [file, readFileSync(resolve(ROOT, file), "utf8")]),
  );

const violations = (files: Record<string, string> = readSources()): string[] => {
  const out: string[] = [];
  for (const [file, source] of Object.entries(files)) {
    if (file in ALLOWED) continue;
    const lines = stripComments(source).split("\n");
    lines.forEach((line, i) => {
      if (RAW.test(line) || RAW_DESTRUCTURE.test(line)) {
        out.push(`${file}:${String(i + 1)}: ${line.trim()}`);
      }
    });
  }
  return out;
};

describe("fold store accessor", () => {
  it("scans the whole LayerControl tree, not a vacuous subset", () => {
    expect(FILES.length).toBeGreaterThan(40);
    expect(FILES).toContain("foliplus/js/control/LayerControl/ui/listPanel/cursor.ts");
  });

  it("no consumer reads or writes a raw fold map", () => {
    expect(violations()).toEqual([]);
  });

  /** Allowlist problems for one candidate table: a dead file or a missing
   *  reason. A RED probe below feeds it a bogus table. */
  const allowlistProblems = (
    allow: Record<string, string>,
    files: readonly string[],
  ): string[] => {
    const out: string[] = [];
    for (const [file, reason] of Object.entries(allow)) {
      if (!files.includes(file)) out.push(`stale allowlist entry: ${file}`);
      if (reason.trim().length <= 20) {
        out.push(`allowlist entry ${file} needs a reason`);
      }
    }
    return out;
  };

  it("every allowlist entry is a live file with a reason", () => {
    expect(allowlistProblems(ALLOWED, FILES)).toEqual([]);
    // Injected RED: both conditions are reported for one bogus entry, so the
    // clean result above cannot be an always-empty function.
    expect(
      allowlistProblems({ "foliplus/js/does-not-exist.ts": "short" }, FILES),
    ).toEqual([
      "stale allowlist entry: foliplus/js/does-not-exist.ts",
      "allowlist entry foliplus/js/does-not-exist.ts needs a reason",
    ]);
  });

  it("goes RED on a raw fold-map read and on its destructuring form", () => {
    const consumer = "foliplus/js/control/LayerControl/ui/listPanel/cursor.ts";
    const files = readSources();
    files[consumer] += "\nconst roles = ui.listPanel.foldedRoles;\n";
    expect(violations(files)).toContainEqual(expect.stringContaining(`${consumer}:`));
    files[consumer] += "\nconst { foldedFolders } = ui.listPanel;\n";
    expect(violations(files).filter(v => v.startsWith(`${consumer}:`))).toHaveLength(2);
  });

  it("the owner really declares the maps (the pattern is not dead)", () => {
    const owner = stripComments(
      readFileSync(
        resolve(ROOT, "foliplus/js/control/LayerControl/ui/listPanel/index.ts"),
        "utf8",
      ),
    );
    for (const name of [
      "foldedRoles",
      "foldedFolders",
      "authorFoldedFolders",
      "authorDefaultFoldedRoles",
    ]) {
      expect(owner).toContain(`${name}:`);
    }
  });
});
