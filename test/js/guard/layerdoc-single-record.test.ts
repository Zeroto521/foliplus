// test/js/guard/layerdoc-single-record — the aggregated LayerDoc record keeps
// one key, one debounce value and exactly one flush timer, owned by the generic
// persistence kernel. A second storage suffix, a second debounce value or a
// second timer construction is a regression: one record owns order/intent/ui.
//
// The same guard owns the record's layout and ownership: core/layer has one
// reviewed root file set (and no root *Doc.ts), the LayerDoc registry is
// imported only from inside its own cluster, every domain registers exactly
// once with one codec, and nothing outside the registry reaches storage
// directly. Every rule is fed an injected tree that must turn it RED, so a
// relaxation cannot stay silently green.
import { walkProductionTs } from "./shared/source-scan.js";
import { codeOnly } from "./shared/vocabulary-scan.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(".");
const JS_ROOT = resolve(ROOT, "foliplus/js");
/** Paths in this file are relative to foliplus/js (the walked root). */
const LAYER_ROOT = "core/layer";
const LAYER_DOC_DIR = "core/layer/model/layerDoc/";
const LAYER_DOC_INDEX = `${LAYER_DOC_DIR}index.ts`;
const LAYER_DOC_RECORD = `${LAYER_DOC_DIR}record.ts`;
const CONTROL_ROOT = "control/LayerControl";
/** The generic kernel that owns the record's single flush timer. */
const KERNEL_QUEUE = "core/persistence/queue.ts";
const SUFFIX = "layer_doc";

/** Read one production module by its foliplus/js-relative path. */
const readJs = (rel: string): string => readFileSync(resolve(JS_ROOT, rel), "utf8");
const relative = (file: string): string =>
  file
    .slice(JS_ROOT.length)
    .replace(/^[\\/]/, "")
    .split(/[\\/]/)
    .join("/");

const productionSources = (): Map<string, string> => {
  const out = new Map<string, string>();
  for (const file of walkProductionTs(JS_ROOT)) {
    out.set(relative(file), readFileSync(file, "utf8"));
  }
  return out;
};

/** Every `const STORAGE_SUFFIX = "..." as const` declaration. */
const suffixDeclarations = (
  sources: Map<string, string>,
): { file: string; suffix: string }[] => {
  const out: { file: string; suffix: string }[] = [];
  for (const [file, src] of sources) {
    const re = /const STORAGE_SUFFIX\s*=\s*"([^"]+)"\s*as\s*const/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(codeOnly(src))) !== null) out.push({ file, suffix: m[1] });
  }
  return out;
};

/** The one file that may spell the aggregated suffix literal. */
const SUFFIX_ALLOWLIST: Record<string, string> = {
  [LAYER_DOC_RECORD]: "the aggregated record's suffix declaration",
};

/** Files spelling the layer_doc literal in code, whatever the declaration
 *  shape (const, object value, template string, single or double quotes). */
const suffixLiteralSites = (sources: Map<string, string>): Map<string, number> => {
  const out = new Map<string, number>();
  for (const [file, src] of sources) {
    const hits =
      codeOnly(src).match(/"layer_doc"|'layer_doc'|`layer_doc`/g)?.length ?? 0;
    if (hits > 0) out.set(file, hits);
  }
  return out;
};

/** Timer constructions in one module's source: a direct debounce, a debounce
 *  imported under an alias, and a bare setTimeout all count. */
const timerSites = (src: string): { debounce: number; setTimeout: number } => {
  const code = codeOnly(src);
  const aliases = [
    ...code.matchAll(/import\s*\{[^}]*\bdebounce\s+as\s+(\w+)[^}]*\}/g),
  ].map(match => match[1]);
  const debounce =
    (code.match(/\bdebounce\s*\(/g)?.length ?? 0) +
    aliases.reduce(
      (total, alias) =>
        total + (code.match(new RegExp(`\\b${alias}\\s*\\(`, "g"))?.length ?? 0),
      0,
    );
  return {
    debounce,
    setTimeout: code.match(/\bsetTimeout\s*\(/g)?.length ?? 0,
  };
};

/** `SAVE_DEBOUNCE_MS = <number>` declarations across production. */
const debounceValueDeclarations = (
  sources: Map<string, string>,
): { file: string; value: string }[] => {
  const out: { file: string; value: string }[] = [];
  for (const [file, src] of sources) {
    const re = /const SAVE_DEBOUNCE_MS\s*=\s*(\d+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(codeOnly(src))) !== null) out.push({ file, value: m[1] });
  }
  return out;
};

