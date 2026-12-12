// test/js/guard/shared/privilegedFace - the first-party read face of the public LayerAPI.
//
// The public read surface returns View subtrees only, but three slots deliberately
// hand out runtime objects to first-party controls instead. That decision is
// declared data in layerapi-surface.json. This module derives which slots do it
// from the interface AST and checks the declaration, so the rule and its exception
// have one home and the contract guard stays under its size limit.
import ts from "typescript";

type PrivilegedSlot = { reason: string; card: string };

const parse = (src: string): ts.SourceFile =>
  ts.createSourceFile(
    "query/type.ts",
    src,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );

/** Slots whose declared face hands out a runtime object rather than a View
 *  subtree: Leaflet objects (\`L.\` tokens, in a return or in a callback
 *  parameter) or the registry record (\`LayerInfo\`). Derived from the interface
 *  AST, never from a copied list. */
const internalFaceSlots = (src: string): string[] => {
  const sf = parse(src);
  const slots: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === "LayerAPI") {
      for (const member of node.members) {
        const name = member.name?.getText(sf);
        if (!name) {
          continue;
        }
        if (!ts.isMethodSignature(member) && !ts.isPropertySignature(member)) {
          continue;
        }
        const face = member.getText(sf);
        if (/(^|[^A-Za-z0-9_.])L\.[A-Z]|\bLayerInfo\b/.test(face)) {
          slots.push(name);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return slots.sort();
};

/** R8-R14: the first-party read face is declared data. Every internal-face slot
 *  is privileged, every privilege is live, in the contract, and reasoned with a
 *  real card; a missing section or an empty derivation is a failure, not a pass. */
const privilegedViolations = (
  privileged: Readonly<Record<string, PrivilegedSlot>> | undefined,
  derived: readonly string[],
  slots: readonly string[],
  deferred: Readonly<Record<string, unknown>> = {},
): string[] => {
  const hits: string[] = [];
  if (privileged === undefined) {
    // Fail closed: a missing section must never read as "no privileges".
    return ["R13 privileged section missing from the surface contract"];
  }
  const pinned = new Set(Object.keys(privileged));
  for (const name of pinned) {
    if (name in deferred) {
      hits.push(`R14 ${name}: both deferred and privileged`);
    }
  }
  for (const name of derived) {
    if (!pinned.has(name)) {
      hits.push(`R8 ${name}: internal face not privileged`);
    }
  }
  for (const name of pinned) {
    if (!derived.includes(name)) {
      hits.push(`R9 ${name}: privileged but no internal face`);
    }
  }
  for (const name of pinned) {
    if (!slots.includes(name)) {
      hits.push(`R10 ${name}: privileged entry is not a contract slot`);
    }
  }
  for (const [name, entry] of Object.entries(privileged)) {
    if (entry.reason.trim() === "") {
      hits.push(`R11 ${name}: empty reason`);
    }
    if (!/^#\d+$/.test(entry.card)) {
      hits.push(`R11 ${name}: card must be a real GitHub id`);
    }
  }
  if (derived.length === 0) {
    hits.push("R12 anti-vacuous: no internal face slot derived");
  }
  return hits;
};

/** The capability probe replaced the public flag: these are its only
 *  first-party callers. Exact set - a new caller is a reviewed change. */
const REAL_CONTROL_CALLERS = [
  "core/layer/api.ts",
  "control/HeatmapControl/render/lifecycle.ts",
  "control/HeatmapControl/ui/scan.ts",
  "control/LayerControl/ui/lifecycle.ts",
] as const;

/** R15/R16: the real-control probe is defined once and called only where
 *  declared. A pinned caller that stopped calling (a renamed read) and a new
 *  caller (a missed migration) are both reported by name. */
const realControlProblems = (sources: ReadonlyMap<string, string>): string[] => {
  const problems: string[] = [];
  const calls = (src: string | undefined): boolean =>
    /isRealLayerControl\(/.test(src ?? "");
  if (!/const isRealLayerControl =/.test(sources.get("core/layer/api.ts") ?? "")) {
    problems.push("the isRealLayerControl definition is missing");
  }
  const pinned: readonly string[] = [...REAL_CONTROL_CALLERS].sort();
  for (const file of pinned) {
    if (!calls(sources.get(file))) {
      problems.push(`R15 ${file}: pinned caller no longer calls isRealLayerControl`);
    }
  }
  for (const [file, src] of [...sources].sort(([a], [b]) => a.localeCompare(b))) {
    if (calls(src) && !pinned.includes(file)) {
      problems.push(`R16 ${file}: new caller - add it to REAL_CONTROL_CALLERS`);
    }
  }
  return problems;
};

export {
  REAL_CONTROL_CALLERS,
  internalFaceSlots,
  privilegedViolations,
  realControlProblems,
};
export type { PrivilegedSlot };
