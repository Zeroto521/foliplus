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
import { relative, resolve } from "node:path";
import { globSync } from "tinyglobby";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  LAYER_API_CAPABILITIES,
  LAYER_COMMAND,
  type LayerCommand,
} from "#core/layer/index.js";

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
const QUERY_TYPE = resolve(ROOT, "foliplus/js/core/layer/query/type.ts");
const BARREL = resolve(ROOT, "foliplus/js/core/layer/index.ts");
const JS_ROOT = resolve(ROOT, "foliplus/js");
const GUIDE = resolve(ROOT, "doc/source/guide/layer-api.md");
/** Where a vocabulary definition (or a fork of it) could live: the production
 *  tree plus tests and build scripts, not just foliplus/js. */
const DEFINITION_ROOTS = ["foliplus/js", "test/js", "script"];
/** The vocabulary names that must each have exactly one definition. */
const VOCABULARY_NAMES = ["LAYER_COMMAND", "LAYER_COMMAND_KINDS"] as const;
/** The three-tree source cache; callers get a copy because they inject probes. */
let definitionSources: Map<string, string> | undefined;

/** The one public command table: the named LAYER_COMMAND members. */
const commandMembersOf = (src: string): [string, string][] => {
  const block =
    src.match(/const LAYER_COMMAND = Object\.freeze\(\{([\s\S]*?)\} as const\)/)?.[1] ??
    "";
  return [...block.matchAll(/([A-Z_]+):\s*"([a-zA-Z-]+)"/g)].map(m => [m[1], m[2]]);
};

/** The member object, the derived kind list, the command union, the barrel and
 *  the guide row are one contract: advertising a kind nobody documents, or a
 *  list that stops deriving from the members, is drift. */
