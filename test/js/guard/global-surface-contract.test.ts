// test/js/guard/global-surface-contract — the flat window.foliplus surface is ONE source of truth.
//
// script/build/global-surface.mjs classifies every flat member (status +
// publisher + a one-line reason). This guard re-reads the five places that
// depend on that surface and pins each to the manifest, so a new member or a
// status/publisher change cannot drift in only one of them:
//   1. runtime/index.ts Object.assign keys == manifest assigned members;
//   2. scan-registry.mjs uses PUBLIC_RUNTIME_MODULES (imported from the manifest,
//      no local alias and no literal copy) == manifest public modules;
//   3. global.d.ts Foliplus interface members == manifest live members;
//   4. public-api.md Page-level table rows == manifest live members (status text
//      must agree with the manifest status);
//   5. setup.ts window.foliplus mock keys == manifest mocked members.
//
// There is no exemption allowlist: the manifest is the exact spec and every
// entry carries a reason (`why`), so a mismatch is always a real defect. The
// manifest self-check below asserts every entry has a reason and a known
// status/publisher, and the RED tests prove the checks fire on a tampered
// source.
import { sourceFile } from "./kit/ast.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  GLOBAL_SURFACE,
  assignedFlatMembers,
  liveFlatMembers,
} from "#script/build/global-surface.mjs";

const ROOT = process.cwd();

const FILES = {
  runtime: "foliplus/js/runtime/index.ts",
  scanRegistry: "script/build/scan-registry.mjs",
  globalDts: "foliplus/js/type/global.d.ts",
  publicApi: "doc/source/guide/public-api.md",
  setup: "test/js/setup.ts",
} as const;

/** The live members and the members the shared runtime assigns. */
const live = new Set(liveFlatMembers);
const assigned = new Set(assignedFlatMembers);

/** Members the setup.ts mock must provide (mock: true). */
const mocked = new Set(
  Object.entries(GLOBAL_SURFACE)
    .filter(([, v]) => v.mock)
    .map(([name]) => name),
);

// ---------------------------------------------------------------------------
// Source parsers (each returns the extracted names; empty is a scan failure)
// ---------------------------------------------------------------------------

/** The keys of `Object.assign(window.foliplus, { ... })`. */
const objectAssignKeys = (src: string): string[] => {
  const sf = sourceFile(FILES.runtime, src);
  const keys: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.expression.getText(sf) === "Object" &&
      node.expression.name.getText(sf) === "assign" &&
      node.arguments.length >= 2 &&
      node.arguments[0].getText(sf) === "window.foliplus" &&
      ts.isObjectLiteralExpression(node.arguments[1])
    ) {
      for (const prop of node.arguments[1].properties) {
        if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name)) {
          keys.push(prop.name.text);
        } else if (ts.isShorthandPropertyAssignment(prop)) {
          keys.push(prop.name.text);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return keys;
};

/** scan-registry.mjs must derive its public runtime surface from the manifest
 *  (single source), not hold a second literal copy that can drift. Empty is
 *  GREEN. */
const scanRegistryDerivesFromManifest = (src: string): string[] => {
  const problems: string[] = [];
  if (
    !/import\s*\{[^}]*PUBLIC_RUNTIME_MODULES[^}]*\}\s*from\s*"\.\/global-surface\.mjs"/.test(
      src,
    )
  ) {
    problems.push(
      "scan-registry: no longer imports PUBLIC_RUNTIME_MODULES from global-surface.mjs",
    );
  }
  if (/const\s+PUBLIC_RUNTIME_EXPORTS\b/.test(src)) {
    problems.push(
      "scan-registry: PUBLIC_RUNTIME_EXPORTS alias must be gone; use PUBLIC_RUNTIME_MODULES",
    );
  }
  if (/const\s+PUBLIC_RUNTIME_MODULES\s*=\s*\{/.test(src)) {
    problems.push(
      "scan-registry: PUBLIC_RUNTIME_MODULES holds a literal copy, not the manifest",
    );
  }
  return problems;
};

