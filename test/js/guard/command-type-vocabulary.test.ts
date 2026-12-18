// test/js/guard/command-type-vocabulary — command types are one source; callers never spell a type literal.
//
// The dispatcher owns COMMAND_TYPES; query/public owns LAYER_REASON. Controller
// and command modules must pass a named vocabulary constant to
// applyCommand/dispatchCommand and return a LAYER_REASON member instead of a
// reason literal: a raw value on either surface is a drift risk.
// Test fixtures are intentionally out of scope: they construct invalid stub
// commands to pin the rejection contract.
import { staleLineAllowlist } from "./shared/vocabulary-scan.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { globSync } from "tinyglobby";
import { describe, expect, it } from "vitest";
import { LAYER_API_CAPABILITIES } from "#core/layer/index.js";

const ROOT = process.cwd();
const COMMAND = resolve(ROOT, "foliplus/js/core/layer/command/dispatch.ts");
const PUBLIC = resolve(ROOT, "foliplus/js/core/layer/query/public.ts");
const VISIBILITY = resolve(ROOT, "foliplus/js/core/layer/visibility.ts");
const CONTROLLER = resolve(ROOT, "foliplus/js/control/LayerControl/controller.ts");
const ORDER_COMMANDS = resolve(
  ROOT,
  "foliplus/js/control/LayerControl/domain/orderCommand.ts",
);
const QUERY_API = resolve(ROOT, "foliplus/js/core/layer/query/api.ts");
const QUERY_PUBLIC = resolve(ROOT, "foliplus/js/core/layer/query/public.ts");
const GUIDE = resolve(ROOT, "doc/source/guide/layer-api.md");

