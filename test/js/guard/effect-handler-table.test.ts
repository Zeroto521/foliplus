// test/js/guard/effect-handler-table — the apply side-effect table stays static and ordered.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const APPLY = resolve(ROOT, "foliplus/js/core/layer/command/apply.ts");
const EFFECTS = resolve(ROOT, "foliplus/js/core/layer/command/effects.ts");
const EXPECTED = [
  "assign",
  "commit",
  "normalizeGroups",
  "persist",
  "rebuild",
  "publish",
];

const read = (file: string) => readFileSync(file, "utf8").replace(/\r\n/g, "\n");

const orderOf = (src: string): string[] => {
  const body = src.match(/const EFFECT_ORDER[^=]*=\s*\[([^\]]*)\]/)?.[1] ?? "";
  return [...body.matchAll(/"([a-zA-Z]+)"/g)].map(m => m[1]);
};

const violations = (apply: string, effects: string): string[] => {
  const out: string[] = [];
  const order = orderOf(effects);
  if (JSON.stringify(order) !== JSON.stringify(EXPECTED)) {
    out.push("effect order drift");
  }
  if ((apply.match(/\brunEffects\s*\(/g) ?? []).length !== 1) {
    out.push("apply.ts must call runEffects once");
  }
  if ((apply.match(/\bresolveOrderViewOf\s*\(/g) ?? []).length !== 1) {
    out.push("apply.ts must resolve once");
  }
  if ((effects.match(/\bresolveOrderViewOf\s*\(/g) ?? []).length !== 0) {
    out.push("effects.ts must not resolve");
  }
  for (const effect of EXPECTED) {
    if (new RegExp(`ports\\.${effect}\\s*\\(`).test(apply)) {
      out.push(`apply.ts calls ${effect} directly`);
    }
    if (!new RegExp(`${effect}\\s*:\\s*\\{`).test(effects)) {
      out.push(`missing handler ${effect}`);
    }
  }
  return out;
};

describe("effect handler table", () => {
  it("keeps the six handlers ordered and owned by effects.ts", () => {
    expect(violations(read(APPLY), read(EFFECTS))).toEqual([]);
  });

  it("a swapped order is RED (self-test)", () => {
    const effects = read(EFFECTS);
    const swapped = effects.replace(
      /const EFFECT_ORDER[^=]*=\s*\[([^\]]*)\]/,
      (_m, body: string) =>
        `const EFFECT_ORDER = [${body.replace('"assign",', '"publish",').replace('"publish",\n  "rebuild",', '"assign",\n  "rebuild",')}]`,
    );
    expect(violations(read(APPLY), swapped)).toContain("effect order drift");
  });
});