// ── Layout: one reviewed root file set ──────────────────────────────────────

/** The exact core/layer root file set. A new root module is a reviewed change:
 *  the tree keeps its layers in directories, so only the tier's own entry
 *  points live at the root. Each reason says what the module is. */
const ROOT_ALLOWLIST: readonly { file: string; reason: string }[] = [
  { file: "api.ts", reason: "the LayerAPI facade and the control registration" },
  { file: "const.ts", reason: "shared layer constants and the closed vocabularies" },
  { file: "geometry.ts", reason: "geometry predicates over layer features" },
  { file: "hitTarget.ts", reason: "the interactive hit-target helper" },
  {
    file: "index.ts",
    reason: "the tier barrel: the only public entry into core/layer",
  },
  { file: "intent.ts", reason: "the layer intent vocabulary (INTENT, STYLE_MODE, …)" },
  { file: "role.ts", reason: "the role vocabulary for base/overlay layers" },
  { file: "snapshot.ts", reason: "the feature snapshot builder" },
  { file: "visibility.ts", reason: "the visibility projection" },
];

/** Files directly under core/layer, as paths relative to it. */
const rootFiles = (sources: Map<string, string>): string[] =>
  [...sources.keys()]
    .filter(file => file.startsWith(`${LAYER_ROOT}/`))
    .map(file => file.slice(LAYER_ROOT.length + 1))
    .filter(rest => !rest.includes("/"))
    .sort();

/** A root module ending in Doc.ts would restart the pre-consolidation layout. */
const rootDocFiles = (sources: Map<string, string>): string[] =>
  rootFiles(sources).filter(file => /Doc\.ts$/.test(file));

// ── Registry ownership ─────────────────────────────────────────────────────

/** Canonical foliplus/js-relative module a specifier names, or null when the
 *  specifier is neither relative nor a #core alias. */
const resolveSpecifier = (file: string, spec: string): string | null => {
  const module = (path: string): string => path.replace(/\.js$/, ".ts");
  if (spec.startsWith("#core/")) return module(`core/${spec.slice("#core/".length)}`);
  if (!spec.startsWith(".")) return null;
  const parts = file.split("/").slice(0, -1);
  for (const segment of spec.split("/")) {
    if (segment === "..") parts.pop();
    else if (segment !== ".") parts.push(segment);
  }
  return module(parts.join("/"));
};

/** Files importing (or re-exporting) the LayerDoc registry. */
const recordImporters = (sources: Map<string, string>): string[] => {
  const out = new Set<string>();
  for (const [file, src] of sources) {
    for (const match of codeOnly(src).matchAll(/from\s+["']([^"']+)["']/g)) {
      if (resolveSpecifier(file, match[1] ?? "") === LAYER_DOC_RECORD) out.add(file);
    }
  }
  return [...out].sort();
};

/** The cluster is the only legal importer: the door re-exports the record API,
 *  and the two domain owners join it. A module outside the cluster that reaches
 *  the registry would bypass the door. */
const RECORD_IMPORTERS = [
  LAYER_DOC_INDEX,
  `${LAYER_DOC_DIR}intent.ts`,
  `${LAYER_DOC_DIR}order.ts`,
].sort();

// ── Domain registry ───────────────────────────────────────────────────────

/** One `layerDocDomainOf(map, "<domain>", CODEC)` call site. */
type DomainRegistration = { file: string; domain: string; codec: string };

/** The LayerDoc domain table as its owner declares it (member -> stored name).
 *  A registration may spell the member instead of the literal, so the scans
 *  below resolve it through this map rather than assuming a literal. */
const layerDocDomainNames = (sources: Map<string, string>): Map<string, string> => {
  const src = sources.get(LAYER_DOC_RECORD) ?? "";
  const block =
    codeOnly(src).match(/const LAYER_DOC_DOMAIN = \{([\s\S]*?)\}\s*as const;/)?.[1] ??
    "";
  return new Map(
    [...block.matchAll(/([A-Z_]+):\s*"([^"]+)"/g)].map(match => [match[1]!, match[2]!]),
  );
};

/** `<map>, "<domain>" | LAYER_DOC_DOMAIN.MEMBER, CODEC` after a
 *  layerDocDomainOf call. */
