// test/js/guard/persistence-kernel-ownership -- the generic persistence kernel
// owns mechanism only, and every durable record has exactly one owner module.
//
// R7 of the persistence design: the kernel source carries zero control/layer
// vocabulary and imports nothing from a domain tier; each record key is
// registered from its owning component module, never from the kernel and never
// from another component. The ownership matrix and the independence scan are
// the structural form of that rule, and both have an injected-RED counterexample
// so a renamed file cannot make them silently vacuous.
import { walkProductionTs } from "./shared/source-scan.js";
import { codeOnly } from "./shared/vocabulary-scan.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const JS_ROOT = resolve("foliplus/js");
const KERNEL = "core/persistence";

/** Every production module, keyed by its foliplus/js-relative path. */
const productionSources = (): Map<string, string> => {
  const out = new Map<string, string>();
  for (const file of walkProductionTs(JS_ROOT)) {
    const rel = file
      .slice(JS_ROOT.length)
      .replace(/^[\\/]/, "")
      .split(/[\\/]/)
      .join("/");
    out.set(rel, readFileSync(file, "utf8"));
  }
  return out;
};

/** The kernel's complete module set: five mechanism modules plus the barrel. */
const KERNEL_FILES = [
  "index.ts",
  "kernel.ts",
  "queue.ts",
  "record.ts",
  "storage.ts",
  "type.ts",
];

/** Component names the kernel must never know. */
const COMPONENT_WORDS =
  /\b(HeatmapControl|MeasureControl|SearchControl|ExportControl|LayerControl)\b/g;

