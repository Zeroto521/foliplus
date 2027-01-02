// test/js/guard/derived-field-write-points - the derived type mirror on LayerRecord keeps exactly one funnel, and the retired filter slot has no writer.
//
// `layerInfo.type` is a committed-value mirror of surface geometry. A second
// write site is a silent divergence: a type-filter read then sees a value no
// funnel published. The TypeScript AST is used instead of a regex so a plain or
// compound assignment to a property on a known identifier base
// (`layerInfo.type = ...`, `li.type += ...`, with `const li = layerInfo` tracked
// as an alias) is recognised, while comments and code-looking string contents
// are not. A literal element access (`layerInfo["type"]`, `layerInfo[\`type\`]`)
// is a write too. Scope limit: destructuring targets and writes through a
// non-const alias are NOT covered - assert only what the scan actually sees.
//
// The filter slot is retired as a mirror: the committed filter lives in
// filterStore (which falls back to the declaration channel), and the registry
// row keeps only the author's read-only `declaredFilter`. Both names are
// therefore scanned for writes with an empty allowlist, and LayerRecord must not
// declare `filter` again.
//
// Allowed funnels:
//   type - domain/count.ts getLayerType (lazy cache) and invalidateType (snapshot refresh)
import { APPLY_DOMAINS } from "./kit/applyDomainRegistry.js";
import { enclosing, sourceFile } from "./kit/ast.js";
import { walkFiles } from "./kit/sourceScan.js";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const REPO = process.cwd();
const MODEL_LAYER = "foliplus/js/core/layer/model/type.ts";
const MIRRORS = ["type"] as const;
type Mirror = (typeof MIRRORS)[number];
type Funnels = { file: string; funnels: string[] };
const ALLOWED: Record<Mirror, Funnels[]> = {
  type: [
    {
      file: "foliplus/js/control/LayerControl/domain/count.ts",
      funnels: ["getLayerType", "invalidateType"],
    },
  ],
};

interface Site {
  file: string;
  line: number;
  prop: string;
  enclosing: string;
}

/**
 * Collect every write to `layerInfo.<mirror>` / `li.<mirror>` in a tree.
 * Only an identifier base in the recognised set counts: a different object
 * that happens to carry a `type` field is unrelated. The assignment
 * operators cover plain and compound writes and the identifier base also
 * covers a destructuring-free alias introduced as `const li = layerInfo`.
 */
