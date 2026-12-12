// test/js/guard/locale-injection - one translator construction per control.
//
// defineControl builds the control translator once and hands the same base to
// the scoped wrapper; a second createTranslator call would be a second locale
// source. This guard pins the call sites by file and count.
import { walkProductionTs } from "./shared/source-scan.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const REPO = join(process.cwd());
const OWNER = "foliplus/js/platform/locale.ts";
const INJECTOR = "foliplus/js/core/lifecycle/defineControl.ts";

type Hit = { file: string; line: number };
const CALL = /\bcreateTranslator\s*\(/;

/** Every createTranslator call in the production tree, by file. */
const scan = (root: string): Hit[] => {
  const hits: Hit[] = [];
  for (const file of walkProductionTs(join(root, "foliplus/js"))) {
    const rel = file
      .slice(root.length + 1)
      .split("\\")
      .join("/");
    readFileSync(file, "utf8")
      .split("\n")
      .forEach((text, i) => {
        if (CALL.test(text)) hits.push({ file: rel, line: i + 1 });
      });
  }
  return hits;
};

/** Only the owner defines it; the injector constructs exactly one per control. */
const problems = (hits: readonly Hit[]): string[] => {
  const problems: string[] = [];
  const byFile = new Map<string, number>();
  for (const hit of hits) byFile.set(hit.file, (byFile.get(hit.file) ?? 0) + 1);
  for (const [file, count] of byFile) {
    if (file === OWNER) continue;
    if (file !== INJECTOR) {
      problems.push(`${file}: createTranslator outside the injector`);
    } else if (count !== 1) {
      problems.push(`${file}: ${count} createTranslator calls, expected 1`);
    }
  }
  if ((byFile.get(INJECTOR) ?? 0) === 0) {
    problems.push(`${INJECTOR}: no createTranslator call`);
  }
  return problems;
};

describe("locale injection", () => {
  it("scans the real tree and finds the one injection point", () => {
    const hits = scan(REPO);
    expect(hits.length).toBeGreaterThan(0);
    expect(problems(hits)).toEqual([]);
  });

  it("turns RED on a second injector or a second call", () => {
    const base: Hit[] = [
      { file: OWNER, line: 138 },
      { file: INJECTOR, line: 96 },
    ];
    expect(problems(base)).toEqual([]);
    expect(
      problems([...base, { file: "foliplus/js/control/X/index.ts", line: 1 }]),
    ).toContain(
      "foliplus/js/control/X/index.ts: createTranslator outside the injector",
    );
    expect(problems([...base, { file: INJECTOR, line: 97 }])).toContain(
      `${INJECTOR}: 2 createTranslator calls, expected 1`,
    );
  });
});
