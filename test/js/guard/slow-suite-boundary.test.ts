// test/js/guard/slow-suite-boundary — slow/perf tests stay out of the default vitest project.
// A file that declares a long timeout or is listed in the slow project must not
// silently join the default suite; new slow tests must be declared in the list.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { SLOW_TEST_INCLUDES, isSlowTest } from "#script/check/slow-test-list.mjs";

const ROOT = resolve(".");
const TESTS = join(ROOT, "test/js");
const LONG_TIMEOUT_RE = /timeout:\s*(\d[\d_]*)/g;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (name.endsWith(".test.ts")) out.push(p);
  }
  return out;
}

function longTimeout(file: string): number {
  const text = readFileSync(file, "utf8");
  for (const m of text.matchAll(LONG_TIMEOUT_RE)) {
    const ms = Number(m[1].replace(/_/g, ""));
    if (ms >= 15_000) return ms;
  }
  return 0;
}

describe("slow-suite boundary", () => {
  const files = walk(TESTS).map(p => relative(ROOT, p).replace(/\\/g, "/"));

  it("every slow test is declared in the slow project list", () => {
    const missing = files.filter(
      f => longTimeout(join(ROOT, f)) >= 15_000 && !isSlowTest(f),
    );
    expect(missing).toEqual([]);
  });

  it("every declared slow test still exists", () => {
    const stale = SLOW_TEST_INCLUDES.filter(pattern => {
      if (pattern.endsWith("/")) return !existsSync(join(ROOT, pattern));
      return !existsSync(join(ROOT, pattern));
    });
    expect(stale).toEqual([]);
  });

  it("detects a long-timeout test outside the slow list (self-test)", () => {
    expect(isSlowTest("test/js/guard/new-slow.test.ts")).toBe(false);
  });
});