/** The member names of `interface Foliplus`. */
const foliplusInterfaceMembers = (src: string): string[] => {
  const sf = sourceFile(FILES.globalDts, src);
  const names: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === "Foliplus") {
      for (const member of node.members) {
        const name = member.name?.getText(sf);
        if (name) names.push(name);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return names;
};

/** The member + status rows of the public-api.md Page-level table. */
const publicApiTableRows = (src: string): Array<{ name: string; status: string }> => {
  const guideBlock = src.match(/## Page-level API\n([\s\S]*?)\n(?=:::|## )/)?.[1];
  if (!guideBlock) return [];
  const rows: Array<{ name: string; status: string }> = [];
  for (const line of guideBlock.split("\n")) {
    const m = line.match(/^\| `([^`]+)`\s+\|\s(.+?)\s*\|$/);
    if (m) rows.push({ name: m[1], status: m[2] });
  }
  return rows;
};

/** The keys of `window.foliplus = { ... }` in setup.ts. */
const setupMockKeys = (src: string): string[] => {
  const sf = sourceFile(FILES.setup, src);
  const keys: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      node.left.expression.getText(sf) === "window" &&
      node.left.name.getText(sf) === "foliplus" &&
      ts.isObjectLiteralExpression(node.right)
    ) {
      for (const prop of node.right.properties) {
        const name = prop.name?.getText(sf);
        if (name) keys.push(name);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return keys;
};

// ---------------------------------------------------------------------------
// Consistency checks
// ---------------------------------------------------------------------------

const compareSet = (
  label: string,
  actual: readonly string[],
  expected: readonly string[],
  problems: string[],
): void => {
  const a = new Set(actual);
  const e = new Set(expected);
  for (const x of e) if (!a.has(x)) problems.push(`${label}: missing ${x}`);
  for (const x of a) if (!e.has(x)) problems.push(`${label}: unexpected ${x}`);
};

/** Whether the doc status text agrees with the manifest status category. */
const docStatusMatches = (status: string, text: string): boolean => {
  const t = text.toLowerCase();
  switch (status) {
    case "public":
      return /published|schema generation|diagnostic hook|host hook|contract/.test(t);
    case "runtime":
      return /runtime plumbing|per-figure table/.test(t);
    case "internal":
      return /no contract|tier namespace|implementation detail/.test(t);
    default:
      return false;
  }
};

/** All problems between the manifest and the five sources. Empty is GREEN. */
const analyze = (
  sources: Record<keyof typeof FILES, string>,
  manifest: typeof GLOBAL_SURFACE = GLOBAL_SURFACE,
): string[] => {
  const problems: string[] = [];

  // Manifest self-consistency: every entry has a reason and a known status.
  for (const [name, entry] of Object.entries(manifest)) {
    if (!entry.why || entry.why.trim().length < 10) {
      problems.push(`manifest ${name}: missing a one-line reason`);
    }
    if (!["public", "runtime", "internal"].includes(entry.status)) {
      problems.push(`manifest ${name}: unknown status '${entry.status}'`);
    }
    if (
      !["runtime.assign", "runtime.direct", "external", "registry"].includes(
        entry.publisher,
      )
    ) {
      problems.push(`manifest ${name}: unknown publisher '${entry.publisher}'`);
    }
  }
  const surfaceByName = new Map(Object.entries(manifest));

  // 1. runtime Object.assign keys == manifest assigned members.
  const assignKeys = objectAssignKeys(sources.runtime);
  if (assignKeys.length === 0) problems.push("runtime: no Object.assign keys found");
  compareSet("runtime Object.assign keys", assignKeys, [...assigned], problems);

  // 2. scan-registry derives its public runtime surface from the manifest.
  problems.push(...scanRegistryDerivesFromManifest(sources.scanRegistry));

  // 3. Foliplus interface members == manifest live members.
  const interfaceMembers = foliplusInterfaceMembers(sources.globalDts);
  if (interfaceMembers.length === 0) {
    problems.push("global.d.ts: no Foliplus members found");
  }
  compareSet("Foliplus interface members", interfaceMembers, [...live], problems);

  // 4. public-api Page-level table rows == manifest live members (with status).
  const tableRows = publicApiTableRows(sources.publicApi);
  if (tableRows.length === 0) {
    problems.push("public-api: no Page-level table rows found");
  }
  compareSet(
    "public-api Page-level table rows",
    tableRows.map(r => r.name),
    [...live],
    problems,
  );
  for (const row of tableRows) {
    const entry = surfaceByName.get(row.name);
    if (entry && !docStatusMatches(entry.status, row.status)) {
      problems.push(
        `public-api row ${row.name}: status '${row.status}' does not match manifest status '${entry.status}'`,
      );
    }
  }

  // 5. setup mock keys == manifest mocked members.
  const mockKeys = setupMockKeys(sources.setup);
  if (mockKeys.length === 0) {
    problems.push("setup.ts: no window.foliplus mock keys found");
  }
  compareSet("setup.ts mock keys", mockKeys, [...mocked], problems);

  return problems;
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("global surface contract", () => {
  const sources = Object.fromEntries(
    Object.entries(FILES).map(([key, rel]) => [
      key,
      readFileSync(resolve(ROOT, rel), "utf8"),
    ]),
  ) as Record<keyof typeof FILES, string>;

  it("scans the real five sources, not an empty walk", () => {
    // The manifest itself is the spec: it must enumerate the full live surface.
    expect(liveFlatMembers.length).toBeGreaterThanOrEqual(14);
    expect(assignedFlatMembers.length).toBe(4);
    // Each parser must extract a real, non-empty set from disk.
    expect(objectAssignKeys(sources.runtime).sort()).toEqual([
      "BaseControl",
      "cacheSuggestion",
      "geocode",
      "reverseGeocode",
    ]);
    expect(foliplusInterfaceMembers(sources.globalDts).length).toBeGreaterThanOrEqual(
      14,
    );
    expect(publicApiTableRows(sources.publicApi).length).toBe(14);
    expect(setupMockKeys(sources.setup).sort()).toEqual([
      "cacheSuggestion",
      "geocode",
      "reverseGeocode",
    ]);
    expect(scanRegistryDerivesFromManifest(sources.scanRegistry)).toEqual([]);
  });

  it("keeps all five sources consistent with the manifest", () => {
    expect(analyze(sources)).toEqual([]);
  });

  it("RED: a member re-added to the runtime Object.assign is reported", () => {
    const tampered = {
      ...sources,
      runtime: sources.runtime.replace(
        /(    BaseControl,\r?\n)(  \}\);)/,
        "$1    ghostMember,\n$2",
      ),
    };
    expect(analyze(tampered)).toContain(
      "runtime Object.assign keys: unexpected ghostMember",
    );
  });

  it("RED: a PUBLIC_RUNTIME_EXPORTS alias in scan-registry is reported", () => {
    const tampered = {
      ...sources,
      scanRegistry: sources.scanRegistry.replace(
        /(import \{ PUBLIC_RUNTIME_MODULES \} from "\.\/global-surface\.mjs";)/,
        "$1\nconst PUBLIC_RUNTIME_EXPORTS = PUBLIC_RUNTIME_MODULES;",
      ),
    };
    expect(scanRegistryDerivesFromManifest(tampered.scanRegistry)).toContain(
      "scan-registry: PUBLIC_RUNTIME_EXPORTS alias must be gone; use PUBLIC_RUNTIME_MODULES",
    );
  });

  it("RED: a row removed from the public-api table is reported", () => {
    const tampered = {
      ...sources,
      publicApi: sources.publicApi.replace(/^\| `version`.*\r?\n/m, ""),
    };
    expect(analyze(tampered)).toContain(
      "public-api Page-level table rows: missing version",
    );
  });

  it("RED: a stale manifest entry with no reason is reported", () => {
    const reasonless = {
      ...GLOBAL_SURFACE,
      version: { ...GLOBAL_SURFACE.version, why: "" },
    };
    expect(analyze(sources, reasonless)).toContain(
      "manifest version: missing a one-line reason",
    );
  });
});
