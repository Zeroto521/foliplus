// test/js/guard/layer-children-order-param - childrenOf's explicit-order arm stays dormant.
//
// resolve/tree.ts childrenOf(doc, parent, order = []) keeps a tested explicit-order
// arm for a caller that wants a supplied rank. No production caller passes it today,
// so the O(n) order.indexOf path is dormant. A new caller must be a reviewed decision
// instead of a quiet hot-path regression; this guard pins the exact set (empty) with a
// reason slot and fails when its subject disappears.
import { stripComments, walkProductionTs } from "./shared/source-scan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const TREE = "foliplus/js/core/layer/resolve/tree.ts";

/** Files allowed to pass the dormant third argument: exact, reasoned, empty today. */
const ALLOWED: Readonly<Record<string, string>> = {};

/** One call's argument text, for every `childrenOf(` in one source text. */
const callArgs = (src: string): string[] => {
  const text = stripComments(src);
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

describe("childrenOf's explicit-order argument stays dormant", () => {
  const sources = new Map(
    walkProductionTs(resolve(ROOT, "foliplus/js")).map(file => [
      relative(ROOT, resolve(ROOT, file)).replaceAll("\\", "/"),
      readFileSync(resolve(ROOT, file), "utf8"),
    ]),
  );

  it("scans the production tree instead of an empty match", () => {
    expect(sources.size).toBeGreaterThan(300);
    const calls = [...sources.values()].reduce((n, src) => n + callArgs(src).length, 0);
    expect(calls).toBeGreaterThan(10);
  });

  it("passes no third argument in production", () => {
    expect(offenders(sources)).toEqual([]);
  });

  it("still has its subject: the dormant parameter is declared", () => {
    // If the order argument is removed, this guard is stale - delete it with the
    // parameter instead of leaving a green test that asserts nothing.
    expect(sources.get(TREE) ?? "").toMatch(/order: string\[\]/);
  });

  it("keeps every allowance live and reasoned", () => {
    const found = offenders(sources);
    for (const [file, reason] of Object.entries(ALLOWED)) {
      expect(
        found.some(o => o.startsWith(`${file}:`)),
        `${file}: stale allowance`,
      ).toBe(true);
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
