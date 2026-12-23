// test/js/guard/no-generic-logger-name - a logger names its producer, never the library.
//
// "foliplus" is the one name that cannot locate a producer: it is true of every
// module. The only accepted occurrence is the cross-stack normalizer prefix,
// where the Python validator hardcodes the same text and the generated parity
// fixture pins the message byte-for-byte; renaming it is a separate
// cross-stack change. The allowlist is exact `file:literal`, reason-bearing and
// stale-checked in both directions.
import { type LoggerLiteral, literalLoggers } from "./shared/loggerScan.js";
import { walkProductionTs } from "./shared/source-scan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const JS_ROOT = resolve(ROOT, "foliplus/js");
const GENERIC = "foliplus";

const ALLOWLIST: Readonly<Record<string, string>> = {
  "foliplus/js/core/geocode/normalizer.ts:foliplus":
    "cross-stack error text contract: the Python validator hardcodes the same [foliplus] prefix and the generated parity fixture pins the message byte-for-byte; renaming it is a separate cross-stack change",
};

const keyOf = (violation: LoggerLiteral): string =>
  `${violation.file}:${violation.literal}`;

const genericLoggers = (sources: ReadonlyMap<string, string>): LoggerLiteral[] =>
  literalLoggers(sources).filter(violation => violation.literal === GENERIC);

const unallowed = (
  violations: LoggerLiteral[],
  allow: Readonly<Record<string, string>> = ALLOWLIST,
): LoggerLiteral[] => violations.filter(violation => !(keyOf(violation) in allow));

const staleAllowlist = (
  violations: LoggerLiteral[],
  allow: Readonly<Record<string, string>> = ALLOWLIST,
): string[] =>
  Object.keys(allow).filter(key => !violations.some(v => keyOf(v) === key));

const SOURCES = new Map(
  walkProductionTs(JS_ROOT).map(absolute => {
    const file = relative(ROOT, absolute).replace(/\\/g, "/");
    return [file, readFileSync(absolute, "utf8")];
  }),
);

describe("no generic logger name", () => {
  it("scans a non-trivial production tree", () => {
    expect(SOURCES.size).toBeGreaterThan(400);
  });

  it("no module logs under the library-wide name outside the allowlist", () => {
    const violations = genericLoggers(SOURCES);
    // Anti-vacuous: the one documented occurrence is real, so the rule cannot
    // pass just because the scan broke.
    expect(violations).toHaveLength(1);
    expect(unallowed(violations)).toEqual([]);
  });

  it("the allowlist is live: no stale entry, every reason non-empty", () => {
    const violations = genericLoggers(SOURCES);
    expect(staleAllowlist(violations)).toEqual([]);
    expect(Object.keys(ALLOWLIST)).toHaveLength(1);
    for (const [key, reason] of Object.entries(ALLOWLIST)) {
      expect(reason.trim().length, `${key} needs a reason`).toBeGreaterThan(0);
    }
  });

  // ── Teeth ────────────────────────────────────────────────────────────────
  it("teeth: direct, thunk and block-thunk generic names are violations", () => {
    const injected = new Map([
      ["foliplus/js/core/probe/a.ts", 'createLogger("foliplus");'],
      ["foliplus/js/core/probe/b.ts", 'createLogger(() => "foliplus");'],
      ["foliplus/js/core/probe/c.ts", 'createLogger(() => { return "foliplus"; });'],
      ["foliplus/js/core/probe/d.ts", 'createLogger("geocode");'],
      ["foliplus/js/core/probe/e.ts", "createLogger(() => CONFIG.name);"],
    ]);
    expect(genericLoggers(injected).map(violation => violation.file)).toEqual([
      "foliplus/js/core/probe/a.ts",
      "foliplus/js/core/probe/b.ts",
      "foliplus/js/core/probe/c.ts",
    ]);
  });

  it("teeth: an allowlisted literal is filtered, a stale entry is reported", () => {
    const violations = genericLoggers(
      new Map([["foliplus/js/core/probe/a.ts", 'createLogger("foliplus");']]),
    );
    const allow = {
      "foliplus/js/core/probe/a.ts:foliplus": "probe keeps the library name",
    };
    expect(unallowed(violations, allow)).toEqual([]);
    expect(
      staleAllowlist(violations, {
        ...allow,
        "foliplus/js/core/probe/gone.ts:foliplus": "removed probe",
      }),
    ).toEqual(["foliplus/js/core/probe/gone.ts:foliplus"]);
  });
});