const DOMAIN_CALL =
  /layerDocDomainOf\s*(?:<[^>]*>)?\(\s*[^,()]+,\s*(?:"([^"]+)"|LAYER_DOC_DOMAIN\.([A-Z_]+))\s*,\s*([A-Za-z_$][\w$]*)\s*[,)]/g;

/** The domain one call names, or undefined when its member is not in the table. */
const domainOfCall = (
  match: RegExpMatchArray,
  names: Map<string, string>,
): string | undefined => match[1] ?? names.get(match[2]!);

/** Every literal domain registration in the production tree. */
const domainRegistrations = (sources: Map<string, string>): DomainRegistration[] => {
  const names = layerDocDomainNames(sources);
  const out: DomainRegistration[] = [];
  for (const [file, src] of sources) {
    for (const match of codeOnly(src).matchAll(DOMAIN_CALL)) {
      const domain = domainOfCall(match, names);
      if (domain !== undefined) out.push({ file, domain, codec: match[3]! });
    }
  }
  return out.sort((a, b) =>
    `${a.domain}:${a.file}`.localeCompare(`${b.domain}:${b.file}`),
  );
};

/** The exact registry: order and intent are core-owned, ui is the component
 *  slice registered by LayerControl with its own codec. */
const DOMAIN_REGISTRATIONS: readonly DomainRegistration[] = [
  { file: `${LAYER_DOC_DIR}intent.ts`, domain: "intent", codec: "INTENT_CODEC" },
  { file: `${LAYER_DOC_DIR}order.ts`, domain: "order", codec: "ORDER_CODEC" },
  {
    file: "control/LayerControl/persistence/controlState.ts",
    domain: "ui",
    codec: "UI_CODEC",
  },
];

/** Registry rule violations: one codec per domain, one domain per codec, and
 *  one registration site per domain. Pure, so RED is injected below. */
const domainProblems = (registrations: readonly DomainRegistration[]): string[] => {
  const problems: string[] = [];
  const codecsByDomain = new Map<string, string[]>();
  const domainsByCodec = new Map<string, string[]>();
  for (const row of registrations) {
    codecsByDomain.set(row.domain, [
      ...(codecsByDomain.get(row.domain) ?? []),
      row.codec,
    ]);
    domainsByCodec.set(row.codec, [
      ...(domainsByCodec.get(row.codec) ?? []),
      row.domain,
    ]);
  }
  for (const [domain, codecs] of codecsByDomain) {
    const distinct = [...new Set(codecs)].sort();
    if (distinct.length > 1) {
      problems.push(
        `domain "${domain}" is registered with several codecs: ${distinct.join(", ")}`,
      );
    }
    if (codecs.length > 1) {
      problems.push(
        `domain "${domain}" has ${codecs.length} registration sites (expected 1)`,
      );
    }
  }
  for (const [codec, domains] of domainsByCodec) {
    const distinct = [...new Set(domains)].sort();
    if (distinct.length > 1) {
      problems.push(
        `codec ${codec} is registered under several domains: ${distinct.join(", ")}`,
      );
    }
  }
  return problems;
};

/** layerDocDomainOf calls the literal scan above cannot read: a dynamic domain
 *  or codec would silently escape the registry. */