/** The one public command table: LAYER_COMMAND_KINDS in query/public.ts. */
const publicKindsOf = (src: string): string[] => {
  const block =
    src.match(/const LAYER_COMMAND_KINDS = Object\.freeze\(\[([\s\S]*?)\] as const/) ??
    [];
  return [...(block[1] ?? "").matchAll(/"([a-z-]+)"/g)].map(m => m[1]);
};

/** The kind list, its compile-time exhaustiveness assertion and the guide row
 *  are one contract: advertising a kind nobody documents is drift. */
const publicCommandProblems = (publicSrc: string, guide: string): string[] => {
  const problems: string[] = [];
  const kinds = publicKindsOf(publicSrc);
  if (kinds.length === 0) problems.push("no public command kind is declared");
  if (!/Exclude<\s*LayerCommand\["kind"\],/.test(publicSrc)) {
    problems.push("the exhaustiveness assertion over LayerCommand is gone");
  }
  for (const kind of kinds) {
    if (!guide.includes(`\`${kind}\``)) {
      problems.push(`guide does not document command ${kind}`);
    }
  }
  return problems;
};

/** Exact file|source-line exemptions; test fixtures are excluded by scope. */
const ALLOWED_RAW_TYPES: Record<string, string> = {};

const commandDirFiles = (): string[] => {
  const dir = resolve(ROOT, "foliplus/js/core/layer/command");
  return globSync({ cwd: dir, patterns: ["*.ts"], absolute: true }).sort();
};

const scanned = (): string[] => [...commandDirFiles(), CONTROLLER, ORDER_COMMANDS];

/** The rejection vocabulary is owned by the command tier and consumed by the
 *  controller's one apply funnel (plus the write bridge). orderCommand's folder
 *  refusal reasons are a different vocabulary with their own owner. */
const rejectionScanned = (): string[] => [...commandDirFiles(), CONTROLLER, QUERY_API];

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

const rejectionOf = (src: string): string[] => {
  const block =
    src.match(/commandRejection: Object\.freeze\(\{([\s\S]*?)\}\)/)?.[1] ?? "";
  return [...block.matchAll(/"([a-zA-Z.]+)"/g)].map(m => m[1]);
};

/** A reason handed back as a literal forks the rejection vocabulary: the
 *  caller cannot branch on it and a typo silently invents a new code. */
const rawReasonViolations = (file: string, src: string): string[] => {
  const hits: string[] = [];
  for (const [i, line] of src.split("\n").entries()) {
    const m = line.match(/\breason:\s*(["'])([a-z-]+)\1/);
    if (m) hits.push(`${file}:${i + 1}: raw rejection reason ${m[2]}`);
  }
  return hits;
};

describe("command type vocabulary", () => {
  it("declares one nine-value vocabulary in dispatch.ts", () => {
    // invariant-red: test:declares one nine-value vocabulary in dispatch.ts
    const src = readFileSync(COMMAND, "utf8");
    const values = vocabularyOf(src);
    expect(values).toEqual([
      "reapply",
      "folder-move",
      "move",
      "create-folder",
      "rename-folder",
      "drop-slot",
      "present",
      "absent",
      "request-delete",
    ]);
    expect(src).toMatch(
      /type CommandType = \(typeof COMMAND_TYPES\)\[keyof typeof COMMAND_TYPES\]/,
    );
  });

  it("advertises exactly the documented public command kinds", () => {
    expect(
      publicCommandProblems(
        readFileSync(QUERY_PUBLIC, "utf8"),
        readFileSync(GUIDE, "utf8"),
      ),
    ).toEqual([]);
  });

  it("RED: an undocumented public kind is reported", () => {
    const injected = `const LAYER_COMMAND_KINDS = Object.freeze([
  "visibility",
  "ghost",
] as const satisfies readonly LayerCommand["kind"][]);
const EVERY_COMMAND_KIND_LISTED: Exclude<
  LayerCommand["kind"],
  (typeof LAYER_COMMAND_KINDS)[number]
> extends never
  ? true
  : never = true;`;
    expect(publicCommandProblems(injected, readFileSync(GUIDE, "utf8"))).toContain(
      "guide does not document command ghost",
    );
  });

  it("owns the rejection vocabulary in LAYER_REASON and nowhere else", () => {
    const src = readFileSync(PUBLIC, "utf8");
    expect(rejectionOf(src)).toEqual([
      "commandRejection.unknownType",
      "commandRejection.invalidDoc",
      "commandRejection.invalidPersist",
      "commandRejection.reentrant",
    ]);
    const dispatch = readFileSync(COMMAND, "utf8");
    expect(dispatch).not.toMatch(/const COMMAND_REJECTION|type CommandRejection/);
  });

  it("derives the visibility code type from LAYER_REASON", () => {
    const src = readFileSync(VISIBILITY, "utf8");
    expect(src).toMatch(
      /type VisibilityReasonCode =\s*\(typeof LAYER_REASON\.visibility\)\[keyof typeof LAYER_REASON\.visibility\];/,
    );
    expect(src).not.toMatch(/type VisibilityReasonCode =[^;]*\|/);
  });

  it("never imports a retired reason table in a test", () => {
    const tests = globSync({
      cwd: resolve(ROOT, "test/js"),
      patterns: ["**/*.ts"],
      absolute: true,
    });
    const offenders = tests.filter(file => {
      const src = readFileSync(file, "utf8");
      return /import[^;]*\b(COMMAND_REJECTION|CommandRejection|VisibilityReason)\b/.test(
        src,
      );
    });
    expect(offenders).toEqual([]);
  });

  it("keeps LAYER_REASON a production export, not a test-only one", () => {
    const prod = globSync({
      cwd: resolve(ROOT, "foliplus/js"),
      patterns: ["**/*.ts"],
      absolute: true,
    });
    const readers = prod.filter(file =>
      readFileSync(file, "utf8").includes("LAYER_REASON"),
    );
    // public.ts defines it, dispatch.ts and controller.ts consume it.
    expect(readers.length).toBeGreaterThanOrEqual(3);
    const definitions = readers.filter(file =>
      /const LAYER_REASON = Object\.freeze/.test(readFileSync(file, "utf8")),
    );
    expect(definitions.map(file => file.split(/[\\/]/).pop())).toEqual(["public.ts"]);
  });

  it("publishes exactly the command kinds the dispatcher accepts", () => {
    const src = readFileSync(PUBLIC, "utf8");
    const block =
      src.match(
        /const LAYER_COMMAND_KINDS = Object\.freeze\(\[([\s\S]*?)\] as const/,
      )?.[1] ?? "";
    const listed = [...block.matchAll(/"([A-Za-z-]+)"/g)].map(m => m[1]);
    expect(listed).toEqual([
      "visibility",
      "uiIntent",
      "filter",
      "filterReset",
      "filterDrop",
      "filterRevalidate",
    ]);
    expect([...LAYER_API_CAPABILITIES.commands]).toEqual(listed);
  });

  it("uses no raw rejection reason literal in controller or command modules", () => {
    const violations = rejectionScanned().flatMap(file =>
      rawReasonViolations(file, readFileSync(file, "utf8")),
    );
    expect(violations, "return a LAYER_REASON member instead of a literal").toEqual([]);
  });

  it("detects an injected raw rejection reason", () => {
    const command = readFileSync(COMMAND, "utf8");
    expect(
      rawReasonViolations(
        COMMAND,
        `${command}\nconst probe = { ok: false, reason: "declare" };\n`,
      ),
    ).not.toEqual([]);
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
    expect(
      staleLineAllowlist(ALLOWED_RAW_TYPES, file => readFileSync(file, "utf8")),
    ).toEqual([]);
    // Negative control: an entry naming a line that no longer exists must be
    // reported, so the empty live table cannot turn this into a vacuous pass.
    expect(
      staleLineAllowlist(
        { [`${COMMAND}|this type is not present in dispatch.ts`]: "retired exemption" },
        file => readFileSync(file, "utf8"),
      ),
    ).toHaveLength(1);
  });
});