/** Record keys the kernel must never spell: they belong to their owner. */
const RECORD_KEY_LITERAL = /["'`](heatmap|measure|search|export_rect|layer_doc)["'`]/g;

/** persistence-kernel modules whose thrown or reported errors must name a logger prefix. */
const ATTRIBUTED_ERROR_FILES = [
  "core/layer/model/layerDoc/record.ts",
  "core/persistence/kernel.ts",
  "core/persistence/record.ts",
];

/** Reviewed exceptions to the attribution rule. Empty: no persistence-kernel error
 *  message may be unattributed, and adding one here requires a reason. */
const ERROR_ALLOWED: readonly { file: string; snippet: string; reason: string }[] = [];

/** Import specifiers in one source's code (comments already stripped). */
const importSpecifiers = (code: string): string[] =>
  [...code.matchAll(/(?:import|export)\s[^;]*?from\s+["']([^"']+)["']/g)].map(
    match => match[1],
  );

/**
 * Kernel violations: domain vocabulary, a record key literal, or an import
 * outside the generic platform tier. Relative imports stay inside the kernel.
 */
const kernelViolations = (sources: Map<string, string>): string[] => {
  const out: string[] = [];
  for (const [file, src] of sources) {
    if (!file.startsWith(`${KERNEL}/`)) continue;
    const code = codeOnly(src);
    for (const match of code.matchAll(COMPONENT_WORDS)) {
      out.push(`${file}: component vocabulary "${match[1]}"`);
    }
    for (const match of code.matchAll(RECORD_KEY_LITERAL)) {
      out.push(`${file}: record key literal "${match[1]}"`);
    }
    for (const specifier of importSpecifiers(code)) {
      if (specifier.startsWith(".") || specifier.startsWith("#platform/")) continue;
      out.push(`${file}: import ${specifier}`);
    }
  }
  return out;
};

/** One `registerRecord` call site per owner module; the kernel's own method
 *  definition is not a call. */
const registrationSites = (sources: Map<string, string>): string[] => {
  const out: string[] = [];
  for (const [file, src] of sources) {
    const calls =
      codeOnly(src).match(/\.registerRecord(?:<[^>]*>)?\s*\(/g)?.length ?? 0;
    for (let i = 0; i < calls; i += 1) out.push(file);
  }
  return out.sort();
};

/** The reviewed ownership matrix: each durable record is registered by exactly
 *  one component/core module. */
const OWNERS = [
  "control/ExportControl/persistence.ts",
  "control/HeatmapControl/manager/persistence.ts",
  "control/MeasureControl/record.ts",
  "control/SearchControl/record.ts",
  "core/layer/model/layerDoc/record.ts",
].sort();

/** The one component a foliplus/js-relative production path belongs to, or
 *  null outside control/. */
const componentOf = (rel: string): string | null => {
  const parts = rel.split("/");
  return parts[0] === "control" && parts.length > 1 ? parts[1] : null;
};

/** The control component an import specifier reaches from `file`, or null. */
const importedComponentOf = (file: string, specifier: string): string | null => {
  if (specifier.startsWith("#control/")) {
    return specifier.slice("#control/".length).split("/")[0];
  }
  if (!specifier.startsWith(".")) return null;
  const resolved: string[] = file.split("/").slice(0, -1);
  for (const segment of specifier.split("/")) {
    if (segment === "..") resolved.pop();
    else if (segment !== ".") resolved.push(segment);
  }
  return componentOf(resolved.join("/"));
};

/**
 * Component independence: no control module imports another control's code, so
 * loading one component can never register another component's record/codec.
 */
const crossComponentImports = (sources: Map<string, string>): string[] => {
  const out: string[] = [];
  for (const [file, src] of sources) {
    const own = componentOf(file);
    if (own === null) continue;
    for (const specifier of importSpecifiers(codeOnly(src))) {
      const imported = importedComponentOf(file, specifier);
      if (imported !== null && imported !== own) {
        out.push(`${file}: imports ${specifier}`);
      }
    }
  }
  return out;
};

/** `new Error(...)` sites whose argument is not a `log.msg(...)` attribution,
 *  plus any direct console write in the persistence-kernel modules. */
const unattributedErrors = (sources: Map<string, string>): string[] =>
  ATTRIBUTED_ERROR_FILES.flatMap(file => {
    const code = codeOnly(sources.get(file) ?? "");
    const out: string[] = [];
    for (const match of code.matchAll(/new Error\(/g)) {
      const after = code.slice(match.index + match[0].length).trimStart();
      if (!after.startsWith("log.msg(")) {
        out.push(`${file}: unattributed error at offset ${match.index}`);
      }
    }
    for (const match of code.matchAll(/console\.(?:log|warn|error|debug)\s*\(/g)) {
      out.push(`${file}: direct console write at offset ${match.index}`);
    }
    return out;
  });

/** Allowlist entries that no longer match a violation (a silent exemption). */
const staleErrorAllows = (
  sources: Map<string, string>,
  allowed: readonly { file: string; snippet: string }[],
): string[] =>
  allowed
    .filter(entry => !(sources.get(entry.file) ?? "").includes(entry.snippet))
    .map(entry => `${entry.file}: stale error allowlist entry ${entry.snippet}`);

/** The LayerControl intent adapter is a projection over the kernel: it reads a
 *  stored slice into panel shape and merges a live panel change back into it.
 *  Storage, timers and flush/teardown entry points belong to core/persistence. */
const INTENT_ADAPTER = "control/LayerControl/persistence/index.ts";

/** Forbidden in the adapter, as [label, pattern] pairs. */
const ADAPTER_FORBIDDEN: ReadonlyArray<readonly [string, RegExp]> = [
  ["localStorage", /\blocalStorage\b/],
  ["timer", /\bsetTimeout\b/],
  ["storage helper", /\bStorage\./],
  ["flush entry", /\bflushAll\b/],
  ["destroy entry", /\bdestroy\s*\(/],
];

/** Adapter-role violations, judged on code with comments stripped (the class
 *  doc is allowed to name what the kernel owns). */
const adapterViolations = (sources: Map<string, string>): string[] => {
  const code = codeOnly(sources.get(INTENT_ADAPTER) ?? "");
  return ADAPTER_FORBIDDEN.flatMap(([label, pattern]) =>
    pattern.test(code) ? [`${INTENT_ADAPTER}: ${label}`] : [],
  );
};

describe("persistence kernel ownership", () => {
  const sources = productionSources();

  it("scans the real production tree and the whole kernel", () => {
    expect(sources.size).toBeGreaterThan(300);
    for (const file of KERNEL_FILES) {
      expect(sources.has(`${KERNEL}/${file}`), file).toBe(true);
    }
  });

  it("keeps the kernel free of control/layer vocabulary, record keys and domain imports", () => {
    expect(kernelViolations(sources)).toEqual([]);
  });

  it("registers every record from exactly its owning module", () => {
    expect(registrationSites(sources)).toEqual(OWNERS);
  });

  it("keeps every control independent: no cross-component import", () => {
    expect(crossComponentImports(sources)).toEqual([]);
  });

  it("attributes every persistence-kernel error through the module logger", () => {
    expect(unattributedErrors(sources)).toEqual([]);
    expect(staleErrorAllows(sources, ERROR_ALLOWED)).toEqual([]);
  });

  it("turns RED on component vocabulary or a record key injected into the kernel", () => {
    const injected = new Map(sources);
    injected.set(
      `${KERNEL}/fake.ts`,
      'import { KEY } from "#control/HeatmapControl/const.js";\nconst RECORD = "heatmap";',
    );
    const violations = kernelViolations(injected);
    expect(violations).toContain(
      `${KERNEL}/fake.ts: component vocabulary "HeatmapControl"`,
    );
    expect(violations).toContain(`${KERNEL}/fake.ts: record key literal "heatmap"`);
    expect(violations).toContain(
      `${KERNEL}/fake.ts: import #control/HeatmapControl/const.js`,
    );
  });

  it("turns RED on a second registration site or a missing owner", () => {
    const injected = new Map(sources);
    injected.set(
      "control/MeasureControl/fake.ts",
      "persistenceKernelOf(map).registerRecord({ key: 'x', version: 1 });",
    );
    expect(registrationSites(injected)).not.toEqual(OWNERS);
    expect(registrationSites(injected)).toHaveLength(OWNERS.length + 1);

    const missing = new Map(sources);
    missing.delete("control/SearchControl/record.ts");
    expect(registrationSites(missing)).toHaveLength(OWNERS.length - 1);
  });

  it("turns RED on a cross-component import", () => {
    const injected = new Map(sources);
    injected.set(
      "control/HeatmapControl/fake.ts",
      'import { x } from "#control/MeasureControl/record.js";\nimport { y } from "../MeasureControl/record.js";',
    );
    expect(crossComponentImports(injected)).toEqual([
      "control/HeatmapControl/fake.ts: imports #control/MeasureControl/record.js",
      "control/HeatmapControl/fake.ts: imports ../MeasureControl/record.js",
    ]);
  });

  it("turns RED on a bare error or console write in the persistence modules", () => {
    const injected = new Map(sources);
    injected.set(
      "core/persistence/record.ts",
      `${sources.get("core/persistence/record.ts")}\nthrow new Error("bare");\nconsole.warn("bare");`,
    );
    const violations = unattributedErrors(injected);
    expect(violations.filter(v => v.includes("unattributed error"))).toHaveLength(1);
    expect(violations.filter(v => v.includes("direct console write"))).toHaveLength(1);
  });

  it("turns RED on a stale error allowlist entry", () => {
    const stale = [{ file: "core/persistence/kernel.ts", snippet: "not in source" }];
    expect(staleErrorAllows(sources, stale)).toEqual([
      "core/persistence/kernel.ts: stale error allowlist entry not in source",
    ]);
  });

  it("keeps the LayerControl intent adapter a projection, not a storage owner", () => {
    expect(sources.has(INTENT_ADAPTER), INTENT_ADAPTER).toBe(true);
    expect(adapterViolations(sources)).toEqual([]);
  });

  it("turns RED on storage, a timer or a flush entry point injected into the adapter", () => {
    const injected = new Map(sources);
    injected.set(
      INTENT_ADAPTER,
      `${sources.get(INTENT_ADAPTER)}
window.localStorage; setTimeout(() => {}, 0); Storage.loadRecord("k");
function flushAll() {}
function destroy() {}`,
    );
    expect(adapterViolations(injected)).toEqual([
      `${INTENT_ADAPTER}: localStorage`,
      `${INTENT_ADAPTER}: timer`,
      `${INTENT_ADAPTER}: storage helper`,
      `${INTENT_ADAPTER}: flush entry`,
      `${INTENT_ADAPTER}: destroy entry`,
    ]);
  });
});