const unreadableDomainCalls = (sources: Map<string, string>): string[] => {
  const names = layerDocDomainNames(sources);
  const problems: string[] = [];
  for (const [file, src] of sources) {
    const code = codeOnly(src);
    const calls = [...code.matchAll(/layerDocDomainOf\s*(?:<[^>]*>)?\(/g)].length;
    const readable = [...code.matchAll(DOMAIN_CALL)].filter(
      match => domainOfCall(match, names) !== undefined,
    ).length;
    if (calls > readable) {
      problems.push(
        `${file}: ${calls - readable} layerDocDomainOf call(s) with no literal domain/codec`,
      );
    }
  }
  return problems;
};

/** One row of the core domain declaration table in the LayerDoc door. */
type DomainTableEntry = { key: string; name: string; codec: string; of: string };

/** Rows of `LAYER_DOC_DOMAINS` in one source text. */
const domainTableEntries = (
  src: string,
  names: Map<string, string> = new Map(),
): DomainTableEntry[] => {
  const block =
    codeOnly(src).match(/const LAYER_DOC_DOMAINS = \{([\s\S]*?)\n\} as const;/)?.[1] ??
    "";
  return [
    ...block.matchAll(
      /(\w+):\s*domainKit\((?:LAYER_DOC_DOMAIN\.([A-Z_]+)|"([^"]+)"),\s*([A-Za-z_$][\w$]*),\s*([A-Za-z_$][\w$]*)\)/g,
    ),
  ]
    .map(match => ({
      key: match[1]!,
      name: match[2] !== undefined ? names.get(match[2]) : match[3],
      codec: match[4]!,
      of: match[5]!,
    }))
    .filter((row): row is DomainTableEntry => row.name !== undefined);
};

/** The core-owned rows: order and intent only. `ui` stays a component slice. */
const DOMAIN_TABLE: readonly DomainTableEntry[] = [
  { key: "order", name: "order", codec: "ORDER_CODEC", of: "orderDomainOf" },
  { key: "intent", name: "intent", codec: "INTENT_CODEC", of: "layerIntentDomainOf" },
];

// ── Direct storage access ──────────────────────────────────────────────────

type StorageImport = { file: string; named: string[] };

/** The two trees that must reach storage only through the LayerDoc registry. */
const inStorageScope = (file: string): boolean =>
  file.startsWith(`${LAYER_ROOT}/`) || file.startsWith(`${CONTROL_ROOT}/`);

/** Named storage imports in the two scoped trees. */
const storageImports = (sources: Map<string, string>): StorageImport[] => {
  const out: StorageImport[] = [];
  for (const [file, src] of sources) {
    if (!inStorageScope(file)) continue;
    const re = /import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+"#platform\/storage\.js"/g;
    for (const match of codeOnly(src).matchAll(re)) {
      const named = (match[1] ?? "")
        .split(",")
        .map(part => part.trim().replace(/^type\s+/, ""))
        .filter(Boolean)
        .sort();
      out.push({ file, named });
    }
  }
  return out.sort((a, b) => a.file.localeCompare(b.file));
};

/** The one file that may touch storage, and the one symbol it may take. */
const STORAGE_ALLOWLIST: readonly StorageImport[] = [
  { file: LAYER_DOC_RECORD, named: ["scopedStorageKey"] },
];

/** Storage specifiers not preceded by a named specifier list: a side-effect or
 *  default import would escape the named-import scan above. */
const unreadableStorageImports = (sources: Map<string, string>): string[] => {
  const out: string[] = [];
  for (const [file, src] of sources) {
    if (!inStorageScope(file)) continue;
    const code = codeOnly(src);
    const sites = [...code.matchAll(/"#platform\/storage\.js"/g)].length;
    const named = [
      ...code.matchAll(
        /import\s+(?:type\s+)?\{[^}]*\}\s+from\s+"#platform\/storage\.js"/g,
      ),
    ].length;
    if (sites > named) {
      out.push(
        `${file}: ${sites - named} storage import(s) with no named specifier list`,
      );
    }
  }
  return out;
};

/** Files in the two scoped trees touching the browser storage global in code. */
const localStorageSites = (sources: Map<string, string>): string[] =>
  [...sources]
    .filter(([file]) => inStorageScope(file))
    .filter(([, src]) => /\blocalStorage\b/.test(codeOnly(src)))
    .map(([file]) => file);

