// test/js/guard/row-frame-commit — panel row structure has one writer.
import { codeOnlyLiterals } from "./shared/vocabulary-scan.js";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const PANEL_DIR = "foliplus/js/control/LayerControl/ui/listPanel";
const AUTHORIZED = new Set(["rowFrame.ts"]);
const read = (rel: string): string => readFileSync(resolve(ROOT, rel), "utf8");
/** Authorized/special entries that no longer exist in the panel dir (stale). */
const staleEntries = (
  files: string[],
  authorized: Set<string>,
  special: string[],
): string[] => {
  const stale: string[] = [];
  for (const file of authorized) {
    if (!files.includes(file)) stale.push(`authorized: ${file}`);
  }
  for (const file of special) {
    if (!files.includes(file)) stale.push(`special: ${file}`);
  }
  return stale;
};

const panelFiles = (): string[] =>
  readdirSync(resolve(ROOT, PANEL_DIR)).filter(f => f.endsWith(".ts"));

const violations = (src: string, file: string): string[] => {
  if (AUTHORIZED.has(file)) return [];
  const hits: string[] = [];
  if (/innerHTML\s*=\s*(["'])\1/.test(src) && file !== "list.ts") {
    hits.push(`${file}: container clear is only allowed in the full-rebuild writer`);
  }
  if (/(container|panel)\.appendChild\(\s*render/.test(codeOnlyLiterals(src))) {
    hits.push(`${file}: row creation is only allowed through commitRowFrame`);
  }
  if (/(container|panel)\.insertBefore\(/.test(codeOnlyLiterals(src))) {
    hits.push(`${file}: row movement is only allowed through commitRowFrame`);
  }
  return hits;
};

describe("row frame single writer", () => {
  it("has no direct row-structure writes outside rowFrame.ts", () => {
    for (const file of readdirSync(resolve(ROOT, PANEL_DIR)).filter(f =>
      f.endsWith(".ts"),
    )) {
      expect(violations(read(`${PANEL_DIR}/${file}`), file)).toEqual([]);
    }
  });

  it("keeps the authorized set and the list.ts special case live", () => {
    expect(staleEntries(panelFiles(), AUTHORIZED, ["list.ts"])).toEqual([]);
  });

  it("goes RED on a stale authorized entry", () => {
    expect(staleEntries(["list.ts"], new Set(["rowFrame.ts"]), ["list.ts"])).toEqual([
      "authorized: rowFrame.ts",
    ]);
  });

  it("injecting a direct append, clear and move is RED", () => {
    expect(
      violations("container.appendChild(renderLayerItem(ui, row));", "list.ts"),
    ).toContain("list.ts: row creation is only allowed through commitRowFrame");
    expect(violations('panel.innerHTML = "";', "other.ts")).toContain(
      "other.ts: container clear is only allowed in the full-rebuild writer",
    );
    expect(violations("container.insertBefore(node, ref);", "other.ts")).toContain(
      "other.ts: row movement is only allowed through commitRowFrame",
    );
    expect(
      violations(
        'container.appendChild(node); container.innerHTML = "";',
        "rowFrame.ts",
      ),
    ).toEqual([]);
  });
});
