// test/js/guard/layer-children-order-param - childrenOf's explicit-order arm stays dormant.
//
// resolve/tree.ts childrenOf(doc, parent, order = []) keeps a tested explicit-order
// arm for a caller that wants a supplied rank. No production caller passes it today,
// so the O(n) order.indexOf path is dormant. A new caller must be a reviewed decision
// instead of a quiet hot-path regression; this guard pins the exact set (empty) with a
// reason slot and fails when its subject disappears.
import { maskComments, walkProductionTs } from "./kit/sourceScan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const TREE = "foliplus/js/core/layer/resolve/tree.ts";

/** Files allowed to pass the dormant third argument: exact, reasoned, empty today. */
const ALLOWED: Readonly<Record<string, string>> = {};

/** The other `childrenOf` owner and its consumers: same name, different function
 *  (walkLeaf's node/maxDepth traversal). They are outside this guard's subject,
 *  so their calls must not feed its count; every row needs a reason and a live
 *  call, or it is stale. */
const OTHER_OWNERS: Readonly<Record<string, string>> = {
  "foliplus/js/core/layer/runtime/walkLeaf.ts":
    "defines its own childrenOf(node, maxDepth) - not resolve/tree's order arm",
  "foliplus/js/core/layer/runtime/traverse.ts":
    "consumes walkLeaf's childrenOf, not resolve/tree's",
};

/** One call's argument text, for every `childrenOf(` in one source text. */
const callArgs = (src: string): string[] => {
  const text = maskComments(src);
  const out: string[] = [];
  const needle = "childrenOf(";
  for (
    let at = text.indexOf(needle);
    at >= 0;
    at = text.indexOf(needle, at + needle.length)
  ) {
    let depth = 0;
    let end = -1;
    for (let i = at + needle.length - 1; i < text.length; i++) {
      if (text[i] === "(") depth++;
      else if (text[i] === ")" && --depth === 0) {
        end = i;
        break;
      }
    }
    if (end >= 0) out.push(text.slice(at + needle.length, end));
  }
  return out;
};

/** Top-level argument count of one argument list. */
const argCount = (args: string): number => {
  let depth = 0;
  let count = args.trim() === "" ? 0 : 1;
  for (const ch of args) {
    if ("([{".includes(ch)) depth++;
    else if (")]}".includes(ch)) depth--;
    else if (ch === "," && depth === 0) count++;
  }
  // A trailing comma is formatting, not another argument.
  return args.trimEnd().endsWith(",") ? count - 1 : count;
};

/** One-line argument text for an error message. */
const argText = (args: string): string =>
  args.trim().replace(/\s+/g, " ").replace(/,$/, "");

/** Files passing 3+ arguments, as `path: one-line args`. */
const offenders = (sources: ReadonlyMap<string, string>): string[] => {
  const out: string[] = [];
  for (const [file, src] of sources) {
    for (const args of callArgs(src)) {
      if (argCount(args) >= 3) out.push(`${file}: ${argText(args)}`);
    }
  }
  return out;
};

/** Allowlist rows with no matching hit: a stale exemption must fail. */
const staleAllowances = (
  found: readonly string[],
  allowed: Readonly<Record<string, string>>,
): string[] =>
  Object.keys(allowed).filter(file => !found.some(o => o.startsWith(`${file}:`)));

describe("childrenOf's explicit-order argument stays dormant", () => {
  const sources = new Map(
    walkProductionTs(resolve(ROOT, "foliplus/js")).map(file => [
      relative(ROOT, resolve(ROOT, file)).replaceAll("\\", "/"),
      readFileSync(resolve(ROOT, file), "utf8"),
    ]),
  );
  const subjectSources = new Map(
    [...sources].filter(([file]) => OTHER_OWNERS[file] === undefined),
  );
  const otherSources = new Map(
    [...sources].filter(([file]) => OTHER_OWNERS[file] !== undefined),
  );

  it("scans the production tree instead of an empty match", () => {
    expect(sources.size).toBeGreaterThan(300);
    const subjectCalls = [...subjectSources.values()].reduce(
      (n, src) => n + callArgs(src).length,
      0,
    );
    // The subject's whole call surface (operation 5 + present 2 + orderCommand
    // 5): a new or removed call re-opens the dormant-order decision instead of
    // silently passing. resolve/tree itself is no longer a caller - the walk
    // reads the per-resolve parent index instead of scanning once per parent -
    // and the empty-folder clean is no longer a caller either (one index
    // answers every candidate folder), so those entries are gone and re-adding
    // a call here must come back through this pin. deleteBranch's two parent
    // lookups now also answer from the one shared index instead of two scans.
    // orderCommand.ts contributes five: its folder/order methods call the same
    // childrenOf under its own name since the #2658 import aliases were dropped.
    expect(subjectCalls).toBe(12);
    for (const [file, reason] of Object.entries(OTHER_OWNERS)) {
      expect(
        callArgs(otherSources.get(file) ?? "").length,
        `${file}: stale other-owner row`,
      ).toBeGreaterThan(0);
      expect(reason.trim().length, `${file}: empty reason`).toBeGreaterThan(0);
    }
  });

  it("passes no third argument in production", () => {
    expect(offenders(subjectSources)).toEqual([]);
  });

  it("still has its subject: the dormant parameter is declared", () => {
    // If the order argument is removed, this guard is stale - delete it with the
    // parameter instead of leaving a green test that asserts nothing.
    expect(sources.get(TREE) ?? "").toMatch(/order: string\[\]/);
  });

  it("keeps every allowance live and reasoned", () => {
    const found = offenders(subjectSources);
    expect(staleAllowances(found, ALLOWED)).toEqual([]);
    // The stale path must be exercised: an allowlist with no subject is RED.
    expect(
      staleAllowances(found, { "foliplus/js/retired.ts": "retired exemption" }),
    ).toEqual(["foliplus/js/retired.ts"]);
    for (const [file, reason] of Object.entries(ALLOWED)) {
      expect(reason.trim().length, `${file}: empty reason`).toBeGreaterThan(0);
    }
  });

  it("turns RED on an injected third argument, and only that", () => {
    const one = (src: string): Map<string, string> =>
      new Map([["foliplus/js/x.ts", src]]);
    expect(offenders(one("childrenOf(doc, key, explicitOrder);"))).toEqual([
      "foliplus/js/x.ts: doc, key, explicitOrder",
    ]);
    expect(offenders(one("childrenOf(\n  doc,\n  key,\n  explicitOrder,\n);"))).toEqual(
      ["foliplus/js/x.ts: doc, key, explicitOrder"],
    );
    // A two-argument call, including a nested array literal comma, is not a hit.
    expect(offenders(one("childrenOf(doc, key);"))).toEqual([]);
    expect(offenders(one("childrenOf(doc, [a, b]);"))).toEqual([]);
    // A comment naming the third argument is not code.
    expect(
      offenders(one("// childrenOf(doc, key, order)\nchildrenOf(doc, key);")),
    ).toEqual([]);
  });
});
