// test/js/guard/command-type-vocabulary — command types are one source; callers never spell a type literal.
//
// The dispatcher owns COMMAND_TYPES. Controller and command modules must pass a
// named vocabulary constant to applyCommand/dispatchCommand; a raw type literal
// here is a drift risk because validation observes instead of rejecting.
// Test fixtures are intentionally out of scope: they construct legacy stub
// commands with arbitrary types to pin the observational-validation contract.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { globSync } from "tinyglobby";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const COMMAND = resolve(ROOT, "foliplus/js/core/layer/command/dispatch.ts");
const CONTROLLER = resolve(ROOT, "foliplus/js/control/LayerControl/controller.ts");
const ORDER_COMMANDS = resolve(
  ROOT,
  "foliplus/js/control/LayerControl/domain/orderCommand.ts",
);

/** Exact file|source-line exemptions; test fixtures are excluded by scope. */
const ALLOWED_RAW_TYPES: Record<string, string> = {};

const commandDirFiles = (): string[] => {
  const dir = resolve(ROOT, "foliplus/js/core/layer/command");
  return globSync({ cwd: dir, patterns: ["*.ts"], absolute: true }).sort();
};

const scanned = (): string[] => [...commandDirFiles(), CONTROLLER, ORDER_COMMANDS];

const staleAllowlist = (entries: Record<string, string>): string[] =>
  Object.keys(entries).filter(key => {
    const cut = key.indexOf("|");
    const file = key.slice(0, cut);
    const line = key.slice(cut + 1);
    return !readFileSync(file, "utf8")
      .split("\n")
      .some(actual => actual.trim() === line);
  });

const rawTypeViolations = (
  file: string,
  src: string,
  overrides: Record<string, string> = {},
): string[] => {
  const hits: string[] = [];
  for (const [i, line] of src.split("\n").entries()) {
    const m = line.match(/\btype:\s*(["'])([a-z-]+)\1/);
    if (!m) continue;
    const key = `${file}|${line.trim()}`;
    if (overrides[key] !== undefined || ALLOWED_RAW_TYPES[key] !== undefined) continue;
    hits.push(`${file}:${i + 1}: raw command type ${m[2]}`);
  }
  return hits;
};

const vocabularyOf = (src: string): string[] => {
  const block = src.match(/const COMMAND_TYPES = \{([\s\S]*?)\} as const/)?.[1] ?? "";
  return [...block.matchAll(/"([a-z-]+)"/g)].map(m => m[1]);
};

describe("command type vocabulary", () => {
  it("declares one twelve-value vocabulary in dispatch.ts", () => {
    const src = readFileSync(COMMAND, "utf8");
    const values = vocabularyOf(src);
    expect(values).toEqual([
      "reapply",
      "folder-move",
      "move",
      "create-folder",
      "rename-folder",
      "drop-slot",
      "filter-write",
      "present",
      "absent",
      "request-delete",
      "extension",
      "extension-clear",
    ]);
    expect(src).toMatch(
      /type CommandType = \(typeof COMMAND_TYPES\)\[keyof typeof COMMAND_TYPES\]/,
    );
  });

  it("uses no raw command type literal in controller or command modules", () => {
    const violations = scanned().flatMap(file =>
      rawTypeViolations(file, readFileSync(file, "utf8")),
    );
    expect(violations, "pass a named COMMAND constant instead of a literal").toEqual(
      [],
    );
  });

  it("detects an injected raw type in either scanned surface", () => {
    const controller = readFileSync(CONTROLLER, "utf8");
    const injected = controller.replace(/type:\s*[A-Z][A-Z_]+/, 'type: "reapply"');
    expect(injected).not.toBe(controller);
    expect(rawTypeViolations(CONTROLLER, injected)).not.toEqual([]);
    const command = readFileSync(COMMAND, "utf8");
    expect(
      rawTypeViolations(COMMAND, `${command}\nconst probe = { type: "declare" };\n`),
    ).not.toEqual([]);
  });

  it("keeps every exact allowlist entry anchored to a real line", () => {
    expect(staleAllowlist(ALLOWED_RAW_TYPES)).toEqual([]);
    // Negative control: an entry naming a line that no longer exists must be
    // reported, so the empty live table cannot turn this into a vacuous pass.
    expect(
      staleAllowlist({
        [`${COMMAND}|this type is not present in dispatch.ts`]: "retired exemption",
      }),
    ).toHaveLength(1);
  });
});
