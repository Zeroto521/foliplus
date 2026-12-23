// test/js/guard/no-direct-console - console output exists only in platform/log.
//
// platform/log.ts is the console wrapper: every other production module reports
// through a Logger so the `[name]` prefix and the console target stay one
// decision. A direct console reference bypasses both and cannot be attributed.
// The rule is the invariant; the owner file is exempt by identity, not through
// an allowlist entry, and the exemption is asserted non-vacuous (the file must
// really touch console).
import { walkProductionTs } from "./shared/source-scan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const JS_ROOT = resolve(ROOT, "foliplus/js");
/** The one module allowed to touch the console: it IS the console wrapper. */
const CONSOLE_OWNER = "foliplus/js/platform/log.ts";

type ConsoleUse = { file: string; line: number; member: string };

/** Every `console.<member>` reference in one source. A member read counts even
 *  when it is not called (`const w = console.warn`): the bypass is the
 *  reference, not the call. */
const consoleUses = (file: string, source: string): ConsoleUse[] => {
  const sf = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const out: ConsoleUse[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "console"
    ) {
      out.push({
        file,
        line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
        member: node.getText(sf),
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
};

/** Exact file exemptions with a reason. Empty: only the owner is exempt. */
const ALLOWLIST: Readonly<Record<string, string>> = {};

const unallowed = (
  uses: ConsoleUse[],
  allow: Readonly<Record<string, string>> = ALLOWLIST,
): ConsoleUse[] =>
  uses.filter(use => use.file !== CONSOLE_OWNER && !(use.file in allow));

const staleAllowlist = (
  uses: ConsoleUse[],
  allow: Readonly<Record<string, string>> = ALLOWLIST,
): string[] => Object.keys(allow).filter(file => !uses.some(use => use.file === file));

const productionSources = (): Map<string, string> =>
  new Map(
    walkProductionTs(JS_ROOT).map(absolute => {
      const file = relative(ROOT, absolute).replace(/\\/g, "/");
      return [file, readFileSync(absolute, "utf8")];
    }),
  );

const productionUses = (): ConsoleUse[] =>
  [...productionSources()].flatMap(([file, source]) => consoleUses(file, source));

describe("no direct console", () => {
  it("scans a non-trivial production tree", () => {
    expect(productionSources().size).toBeGreaterThan(400);
  });

  it("keeps every production console reference in platform/log", () => {
    const uses = productionUses();
    // The owner exemption is real, not vacuous: log.ts is the console wrapper.
    expect(uses.some(use => use.file === CONSOLE_OWNER)).toBe(true);
    expect(unallowed(uses)).toEqual([]);
  });

  it("the allowlist is live: no stale entry, every reason non-empty", () => {
    const uses = productionUses();
    expect(staleAllowlist(uses)).toEqual([]);
    for (const [file, reason] of Object.entries(ALLOWLIST)) {
      expect(reason.trim().length, `${file} needs a reason`).toBeGreaterThan(0);
    }
  });

  // ── Teeth ────────────────────────────────────────────────────────────────
  it("teeth: a console reference is a violation, a logger call is not", () => {
    const uses = consoleUses(
      "foliplus/js/core/probe.ts",
      ['console.warn("x");', 'logger.warn("y");', "const w = console.error;"].join(
        "\n",
      ),
    );
    expect(uses.map(use => use.member)).toEqual(["console.warn", "console.error"]);
    expect(unallowed(uses)).toHaveLength(2);
  });

  it("teeth: the owner file is filtered and a stale entry is reported", () => {
    const owner = consoleUses(CONSOLE_OWNER, 'console.debug("x");');
    expect(unallowed(owner)).toEqual([]);
    const allow = { "foliplus/js/core/probe.ts": "probe owns a console shim" };
    expect(staleAllowlist([], allow)).toEqual(["foliplus/js/core/probe.ts"]);
  });
});
