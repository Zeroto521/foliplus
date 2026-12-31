// test/js/guard/effect-handler-table — the apply side-effect table stays static and ordered.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const APPLY = resolve(ROOT, "foliplus/js/core/layer/command/apply.ts");
const EFFECTS = resolve(ROOT, "foliplus/js/core/layer/command/effect.ts");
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
    out.push("effect.ts must not resolve");
  }
  for (const effect of EXPECTED) {
    if (new RegExp(`ports\\.${effect}\\s*\\(`).test(apply)) {
      out.push(`apply.ts calls ${effect} directly`);
    }
    if (!new RegExp(`${effect}\\s*:\\s*\\{`).test(effects)) {
      out.push(`missing handler ${effect}`);
    }
  }
  const assignCalls = effects.match(/EFFECT_HANDLERS\.assign\.run\(/g) ?? [];
  if (assignCalls.length !== 1) {
    out.push("assign must run exactly once");
  }
  const assignAt = effects.indexOf("EFFECT_HANDLERS.assign.run(");
  const resolveAt = effects.indexOf("ctx.resolve()");
  if (assignAt < 0 || resolveAt < 0 || assignAt > resolveAt) {
    out.push("assign must run before resolve");
  }
  const versionCalls = effects.match(/ctx\.ports\.nextViewVersion\(\)/g) ?? [];
  if (versionCalls.length !== 1) {
    out.push("version must be allocated exactly once");
  }
  const versionAt = effects.indexOf("ctx.ports.nextViewVersion()");
  if (versionAt >= 0 && resolveAt >= 0 && versionAt < resolveAt) {
    out.push("version must be allocated after resolve");
  }
  if (!/let isRepaired = false/.test(effects) || !/isRepaired = true/.test(effects)) {
    out.push("repair must be guarded by one flag");
  }
  const repairCalls = effects.match(/ctx\.ports\.repair\?\.\(/g) ?? [];
  if (repairCalls.length !== 1) {
    out.push("repair must run at most once");
  }
  const repairAt = effects.indexOf("ctx.ports.repair?.(");
  const repairTail = repairAt < 0 ? "" : effects.slice(repairAt, repairAt + 260);
  if (!/\}\s*catch\s*\{/.test(repairTail)) {
    out.push("repair must be wrapped in its own try/catch");
  }
  const handlerBlock =
    effects.match(/const EFFECT_HANDLERS[^=]*=\s*\{([\s\S]*?)\n\};/)?.[1] ?? "";
  const handlerKeys = [...handlerBlock.matchAll(/^\s{2}([a-zA-Z]+):\s*\{/gm)]
    .map(m => m[1])
    .sort();
  if (JSON.stringify(handlerKeys) !== JSON.stringify([...EXPECTED].sort())) {
    out.push(`handler table keys ${handlerKeys.join(",")} != EFFECT_ORDER`);
  }
  return out;
};

describe("effect handler table", () => {
  it("keeps the six handlers ordered and owned by effect.ts", () => {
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
  it("a late assign is RED (self-test)", () => {
    const effects = read(EFFECTS).replace(
      "  EFFECT_HANDLERS.assign.run(ctx as EffectWithView);\n  const view = ctx.resolve();",
      "  const view = ctx.resolve();\n  EFFECT_HANDLERS.assign.run(ctx as EffectWithView);",
    );
    expect(violations(read(APPLY), effects)).toContain(
      "assign must run before resolve",
    );
  });

  it("a second version allocation is RED (self-test)", () => {
    const effects = read(EFFECTS).replace(
      "const version = ctx.ports.nextViewVersion();",
      "const version = ctx.ports.nextViewVersion();\n  const version2 = ctx.ports.nextViewVersion();",
    );
    expect(violations(read(APPLY), effects)).toContain(
      "version must be allocated exactly once",
    );
  });

  it("a second repair is RED (self-test)", () => {
    const effects = read(EFFECTS).replace(
      "        try {\n          ctx.ports.repair?.({ effect: name, error, view });",
      "        try {\n          ctx.ports.repair?.({ effect: name, error, view });\n          ctx.ports.repair?.({ effect: name, error, view });",
    );
    expect(violations(read(APPLY), effects)).toContain("repair must run at most once");
  });
});