describe("LayerDoc stays one record", () => {
  const sources = productionSources();

  it("scans the real production tree, not an empty walk", () => {
    expect(sources.size).toBeGreaterThan(300);
    expect(sources.has(LAYER_DOC_INDEX)).toBe(true);
    expect(sources.has(LAYER_DOC_RECORD)).toBe(true);
  });

  it("declares the layer_doc suffix exactly once, in record.ts", () => {
    const declarations = suffixDeclarations(sources).filter(d => d.suffix === SUFFIX);
    expect(declarations).toEqual([{ file: LAYER_DOC_RECORD, suffix: SUFFIX }]);
  });

  it("spells the layer_doc literal only at the allowlisted owner", () => {
    const sites = suffixLiteralSites(sources);
    expect([...sites.keys()].sort()).toEqual(Object.keys(SUFFIX_ALLOWLIST).sort());
    for (const file of Object.keys(SUFFIX_ALLOWLIST)) {
      expect(sites.has(file), `stale allowlist entry: ${file}`).toBe(true);
    }
  });

  it("turns RED on a second layer_doc spelling in any shape", () => {
    const injected = new Map(sources);
    injected.set("core/layer/model/fake.ts", 'const KEY = "layer_doc";');
    expect([...suffixLiteralSites(injected).keys()]).toContain(
      "core/layer/model/fake.ts",
    );
  });

  it("declares the debounce value once and leaves the one timer to the kernel", () => {
    // The LayerDoc registry owns the value, the generic kernel owns the timer.
    expect(timerSites(readJs(LAYER_DOC_RECORD))).toEqual({
      debounce: 0,
      setTimeout: 0,
    });
    expect(debounceValueDeclarations(sources)).toEqual([
      { file: LAYER_DOC_RECORD, value: "100" },
    ]);
    expect(
      readJs(KERNEL_QUEUE).match(/timers\.timeout\(\s*FLUSH_TIMER/g)?.length ?? 0,
    ).toBe(1);
  });

  it("turns RED on a second layer_doc suffix", () => {
    const injected = new Map(sources);
    injected.set(
      "core/layer/model/fake.ts",
      'const STORAGE_SUFFIX = "layer_doc" as const;',
    );
    expect(suffixDeclarations(injected).filter(d => d.suffix === SUFFIX)).toHaveLength(
      2,
    );
  });

  it("turns RED on an injected timer or a second debounce value", () => {
    expect(
      timerSites(`${readJs(LAYER_DOC_RECORD)}\nconst t = debounce(fn, 1);`).debounce,
    ).toBe(1);
    expect(
      timerSites(
        `${readJs(LAYER_DOC_RECORD)}\nimport { debounce as later } from "#platform/debounce.js";\nlater(fn, 1);`,
      ).debounce,
    ).toBe(1);
    expect(
      timerSites(`${readJs(LAYER_DOC_RECORD)}\nwindow.setTimeout(fn, 1);`).setTimeout,
    ).toBe(1);
    const injected = new Map(sources);
    injected.set("control/LayerControl/fake.ts", "const SAVE_DEBOUNCE_MS = 50;");
    expect(debounceValueDeclarations(injected)).toHaveLength(2);
    expect(
      `${readJs(KERNEL_QUEUE)}\nstate.timers.timeout(FLUSH_TIMER, () => {}, 1);`.match(
        /timers\.timeout\(\s*FLUSH_TIMER/g,
      )?.length,
    ).toBe(2);
  });
});

describe("LayerDoc layout and ownership", () => {
  const sources = productionSources();

  it("keeps the core/layer root to the reviewed file set and no *Doc.ts", () => {
    const allowed = ROOT_ALLOWLIST.map(entry => entry.file).sort();
    expect(rootFiles(sources)).toEqual(allowed);
    for (const entry of ROOT_ALLOWLIST) {
      expect(
        sources.has(`${LAYER_ROOT}/${entry.file}`),
        `stale root allowlist entry: ${entry.file}`,
      ).toBe(true);
      expect(entry.reason.length, entry.file).toBeGreaterThan(20);
    }
    expect(rootDocFiles(sources)).toEqual([]);
  });

  it("turns RED on a new root module or a root *Doc.ts", () => {
    const injected = new Map(sources);
    injected.set("core/layer/extra.ts", "export const x = 1;");
    expect(rootFiles(injected)).not.toEqual(
      ROOT_ALLOWLIST.map(entry => entry.file).sort(),
    );
    injected.set("core/layer/fakeDoc.ts", "export const y = 1;");
    expect(rootDocFiles(injected)).toEqual(["fakeDoc.ts"]);
  });

  it("imports the LayerDoc registry only from inside its cluster", () => {
    expect(recordImporters(sources)).toEqual(RECORD_IMPORTERS);
    // Non-empty on purpose: an emptied cluster would make the rule vacuous.
    expect(RECORD_IMPORTERS.length).toBeGreaterThan(0);
  });

  it("turns RED on an outside importer of the registry", () => {
    const injected = new Map(sources);
    injected.set(
      "core/layer/runtime/fake.ts",
      'import { layerDocDomainOf } from "../model/layerDoc/record.js";',
    );
    expect(recordImporters(injected)).toContain("core/layer/runtime/fake.ts");
    // The alias spelling resolves to the same module and is caught too. The
    // specifier is assembled at runtime so this test's own source never reads
    // as a deep import to the import-boundary guard.
    const recordAlias = ["#core", "layer", "model", "layerDoc", "record.js"].join("/");
    const aliased = new Map(sources);
    aliased.set(
      "control/LayerControl/fake.ts",
      `import { layerDocDomainOf } from "${recordAlias}";`,
    );
    expect(recordImporters(aliased)).toContain("control/LayerControl/fake.ts");
  });

  it("registers each domain once with one codec, ui included", () => {
    const registrations = domainRegistrations(sources);
    expect(registrations).toEqual(DOMAIN_REGISTRATIONS);
    expect(domainProblems(registrations)).toEqual([]);
    expect(unreadableDomainCalls(sources)).toEqual([]);
  });

  it("turns RED on a second codec for a domain, a reused codec or a new domain", () => {
    const secondCodec = new Map(sources);
    secondCodec.set(
      "core/layer/model/fake.ts",
      'layerDocDomainOf(map, "order", OTHER_CODEC);',
    );
    expect(domainProblems(domainRegistrations(secondCodec))).toContain(
      'domain "order" is registered with several codecs: ORDER_CODEC, OTHER_CODEC',
    );

    const reusedCodec = new Map(sources);
    reusedCodec.set(
      "core/layer/model/fake.ts",
      'layerDocDomainOf(map, "hint", ORDER_CODEC);',
    );
    expect(domainProblems(domainRegistrations(reusedCodec))).toContain(
      "codec ORDER_CODEC is registered under several domains: hint, order",
    );
    expect(domainRegistrations(reusedCodec)).not.toEqual(DOMAIN_REGISTRATIONS);

    const dynamic = new Map(sources);
    dynamic.set("core/layer/model/fake.ts", "layerDocDomainOf(map, name, codec);");
    expect(unreadableDomainCalls(dynamic)).toEqual([
      "core/layer/model/fake.ts: 1 layerDocDomainOf call(s) with no literal domain/codec",
    ]);
  });

  it("declares only the core-owned domains in the door table", () => {
    expect(
      domainTableEntries(readJs(LAYER_DOC_INDEX), layerDocDomainNames(sources)),
    ).toEqual(DOMAIN_TABLE);
  });

  it("turns RED on a ui row in the core domain table", () => {
    const withUi =
      'const LAYER_DOC_DOMAINS = {\n  ui: domainKit("ui", UI_CODEC, uiDomainOf),\n} as const;';
    expect(domainTableEntries(withUi)).toEqual([
      { key: "ui", name: "ui", codec: "UI_CODEC", of: "uiDomainOf" },
    ]);
    expect(domainTableEntries(withUi)).not.toEqual(DOMAIN_TABLE);
    // The table-member spelling resolves through the owner table...
    const withMember =
      "const LAYER_DOC_DOMAINS = {\n  ui: domainKit(LAYER_DOC_DOMAIN.UI, UI_CODEC, uiDomainOf),\n} as const;";
    expect(domainTableEntries(withMember, new Map([["UI", "ui"]]))).toEqual([
      { key: "ui", name: "ui", codec: "UI_CODEC", of: "uiDomainOf" },
    ]);
    // ...and an undeclared member stays unreadable instead of silently green.
    expect(domainTableEntries(withMember)).toEqual([]);
  });

  it("reaches storage only through the registry", () => {
    expect(storageImports(sources)).toEqual(STORAGE_ALLOWLIST);
    expect(unreadableStorageImports(sources)).toEqual([]);
    expect(localStorageSites(sources)).toEqual([]);
  });

  it("turns RED on a storage import, a MapLike from storage or a localStorage read", () => {
    const injected = new Map(sources);
    injected.set(
      "control/LayerControl/persistence/index.ts",
      'import { loadRecord } from "#platform/storage.js";',
    );
    expect(storageImports(injected)).toContainEqual({
      file: "control/LayerControl/persistence/index.ts",
      named: ["loadRecord"],
    });

    const mapLike = new Map(sources);
    mapLike.set(
      "core/layer/model/layerDoc/order.ts",
      'import type { MapLike } from "#platform/storage.js";',
    );
    expect(storageImports(mapLike)).toContainEqual({
      file: "core/layer/model/layerDoc/order.ts",
      named: ["MapLike"],
    });

    const sideEffect = new Map(sources);
    sideEffect.set(
      "core/layer/model/layerDoc/intent.ts",
      'import "#platform/storage.js";',
    );
    expect(unreadableStorageImports(sideEffect)).toEqual([
      "core/layer/model/layerDoc/intent.ts: 1 storage import(s) with no named specifier list",
    ]);

    const local = new Map(sources);
    local.set(
      "core/layer/runtime/filterPersistence.ts",
      'const raw = window.localStorage.getItem("k");',
    );
    expect(localStorageSites(local)).toEqual([
      "core/layer/runtime/filterPersistence.ts",
    ]);
  });
});