const publicCommandProblems = (
  publicSrc: string,
  guide: string,
  typeSrc: string,
  barrel: string,
): string[] => {
  const problems: string[] = [];
  const members = commandMembersOf(publicSrc);
  const kinds = members.map(([, value]) => value);
  if (kinds.length === 0) problems.push("no public command kind is declared");
  if (new Set(kinds).size !== kinds.length) {
    problems.push("a public command kind is declared twice");
  }
  if (!/Exclude<\s*LayerCommand\["kind"\],/.test(publicSrc)) {
    problems.push("the exhaustiveness assertion over LayerCommand is gone");
  }
  if (
    !/Exclude<\s*\(typeof LAYER_COMMAND\)\[keyof typeof LAYER_COMMAND\],/.test(
      publicSrc,
    )
  ) {
    problems.push("the reverse assertion (member without a command arm) is gone");
  }
  const listBlock =
    publicSrc.match(
      /const LAYER_COMMAND_KINDS = Object\.freeze\(\[([\s\S]*?)\] as const/,
    )?.[1] ?? "";
  const listed = [...listBlock.matchAll(/LAYER_COMMAND\.([A-Z_]+)/g)].map(m => m[1]);
  if (listed.join(",") !== members.map(([name]) => name).join(",")) {
    problems.push("LAYER_COMMAND_KINDS does not derive from every member in order");
  }
  if (/["']/.test(listBlock)) {
    problems.push("LAYER_COMMAND_KINDS contains a raw kind literal");
  }
  const typedKinds = [
    ...typeSrc.matchAll(/readonly kind: typeof LAYER_COMMAND\.([A-Z_]+);/g),
  ].map(m => m[1]);
  if (typedKinds.join(",") !== members.map(([name]) => name).join(",")) {
    problems.push("LayerCommand kind fields do not derive from every member");
  }
  if (!/LAYER_COMMAND/.test(barrel)) {
    problems.push("the core/layer barrel does not export LAYER_COMMAND");
  }
  for (const kind of kinds) {
    if (!guide.includes(`\`${kind}\``)) {
      problems.push(`guide does not document command ${kind}`);
    }
  }
  return problems;
};

/** Non-command `kind` domains that legitimately spell a public command word:
 *  panel/surface discriminants, never a LayerCommand. Exact file + matched
 *  text; an entry that stops matching is stale. */
const SURFACE_KIND_ALLOWED: Record<string, string> = {
  'control/LayerControl/ui/listPanel/railAdapter.ts|kind === "filter"':
    "overlay panel surface discriminant, not a LayerCommand",
  'control/LayerControl/ui/overlayPanel/filter.ts|kind: "filter"':
    "overlay panel surface tag passed to openSurface, not a LayerCommand",
  'control/LayerControl/ui/overlayPanel/index.ts|kind === "filter"':
    "open surface discriminant, not a LayerCommand",
  'control/LayerControl/ui/overlayPanel/openSurface.ts|kind: "filter"':
    "open surface union member, not a LayerCommand",
};

/** One command kind spelled as a raw literal anywhere in production: object
 *  construction, discriminant comparison or switch case. Every string form
 *  counts: single and double quotes and a substitution-free template literal. */
const COMMAND_KIND_LITERAL =
  /(?:\bkind\s*:\s*|\bkind\s*[!=]==\s*|case\s+)(["'`])(visibility|uiIntent|filter|filterReset|filterDrop|filterRevalidate)\1/g;

const commandLiteralScan = (
  files: Map<string, string>,
): { violations: string[]; stale: string[] } => {
  const violations: string[] = [];
  const hit = new Set<string>();
  for (const [file, src] of files) {
    for (const match of src.matchAll(COMMAND_KIND_LITERAL)) {
      const key = `${file}|${match[0]}`;
      if (SURFACE_KIND_ALLOWED[key] !== undefined) {
        hit.add(key);
        continue;
      }
      violations.push(`${file}: raw command kind ${match[2]}`);
    }
  }
  const stale = Object.keys(SURFACE_KIND_ALLOWED).filter(key => !hit.has(key));
  return { violations, stale };
};

/** Definition sites of `name` in one source, as `file:line`.
 *
 *  AST-based on purpose: a comment or string that spells the name is not a
 *  definition, and every variable-statement modifier form is covered
 *  (`export const`, `declare let`, ...) because the modifier list is not part
 *  of the match. A re-export (`export { LAYER_COMMAND }`) is not a variable
 *  statement, so the barrel legitimately forwards the owner. */
const definitionSitesOf = (file: string, src: string, name: string): string[] => {
  // Cheap text prefilter: a file that does not even spell the name cannot
  // declare it, so the AST parse (the expensive part) runs on a handful.
  if (!src.includes(name)) return [];
  const sf = ts.createSourceFile(
    file,
    src,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".js") ? ts.ScriptKind.JS : ts.ScriptKind.TS,
  );
  const sites: string[] = [];
  for (const statement of sf.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || declaration.name.text !== name) {
        continue;
      }
      const line = sf.getLineAndCharacterOfPosition(declaration.getStart(sf)).line + 1;
      sites.push(`${file}:${line}`);
    }
  }
  return sites;
};

/** The vocabulary must have exactly one definition. A second LAYER_COMMAND (or
 *  kind list) anywhere in the JS, test or build tree would fork the words
 *  without tripping the literal scan, which only looks at command sites. */
const commandDefinitionProblems = (files: Map<string, string>): string[] => {
  const problems: string[] = [];
  for (const name of VOCABULARY_NAMES) {
    const owners = [...files]
      .flatMap(([file, src]) => definitionSitesOf(file, src, name))
      .sort();
    if (
      owners.length !== 1 ||
      !owners[0].startsWith("foliplus/js/core/layer/query/public.ts:")
    ) {
      problems.push(
        `${name} defined in [${owners.join(", ")}], expected only foliplus/js/core/layer/query/public.ts`,
      );
    }
  }
  return problems;
};

const definitionFiles = (): Map<string, string> => {
  if (definitionSources === undefined) {
    definitionSources = new Map<string, string>();
    for (const root of DEFINITION_ROOTS) {
      const abs = resolve(ROOT, root);
      for (const file of globSync({
        cwd: abs,
        patterns: ["**/*.{ts,mjs,cjs,js}"],
        absolute: true,
      })) {
        definitionSources.set(
          relative(ROOT, file).replace(/\\/g, "/"),
          readFileSync(file, "utf8"),
        );
      }
    }
  }
  return new Map(definitionSources);
};

const productionFiles = (): Map<string, string> => {
  const out = new Map<string, string>();
  for (const file of globSync({
    cwd: JS_ROOT,
    patterns: ["**/*.ts"],
    absolute: true,
  })) {
    out.set(
      file.slice(JS_ROOT.length + 1).replace(/\\/g, "/"),
      readFileSync(file, "utf8"),
    );
  }
  return out;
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
        readFileSync(QUERY_TYPE, "utf8"),
        readFileSync(BARREL, "utf8"),
      ),
    ).toEqual([]);
  });

  it("RED: an undocumented public kind is reported", () => {
    const publicSrc = readFileSync(QUERY_PUBLIC, "utf8").replace(
      'FILTER_REVALIDATE: "filterRevalidate",',
      'FILTER_REVALIDATE: "filterRevalidate",\n  GHOST: "ghost",',
    );
    expect(
      publicCommandProblems(
        publicSrc,
        readFileSync(GUIDE, "utf8"),
        readFileSync(QUERY_TYPE, "utf8"),
        readFileSync(BARREL, "utf8"),
      ),
    ).toContain("guide does not document command ghost");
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
    const listed = commandMembersOf(src).map(([, value]) => value);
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

  it("keeps every public command kind behind LAYER_COMMAND in production", () => {
    const files = productionFiles();
    const { violations, stale } = commandLiteralScan(files);
    expect(violations, "dispatch LAYER_COMMAND.<MEMBER> instead").toEqual([]);
    expect(stale, "surface-kind allowlist entry no longer matches").toEqual([]);
  });

  it("declares the command vocabulary once across the JS, test and script trees", () => {
    expect(commandDefinitionProblems(definitionFiles())).toEqual([]);
  });

  it("RED: a raw command kind literal in a control is reported", () => {
    const files = productionFiles();
    files.set(
      "control/LayerControl/probe.ts",
      'api.dispatch({ kind: "filterReset", id });',
    );
    expect(commandLiteralScan(files).violations).toContain(
      "control/LayerControl/probe.ts: raw command kind filterReset",
    );
  });

  it("RED: single-quoted and template command kinds are reported", () => {
    const files = new Map([
      [
        "control/LayerControl/probe.ts",
        "api.dispatch({ kind: 'filterReset', id });\napi.dispatch({ kind: `filterDrop`, id, source });",
      ],
    ]);
    expect(commandLiteralScan(files).violations).toEqual([
      "control/LayerControl/probe.ts: raw command kind filterReset",
      "control/LayerControl/probe.ts: raw command kind filterDrop",
    ]);
  });

  it("RED: a second command vocabulary definition is reported", () => {
    const files = definitionFiles();
    files.set(
      "test/js/guard/probe.ts",
      'const LAYER_COMMAND = { FILTER: "filter" } as const;',
    );
    const problems = commandDefinitionProblems(files);
    expect(
      problems.some(
        problem =>
          problem.startsWith("LAYER_COMMAND defined in [") &&
          problem.includes("test/js/guard/probe.ts:1") &&
          problem.includes("foliplus/js/core/layer/query/public.ts:"),
      ),
    ).toBe(true);
  });

  it("RED: a let/var fork outside the production tree is reported too", () => {
    const files = definitionFiles();
    files.set("script/probe.mjs", "let LAYER_COMMAND_KINDS = [];");
    expect(
      commandDefinitionProblems(files).some(
        problem =>
          problem.includes("LAYER_COMMAND_KINDS") &&
          problem.includes("script/probe.mjs:1"),
      ),
    ).toBe(true);
  });

  it("RED: an exported second definition is reported", () => {
    // `export const` is the most common way to fork a vocabulary, and a
    // line-anchored const/let/var regex would miss it.
    const files = definitionFiles();
    files.set(
      "test/js/guard/probe.ts",
      'export const LAYER_COMMAND = { FILTER: "filter" } as const;',
    );
    expect(
      commandDefinitionProblems(files).some(
        problem =>
          problem.startsWith("LAYER_COMMAND defined in [") &&
          problem.includes("test/js/guard/probe.ts:1"),
      ),
    ).toBe(true);
  });

  it("does not treat a comment or a string spelling as a definition", () => {
    const files = definitionFiles();
    files.set(
      "test/js/guard/probe.ts",
      '// const LAYER_COMMAND = 1;\nconst text = "let LAYER_COMMAND_KINDS";',
    );
    expect(commandDefinitionProblems(files)).toEqual([]);
  });

  it("does not treat a re-export as a second definition", () => {
    const files = definitionFiles();
    files.set(
      "test/js/guard/probe.ts",
      'export { LAYER_COMMAND } from "#core/layer/index.js";',
    );
    expect(commandDefinitionProblems(files)).toEqual([]);
  });

  it("builds every public command from the named members", () => {
    const commands = [
      { kind: LAYER_COMMAND.VISIBILITY, id: "a", visible: true },
      { kind: LAYER_COMMAND.UI_INTENT, id: "a", intent: "reveal" },
      { kind: LAYER_COMMAND.FILTER, id: "a", source: "generic", value: undefined },
      { kind: LAYER_COMMAND.FILTER_RESET, id: "a" },
      { kind: LAYER_COMMAND.FILTER_DROP, id: "a", source: "generic" },
      { kind: LAYER_COMMAND.FILTER_REVALIDATE, id: "a", source: "generic" },
    ] satisfies LayerCommand[];
    expect(commands.map(command => command.kind)).toEqual([
      "visibility",
      "uiIntent",
      "filter",
      "filterReset",
      "filterDrop",
      "filterRevalidate",
    ]);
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