const collect = (
  root: string,
  mirrors: readonly string[] = MIRRORS,
  dir = "foliplus/js",
): Site[] => {
  const hits: Site[] = [];
  for (const file of walkFiles(join(root, dir), { extensions: [".ts"] })) {
    const rel = relative(root, file).replace(/\\/g, "/");
    const sf = sourceFile(rel, readFileSync(file, "utf8"));
    // Track local aliases of a LayerRecord-shaped value (e.g. `const li =
    // layerInfo`) so a write through the alias is still attributed to the
    // mirror rather than silently skipped.
    const aliases = new Set(["layerInfo", "li"]);
    /** The mirror a write target names, or null: a property access, or a
     *  string-literal element access, on a tracked alias. A computed key is
     *  read only when it is a literal - a runtime expression is not a name. */
    const writtenProp = (target: ts.Expression): string | null => {
      if (
        ts.isPropertyAccessExpression(target) &&
        ts.isIdentifier(target.expression) &&
        aliases.has(target.expression.text) &&
        mirrors.includes(target.name.text)
      ) {
        return target.name.text;
      }
      if (
        ts.isElementAccessExpression(target) &&
        ts.isIdentifier(target.expression) &&
        aliases.has(target.expression.text)
      ) {
        const key = target.argumentExpression;
        if (
          key &&
          (ts.isStringLiteral(key) || ts.isNoSubstitutionTemplateLiteral(key)) &&
          mirrors.includes(key.text)
        ) {
          return key.text;
        }
      }
      return null;
    };

    const visit = (node: ts.Node): void => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer &&
        ts.isIdentifier(node.initializer) &&
        aliases.has(node.initializer.text)
      ) {
        aliases.add(node.name.text);
      }
      if (
        ts.isBinaryExpression(node) &&
        /^(=|[+\-*/|&^]?=|\*\*=|\?\?=|&&=|\|\|=)$/.test(node.operatorToken.getText(sf))
      ) {
        const prop = writtenProp(node.left);
        if (prop !== null) {
          const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          hits.push({
            file: rel,
            line: line + 1,
            prop,
            enclosing: enclosing(node, sf),
          });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return hits;
};

// One production scan per (root, mirror set), reused across the assertions.
const SCAN_CACHE = new Map<string, Site[]>();
const productionHits = (root: string, mirrors: readonly string[] = MIRRORS): Site[] => {
  const key = `${root}|${mirrors.join(",")}`;
  const cached = SCAN_CACHE.get(key);
  if (cached) return cached;
  const hits = collect(root, mirrors);
  SCAN_CACHE.set(key, hits);
  return hits;
};

const format = (sites: Site[]): string =>
  sites.length === 0
    ? "  (none)"
    : sites
        .map(s => `  ${s.file}:${s.line} ${s.enclosing} writes ${s.prop}`)
        .join("\n");

describe("derived type write funnels", () => {
  it("scans the production tree, not an empty walk", () => {
    expect(productionHits(REPO).length, "no mirror writes found").toBeGreaterThan(0);
  }, 60_000); // Parses the whole foliplus/js tree with the TypeScript AST; slow on a cold cache, and the memoised result is reused by the assertion below.

  for (const prop of MIRRORS) {
    it(`routes every ${prop} write through its named funnel`, () => {
      const sites = productionHits(REPO).filter(site => site.prop === prop);
      const allowed = ALLOWED[prop];
      const isAllowed = (site: Site): boolean =>
        allowed.some(a => a.file === site.file && a.funnels.includes(site.enclosing));
      const stray = sites.filter(site => !isAllowed(site));
      expect(
        stray,
        `a bare ${prop} mirror write diverged from the funnel:\n${format(stray)}`,
      ).toEqual([]);
      // Every declared funnel must still exist: deleting one must not make the
      // guard silently vacuous (the write could move elsewhere unnoticed).
      for (const owner of allowed) {
        for (const funnel of owner.funnels) {
          expect(
            sites.some(site => site.file === owner.file && site.enclosing === funnel),
            `${prop} funnel ${funnel} in ${owner.file} no longer writes the mirror`,
          ).toBe(true);
        }
      }
    });
  }
});

/** LayerRecord's declared member names, parsed from the one model file. */
const layerInfoMembers = (source: string): string[] => {
  const sf = sourceFile(MODEL_LAYER, source);
  const names: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === "LayerRecord") {
      for (const member of node.members) {
        if (
          ts.isPropertySignature(member) &&
          member.name !== undefined &&
          ts.isIdentifier(member.name)
        ) {
          names.push(member.name.text);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return names;
};

describe("LayerRecord filter slot", () => {
  const members = layerInfoMembers(readFileSync(join(REPO, MODEL_LAYER), "utf8"));
  it("keeps no committed filter mirror", () => {
    expect(members).not.toContain("filter");
  });
  it("keeps the declared slot under its explicit name", () => {
    expect(members).toContain("declaredFilter");
  });
  it("reports an injected filter member (RED control)", () => {
    const injected = layerInfoMembers(
      "interface LayerRecord {\n  filter?: unknown;\n}",
    );
    expect(injected).toContain("filter");
  });
});

describe("retired filter mirror writes", () => {
  const RETIRED = ["filter", "declaredFilter"] as const;
  it("has no write point in production", () => {
    expect(collect(REPO, RETIRED)).toEqual([]);
  });
  it("flags an injected declaredFilter write through an alias (RED control)", () => {
    const root = mkdtempSync(join(tmpdir(), "retired-filter-"));
    try {
      const dir = join(root, "foliplus", "js", "core");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "x.ts"),
        [
          "const layerInfo = { declaredFilter: 0 };",
          "const li = layerInfo;",
          "li.declaredFilter = 1;",
        ].join("\n"),
      );
      expect(collect(root, RETIRED).map(s => `${s.prop}@${s.line}`)).toEqual([
        "declaredFilter@3",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("second mirror write point", () => {
  it("flags a type write outside the declared funnel", () => {
    const root = mkdtempSync(join(tmpdir(), "derived-write-second-"));
    try {
      const hostDir = join(root, "foliplus", "js", "control", "LayerControl", "domain");
      const strayDir = join(root, "foliplus", "js", "control", "Y");
      mkdirSync(hostDir, { recursive: true });
      mkdirSync(strayDir, { recursive: true });
      writeFileSync(
        join(hostDir, "count.ts"),
        [
          "function getLayerType(layerInfo: { type?: unknown }) {",
          "  layerInfo.type = 1;",
          "}",
          "export { getLayerType };",
        ].join("\n"),
      );
      writeFileSync(
        join(strayDir, "y.ts"),
        ["const li = { type: 0 };", "li.type = 2;"].join("\n"),
      );
      const sites = collect(root);
      expect(sites.map(s => `${s.file}:${s.enclosing}`).sort()).toEqual([
        "foliplus/js/control/LayerControl/domain/count.ts:getLayerType",
        "foliplus/js/control/Y/y.ts:(top-level)",
      ]);
      const allowed = ALLOWED.type;
      const isAllowed = (site: Site): boolean =>
        allowed.some(a => a.file === site.file && a.funnels.includes(site.enclosing));
      expect(sites.filter(s => !isAllowed(s)).map(s => s.file)).toEqual([
        "foliplus/js/control/Y/y.ts",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("scan semantics", () => {
  it("goes RED for a bare write, including through an alias, and ignores prose/strings", () => {
    const root = mkdtempSync(join(tmpdir(), "derived-write-"));
    try {
      const dir = join(root, "foliplus", "js", "control", "X");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "x.ts"),
        [
          "const layerInfo = { type: 0 };",
          "layerInfo.type = 1;",
          "const li = layerInfo;",
          "li.type = 2;",
          "li.type += 3;",
          'const note = "layerInfo.type = 99";',
          "// layerInfo.type = 42;",
          'layerInfo["type"] = 4;',
          'const read = layerInfo["type"];',
          "layerInfo[`type`] = 5;",
          "const readTpl = layerInfo[`type`];",
        ].join("\n"),
      );
      const hits = collect(root);
      expect(hits.map(h => `${h.prop}@${h.line}`)).toEqual([
        "type@2",
        "type@4",
        "type@5",
        "type@8",
        "type@10",
      ]);
      expect(hits.every(h => h.enclosing === "(top-level)")).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// The persisted domains: three stores, one declared write entry each.
//
// LayerIntentStore is the intent-domain store and writeIntent is its entry. A
// caller that names a mutator directly is a second write path - the shape that
// let the order domain drift before applyCommand became its funnel. The scan is
// the same AST alias walk as above; the allowlist is count-exact so a new call
// inside the entry is red too, and an entry that stops matching is stale.

const INTENT_MUTATORS = [
  "set",
  "setValue",
  "setRaw",
  "seedValues",
  "clear",
  "clearValue",
  "deleteRow",
  "mark",
  "unmark",
  "seedProvenance",
  "replaceProvenance",
  "replaceIntents",
  "clearAll",
  "loadFromPersisted",
] as const;

type IntentEntry = {
  readonly file: string;
  readonly funnels: readonly string[];
  readonly expected: number;
};

/** The one allowed entry: every mutator call lives in writeIntent, nine ops. */
const INTENT_ENTRY: IntentEntry = {
  file: "foliplus/js/control/LayerControl/domain/intentWrite.ts",
  funnels: ["writeIntent"],
  expected: 9,
};

interface IntentCall {
  file: string;
  line: number;
  method: string;
  enclosing: string;
}

interface IntentScan {
  calls: IntentCall[];
  files: number;
}

/** Every call of a LayerIntentStore mutator in a tree. The receiver is an
 *  @intentStore@ member or a const/parameter alias of one. */
const scanIntentCalls = (root: string, dir = "foliplus/js"): IntentScan => {
  const calls: IntentCall[] = [];
  let files = 0;
  for (const file of walkFiles(join(root, dir), { extensions: [".ts"] })) {
    files += 1;
    const rel = relative(root, file).replace(/\\/g, "/");
    const sf = sourceFile(rel, readFileSync(file, "utf8"));
    const aliases = new Set(["intentStore"]);
    const visit = (node: ts.Node): void => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer !== undefined &&
        /(^|\.)intentStore$/.test(node.initializer.getText(sf))
      ) {
        aliases.add(node.name.text);
      }
      if (
        ts.isParameter(node) &&
        ts.isIdentifier(node.name) &&
        (node.type?.getText(sf).includes("LayerIntentStore") ?? false)
      ) {
        aliases.add(node.name.text);
      }
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        (INTENT_MUTATORS as readonly string[]).includes(node.expression.name.text)
      ) {
        const receiver = node.expression.expression.getText(sf);
        if (aliases.has(receiver) || /(^|\.)intentStore$/.test(receiver)) {
          const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          calls.push({
            file: rel,
            line: line + 1,
            method: node.expression.name.text,
            enclosing: enclosing(node, sf),
          });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return { calls, files };
};

/** Stray mutator calls, and the count-exact check of the one entry. */
const intentProblems = (
  scan: IntentScan,
  entry: IntentEntry = INTENT_ENTRY,
): string[] => {
  const problems: string[] = [];
  const inEntry = scan.calls.filter(
    call => call.file === entry.file && entry.funnels.includes(call.enclosing),
  );
  for (const call of scan.calls) {
    if (!(call.file === entry.file && entry.funnels.includes(call.enclosing))) {
      problems.push(
        `${call.file}:${call.line} ${call.enclosing} calls intentStore.${call.method} outside writeIntent`,
      );
    }
  }
  if (inEntry.length !== entry.expected) {
    problems.push(
      `${entry.file}: writeIntent holds ${inEntry.length} mutator calls, expected ${entry.expected} (stale allowlist or a new write)`,
    );
  }
  return problems;
};

let intentScanCache: IntentScan | undefined;
const productionIntentScan = (): IntentScan => {
  intentScanCache ??= scanIntentCalls(REPO);
  return intentScanCache;
};

describe("intent domain write entry", () => {
  it("scans the production tree, not an empty walk", () => {
    const scan = productionIntentScan();
    expect(scan.files).toBeGreaterThan(300);
    expect(scan.calls.length).toBeGreaterThan(0);
  }, 60_000);

  it("routes every intent mutator call through writeIntent", () => {
    expect(intentProblems(productionIntentScan())).toEqual([]);
  });

  it("turns RED on a mutator call outside the entry", () => {
    const injected: IntentScan = {
      files: 1,
      calls: [
        {
          file: "foliplus/js/control/LayerControl/ui/stray.ts",
          line: 7,
          method: "setValue",
          enclosing: "strayWriter",
        },
      ],
    };
    expect(intentProblems(injected)).toContainEqual(
      expect.stringContaining(
        "strayWriter calls intentStore.setValue outside writeIntent",
      ),
    );
  });

  it("turns RED on a stale allowlist entry", () => {
    expect(intentProblems({ files: 1, calls: [] })).toContainEqual(
      expect.stringContaining("stale allowlist or a new write"),
    );
  });
});

/** Every `controlState.schedule(` call in production, with its enclosing function. */
const scanUiSchedules = (
  root: string,
): { file: string; line: number; enclosing: string }[] => {
  const hits: { file: string; line: number; enclosing: string }[] = [];
  for (const file of walkFiles(join(root, "foliplus/js"), { extensions: [".ts"] })) {
    const rel = relative(root, file).replace(/\\/g, "/");
    const sf = sourceFile(rel, readFileSync(file, "utf8"));
    const visit = (node: ts.Node): void => {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "schedule" &&
        /(^|\.)controlState$/.test(node.expression.expression.getText(sf))
      ) {
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        hits.push({ file: rel, line: line + 1, enclosing: enclosing(node, sf) });
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return hits;
};

const UI_ENTRY = {
  file: "foliplus/js/control/LayerControl/domain/uiPreferenceWrite.ts",
  funnels: ["writeUiPreference"],
  expected: 3,
};

/** Stray schedule calls, and the count-exact check of the one entry. */
const uiProblems = (
  hits: readonly { file: string; line: number; enclosing: string }[],
  entry = UI_ENTRY,
): string[] => {
  const problems: string[] = [];
  const inEntry = hits.filter(
    hit => hit.file === entry.file && entry.funnels.includes(hit.enclosing),
  );
  for (const hit of hits) {
    if (!(hit.file === entry.file && entry.funnels.includes(hit.enclosing))) {
      problems.push(
        `${hit.file}:${hit.line} ${hit.enclosing} calls controlState.schedule outside writeUiPreference`,
      );
    }
  }
  if (inEntry.length !== entry.expected) {
    problems.push(
      `${entry.file}: writeUiPreference holds ${inEntry.length} schedule calls, expected ${entry.expected} (stale allowlist or a new write)`,
    );
  }
  return problems;
};

describe("ui domain write entry", () => {
  it("scans the production tree and finds the entry's calls", () => {
    const hits = scanUiSchedules(REPO);
    expect(hits.length).toBeGreaterThan(0);
    expect(uiProblems(hits)).toEqual([]);
  });

  it("turns RED on a schedule call outside the entry", () => {
    expect(
      uiProblems([
        {
          file: "foliplus/js/control/LayerControl/ui/stray.ts",
          line: 7,
          enclosing: "strayWriter",
        },
      ]),
    ).toContainEqual(
      expect.stringContaining(
        "strayWriter calls controlState.schedule outside writeUiPreference",
      ),
    );
  });

  it("turns RED on a stale entry count", () => {
    expect(uiProblems([])).toContainEqual(
      expect.stringContaining("stale allowlist or a new write"),
    );
  });
});

describe("apply domain registry", () => {
  it("registers each domain once", () => {
    for (const domain of ["order", "intent", "ui"] as const) {
      expect(APPLY_DOMAINS.filter(row => row.domain === domain)).toHaveLength(1);
    }
  });

  it("names an owner guard that exists on disk", () => {
    const stems = new Set(
      readdirSync(join(REPO, "test/js/guard"))
        .filter(file => file.endsWith(".test.ts"))
        .map(file => file.replace(/\.test\.ts$/, "")),
    );
    for (const row of APPLY_DOMAINS) {
      for (const guard of row.ownerGuards) {
        expect(
          stems.has(guard),
          `${row.domain}: owner guard ${guard} is not on disk`,
        ).toBe(true);
      }
    }
  });

  it("pins the intent entry to writeIntent", () => {
    expect(APPLY_DOMAINS.find(row => row.domain === "intent")?.writeEntry).toBe(
      "writeIntent",
    );
  });

  it("pins the ui entry to writeUiPreference and marks it guarded", () => {
    const ui = APPLY_DOMAINS.find(row => row.domain === "ui");
    expect(ui?.writeEntry).toBe("writeUiPreference");
    expect(ui?.status).toBe("guarded");
  });
});

// ---------------------------------------------------------------------------
// The write-kind discriminants: the two domain tables are the only source of
// the strings. A call site that spells `kind: "drop"` again, or a union/case
// that goes back to a literal, would be accepted by the type and silently
// create a second copy of a value the table owns. The scan below is AST-based:
// it reads the second argument of every writeIntent / writeUiPreference call
// and the two definition files, so comments and code-looking strings never
// count. A non-inline write (a variable object) or a missing `kind` is flagged
// too: the guard expects the table member at the call site, not a copy.

const WRITE_KIND_TABLES = {
  writeIntent: "INTENT_WRITE_KIND",
  writeUiPreference: "UI_PREFERENCE_WRITE_KIND",
} as const;

const WRITE_KIND_DEFINITIONS = [
  "foliplus/js/control/LayerControl/domain/intentWrite.ts",
  "foliplus/js/control/LayerControl/domain/uiPreferenceWrite.ts",
] as const;

interface WriteKindScan {
  files: number;
  calls: number;
  problems: string[];
}

/** Every write call in one source, and the `kind` problems of each. */
const scanWriteKindSource = (
  rel: string,
  source: string,
): { calls: number; problems: string[] } => {
  const sf = sourceFile(rel, source);
  const problems: string[] = [];
  let calls = 0;
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      Object.prototype.hasOwnProperty.call(WRITE_KIND_TABLES, node.expression.text)
    ) {
      const write = node.expression.text as keyof typeof WRITE_KIND_TABLES;
      calls += 1;
      const table = WRITE_KIND_TABLES[write];
      let kind = "";
      const arg = node.arguments[1];
      if (arg !== undefined && ts.isObjectLiteralExpression(arg)) {
        for (const prop of arg.properties) {
          if (
            ts.isPropertyAssignment(prop) &&
            ts.isIdentifier(prop.name) &&
            prop.name.text === "kind"
          ) {
            kind = prop.initializer.getText(sf);
          }
        }
      }
      const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      if (!new RegExp(`^${table}\\.[A-Z][A-Z0-9_]*$`).test(kind)) {
        problems.push(
          `${rel}:${line + 1}: ${write} passes kind ${kind || "(missing)"} instead of a ${table} member`,
        );
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { calls, problems };
};

/** Every production write call and its kind problems. */
const scanWriteKindCalls = (root: string): WriteKindScan => {
  const scan: WriteKindScan = { files: 0, calls: 0, problems: [] };
  for (const file of walkFiles(join(root, "foliplus/js"), { extensions: [".ts"] })) {
    scan.files += 1;
    const rel = relative(root, file).replace(/\\/g, "/");
    const source = readFileSync(file, "utf8");
    const found = scanWriteKindSource(rel, source);
    scan.calls += found.calls;
    scan.problems.push(...found.problems);
  }
  return scan;
};

/** Literal `kind` type members and literal `case` labels in one definition file. */
const scanWriteKindDefinitionSource = (rel: string, source: string): string[] => {
  const sf = sourceFile(rel, source);
  const problems: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isPropertySignature(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "kind" &&
      node.type !== undefined &&
      ts.isLiteralTypeNode(node.type) &&
      ts.isStringLiteral(node.type.literal)
    ) {
      const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      problems.push(
        `${rel}:${line + 1}: kind is typed as the literal ${node.type.literal.text} instead of a table member`,
      );
    }
    if (ts.isCaseClause(node) && ts.isStringLiteral(node.expression)) {
      const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      problems.push(
        `${rel}:${line + 1}: switch case uses the literal ${node.expression.text} instead of a table member`,
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return problems;
};

describe("write-kind discriminants", () => {
  const scan = scanWriteKindCalls(REPO);

  it("scans the production tree, not an empty walk", () => {
    expect(scan.files).toBeGreaterThan(300);
    expect(scan.calls).toBeGreaterThanOrEqual(18);
    for (const write of Object.keys(WRITE_KIND_TABLES)) {
      expect(
        scanWriteKindSource("probe.ts", `const x = ${write}(store, { kind: "x" });`)
          .calls,
      ).toBe(1);
    }
  }, 60_000);

  it("names every write kind through its table, never a literal", () => {
    expect(scan.problems).toEqual([]);
  });

  it("keeps the domain definitions on table members", () => {
    const problems = WRITE_KIND_DEFINITIONS.flatMap(rel =>
      scanWriteKindDefinitionSource(rel, readFileSync(join(REPO, rel), "utf8")),
    );
    expect(problems).toEqual([]);
  });

  it("turns RED on a kind literal injected at a call site", () => {
    const rel = "foliplus/js/control/LayerControl/ui/state.ts";
    const source = readFileSync(join(REPO, rel), "utf8");
    const injected = source.replace(
      /kind: INTENT_WRITE_KIND\.HYDRATE/,
      'kind: "hydrate"',
    );
    expect(injected).not.toBe(source);
    expect(scanWriteKindSource(rel, injected).problems).not.toEqual([]);
  });

  it("turns RED on a literal case label or a literal kind type", () => {
    const intentRel = "foliplus/js/control/LayerControl/domain/intentWrite.ts";
    const intentSrc = readFileSync(join(REPO, intentRel), "utf8");
    const injectedCase = intentSrc.replace(
      /case INTENT_WRITE_KIND\.DROP:/,
      'case "drop":',
    );
    expect(injectedCase).not.toBe(intentSrc);
    expect(scanWriteKindDefinitionSource(intentRel, injectedCase)).not.toEqual([]);

    const uiRel = "foliplus/js/control/LayerControl/domain/uiPreferenceWrite.ts";
    const uiSrc = readFileSync(join(REPO, uiRel), "utf8");
    const injectedKind = uiSrc.replace(
      /readonly kind: typeof UI_PREFERENCE_WRITE_KIND\.FOLD;/,
      'readonly kind: "fold";',
    );
    expect(injectedKind).not.toBe(uiSrc);
    expect(scanWriteKindDefinitionSource(uiRel, injectedKind)).not.toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The surface-kind discriminants are also a closed table. `clearSurface` and
// `registerSurfaceCloser` take a SurfaceKind, so a literal argument would be a
// second spelling of a value SURFACE_KIND already owns. The scan below covers
// both call families in the production tree, including the argument position
// each helper uses, and has a RED fixture for each family.

const SURFACE_KIND_CALLS = {
  clearSurface: { argIndex: 1, table: "SURFACE_KIND" },
  registerSurfaceCloser: { argIndex: 0, table: "SURFACE_KIND" },
} as const;

interface SurfaceKindScan {
  files: number;
  calls: number;
  problems: string[];
}

/** Every surface call in one source, and the kind argument of each. */
const scanSurfaceKindSource = (
  rel: string,
  source: string,
): { calls: number; problems: string[] } => {
  const sf = sourceFile(rel, source);
  const problems: string[] = [];
  let calls = 0;
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      Object.prototype.hasOwnProperty.call(SURFACE_KIND_CALLS, node.expression.text)
    ) {
      const call =
        SURFACE_KIND_CALLS[node.expression.text as keyof typeof SURFACE_KIND_CALLS];
      calls += 1;
      const arg = node.arguments[call.argIndex];
      const kind = arg?.getText(sf) ?? "";
      const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      if (!new RegExp(`^${call.table}\\.[A-Z][A-Z0-9_]*$`).test(kind)) {
        problems.push(
          `${rel}:${line + 1}: ${node.expression.text} passes kind ${kind || "(missing)"} instead of a ${call.table} member`,
        );
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { calls, problems };
};

/** Every production surface call and its kind problems. */
const scanSurfaceKindCalls = (root: string): SurfaceKindScan => {
  const scan: SurfaceKindScan = { files: 0, calls: 0, problems: [] };
  for (const file of walkFiles(join(root, "foliplus/js"), { extensions: [".ts"] })) {
    scan.files += 1;
    const rel = relative(root, file).replace(/\\/g, "/");
    const source = readFileSync(file, "utf8");
    const found = scanSurfaceKindSource(rel, source);
    scan.calls += found.calls;
    scan.problems.push(...found.problems);
  }
  return scan;
};

describe("surface-kind call sites", () => {
  const scan = scanSurfaceKindCalls(REPO);

  it("scans the production tree and finds both surface call families", () => {
    expect(scan.files).toBeGreaterThan(300);
    expect(scan.calls).toBeGreaterThanOrEqual(10);
    expect(
      scanSurfaceKindSource("probe.ts", 'clearSurface(ui, "attrs");').problems,
    ).not.toEqual([]);
    expect(
      scanSurfaceKindSource("probe.ts", 'registerSurfaceCloser("attrs", close);')
        .problems,
    ).not.toEqual([]);
  }, 60_000);

  it("names every surface call kind through SURFACE_KIND, never a literal", () => {
    expect(scan.problems).toEqual([]);
  });

  it("turns RED on a literal clearSurface or registerSurfaceCloser argument", () => {
    const rel = "foliplus/js/control/LayerControl/ui/overlayPanel/attr.ts";
    const source = readFileSync(join(REPO, rel), "utf8");
    const clearInjected = source.replace(
      /clearSurface\(ui, SURFACE_KIND\.ATTRS\)/,
      'clearSurface(ui, "attrs")',
    );
    expect(clearInjected).not.toBe(source);
    expect(scanSurfaceKindSource(rel, clearInjected).problems).not.toEqual([]);

    const closerInjected = source.replace(
      /registerSurfaceCloser\(SURFACE_KIND\.ATTRS/,
      'registerSurfaceCloser("attrs"',
    );
    expect(closerInjected).not.toBe(source);
    expect(scanSurfaceKindSource(rel, closerInjected).problems).not.toEqual([]);
  });
});
