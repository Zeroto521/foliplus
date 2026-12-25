import { walkFiles } from "./kit/source-scan.js";
import { codeOnlyLiterals } from "./kit/vocabulary-scan.js";
// test/js/guard/filter-condition-ownership — one condition writer, explicit ownership.
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const JS_ROOT = join(ROOT, "foliplus", "js");
const SKIP = new Set(["node_modules", "dist", "coverage", ".agents"]);

const sources = (): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const file of walkFiles(JS_ROOT, { skip: SKIP, extensions: [".ts"] })) {
    out[relative(JS_ROOT, file).replace(/\\/g, "/")] = readFileSync(file, "utf8");
  }
  return out;
};

const COMMAND = "core/layer/command/filter.ts";
const MODEL = "core/layer/model/filterIntent.ts";
const STORE = "core/layer/runtime/filterStore.ts";
const FILTER_DOC = "core/layer/runtime/filterPersistence.ts";
const WRITERS = new Set([COMMAND, MODEL]);

const violations = (files: Record<string, string>): string[] => {
  const found: string[] = [];
  for (const [file, raw] of Object.entries(files)) {
    // Comments and string literals describe a write; they do not perform one.
    // The shared stripper blanks both to spaces and keeps newlines, so a
    // position computed from this text still points at the real source line.
    const code = codeOnlyLiterals(raw);
    if (/\btouched\s*:\s*(true|false)\b/.test(code) && !WRITERS.has(file)) {
      found.push(`${file}: second condition writer`);
    }
    if (/\btouched\s*:\s*false\b/.test(code)) {
      found.push(`${file}: owned:false condition state`);
    }
    if (
      /\b(?:setFilterIntent|resetFilterIntent)\s*\(/.test(code) &&
      !WRITERS.has(file)
    ) {
      found.push(`${file}: raw filter-intent helper outside the command`);
    }
    if (
      file === STORE &&
      /\bdelete\s+[A-Za-z_$][\w$]*\s*\[\s*layerId\s*\]/.test(code)
    ) {
      found.push(`${file}: raw whole-layer delete bypasses the command`);
    }
    if (file.startsWith("control/") && /filterIntent\.js/.test(raw)) {
      found.push(`${file}: control reads the condition model directly`);
    }
  }
  return found;
};

describe("filter condition ownership", () => {
  it("scans the real tree with one command writer and no violations", () => {
    const files = sources();
    expect(files[COMMAND], COMMAND).toContain("writeFilterCondition");
    expect(files[MODEL], MODEL).toContain("touched: true");
    expect(files[STORE], STORE).toContain("writeFilterCondition(");
    expect(files[STORE], STORE).toContain("clearFilterConditions(");
    // The one projection into the runtime record is the model's, not the
    // writer's: the core filter document adapter must go through toFilterRecord.
    expect(files[FILTER_DOC], FILTER_DOC).toContain("toFilterRecord(");
    expect(violations(files)).toEqual([]);
  });

  it("ignores a write that only prose describes", () => {
    // The shared stripper blanks comments and string literals before the scan,
    // so a helper named in prose is not a second writer, while a real call is.
    const state = "control/LayerControl/ui/state.ts";
    expect(violations({ [state]: "// setFilterIntent(x) was the old path\n" })).toEqual(
      [],
    );
    expect(violations({ [state]: "setFilterIntent(x);" })).toEqual([
      `${state}: raw filter-intent helper outside the command`,
    ]);
  });

  it("a second owned-slot writer is RED", () => {
    const files = sources();
    files["control/LayerControl/probe.ts"] =
      "const bad = { touched: true, value: null };";
    expect(violations(files).some(h => h.includes("second condition writer"))).toBe(
      true,
    );
  });

  it("an owned:false slot is RED", () => {
    const files = sources();
    files[COMMAND] = files[COMMAND].replace(
      "value ?? null",
      "value ?? null; const bad = { touched: false, value: null }",
    );
    expect(violations(files).some(h => h.includes("owned:false"))).toBe(true);
  });

  it("a raw whole-layer delete in the store is RED", () => {
    const files = sources();
    files[STORE] = files[STORE].replace(
      "clearFilterConditions(filters, layerId)",
      "spreadDelete(filters, layerId); delete next[layerId]",
    );
    expect(
      violations(files).some(h =>
        h.includes("raw whole-layer delete bypasses the command"),
      ),
    ).toBe(true);
  });

  it("a raw filter-intent helper in control is RED", () => {
    const files = sources();
    files["control/LayerControl/probe.ts"] =
      "setFilterIntent({}, 'a', 'generic', null);";
    expect(violations(files).some(h => h.includes("raw filter-intent helper"))).toBe(
      true,
    );
  });

  it("a control-layer import of the condition model is RED", () => {
    const files = sources();
    files["control/LayerControl/probe.ts"] =
      'import type { FilterRecord } from "#core/layer/model/filterIntent.js";';
    expect(
      violations(files).some(h => h.includes("control reads the condition model")),
    ).toBe(true);
  });
});
