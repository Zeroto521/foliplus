// test/js/guard/filter-doc-boundary — filter intents have one document shape and no second writer.
import { stripComments, walkFiles } from "./shared/source-scan.js";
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

const q = String.fromCharCode(96);
const strip = (src: string): string =>
  stripComments(src).replace(
    new RegExp(
      `"(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|${q}(?:\\\\.|[^${q}\\\\])*${q}`,
      "g",
    ),
    "",
  );

const MODEL = "core/layer/model/filterIntent.ts";
const FILTER_STORE = "core/layer/runtime/filterStore.ts";
/** The one module allowed to call the whole-layer reset (no source argument):
 *  Heatmap's reset-scope owner, where the call is gated to a layer delete. A
 *  panel Clear must name its source. */
const WHOLE_LAYER_RESET_OWNER = "control/HeatmapControl/manager/state.ts";

/** The one production line allowed to name the retired filter_store key: the
 *  delete-only legacy cleanup in the layer record. The allowance is exact (one
 *  occurrence in that file, any quote form): any other file, or a second, is
 *  still RED. */
const LEGACY_KEY_OWNER = "core/layer/model/layerDoc.ts";
const RETIRED_KEY = /filter_store/g;

const violations = (files: Record<string, string>): string[] => {
  const found: string[] = [];
  for (const [file, raw] of Object.entries(files)) {
    const src = stripComments(raw);
    const code = strip(raw);
    if (/\blayerFilters\b/.test(code)) found.push(`${file}: layerFilters`);
    if (/\bfiltersTouched\s*[:=]/.test(code)) {
      found.push(`${file}: filtersTouched field`);
    }
    const retiredKeyHits = src.match(RETIRED_KEY)?.length ?? 0;
    if (retiredKeyHits > (file === LEGACY_KEY_OWNER ? 1 : 0)) {
      found.push(`${file}: retired filter_store key in production`);
    }
    if (file === FILTER_STORE && /#platform\/storage/.test(src)) {
      found.push(`${file}: filter store must not touch storage`);
    }
    if (file === FILTER_STORE && !/filterNamespaceOf\(/.test(code)) {
      found.push(`${file}: namespace must come from filterNamespaceOf`);
    }
    if (
      (file === "control/LayerControl/controller.ts" ||
        file === "control/LayerControl/domain/filterHost.ts" ||
        file === "control/MeasureControl/manager/filter.ts" ||
        file === "control/HeatmapControl/scan/filter.ts") &&
      /filter\s*===\s*undefined/.test(code) &&
      !/filterStore\.reset\(/.test(code)
    ) {
      found.push(`${file}: clear must delete the intent via reset`);
    }
    if (
      file.startsWith("control/") &&
      /filterStore\.(?:getFilter|setFilter|drop|reset)\([^,]+,\s*["']/.test(src)
    ) {
      found.push(`${file}: literal filter namespace at a call site`);
    }
    if (
      file !== WHOLE_LAYER_RESET_OWNER &&
      /filterStore\.reset\(\s*[^,()]+\)/.test(code)
    ) {
      found.push(
        `${file}: whole-layer filter reset outside ${WHOLE_LAYER_RESET_OWNER}`,
      );
    }
  }
  const model = strip(files[MODEL] ?? "");
  for (const banned of [
    "revisionStore",
    "hiddenFilterSets",
    "asSets",
    "#platform/storage",
    "document.body",
    "L.",
  ]) {
    if (model.includes(banned)) found.push(`${MODEL}: ${banned}`);
  }
  if (
    !/FILTER_SOURCE\.GENERIC/.test(model) ||
    !/HEATMAP_NAMESPACE_PREFIX/.test(model)
  ) {
    found.push(`${MODEL}: namespace is not derived from FILTER_SOURCE`);
  }
  const command = strip(files["core/layer/command/filter.ts"] ?? "");
  if (!/value\s*\?\?\s*null/.test(command)) {
    found.push("core/layer/command/filter.ts: tombstone write is missing");
  }
  if (!/delete byNamespace\[namespace\]/.test(model)) {
    found.push(`${MODEL}: reset must delete the intent, not write a tombstone`);
  }
  return found;
};

describe("filter document boundary (T4)", () => {
  it("accepts the current production tree", () => {
    expect(violations(sources())).toEqual([]);
  });

  it("keeps file pins live (stale path is RED)", () => {
    const files = sources();
    expect(files[MODEL], MODEL).toBeTruthy();
    expect(files[FILTER_STORE], FILTER_STORE).toBeTruthy();
    expect(
      files["core/layer/resolve/filterFeature.ts"],
      "core/layer/resolve/filterFeature.ts",
    ).toBeTruthy();
  });

  it("rejects a second filter mirror (death control)", () => {
    const src = sources();
    src["control/LayerControl/probe.ts"] = "const layerFilters = new Map();";
    expect(violations(src)).toContain("control/LayerControl/probe.ts: layerFilters");
  });

  it("rejects a literal namespace at a call site (death control)", () => {
    const src = sources();
    src["control/LayerControl/probe.ts"] = 'filterStore.getFilter(id, "generic");';
    expect(violations(src)).toContain(
      "control/LayerControl/probe.ts: literal filter namespace at a call site",
    );
  });

  it("rejects a revision-store write in the pure model (death control)", () => {
    const src = sources();
    src[MODEL] = `${src[MODEL] ?? ""}\nrevisionStore.bump(`;
    expect(violations(src)).toContain(`${MODEL}: revisionStore`);
  });

  it("rejects a retired filter_store key (death control)", () => {
    const src = sources();
    src["control/LayerControl/probe.ts"] = 'const key = "filter_store";';
    expect(violations(src)).toContain(
      "control/LayerControl/probe.ts: retired filter_store key in production",
    );
  });

  it("rejects a single-quoted or template filter_store key (death control)", () => {
    const src = sources();
    src["control/LayerControl/probe-single.ts"] = "const key = 'filter_store';";
    src["control/LayerControl/probe-template.ts"] = "const key = `filter_store`;";
    expect(violations(src)).toEqual(
      expect.arrayContaining([
        "control/LayerControl/probe-single.ts: retired filter_store key in production",
        "control/LayerControl/probe-template.ts: retired filter_store key in production",
      ]),
    );
  });

  it("rejects a second filter_store name even at the owner (death control)", () => {
    const src = sources();
    src[LEGACY_KEY_OWNER] = `${src[LEGACY_KEY_OWNER]}\nconst again = "filter_store";`;
    expect(violations(src)).toContain(
      `${LEGACY_KEY_OWNER}: retired filter_store key in production`,
    );
  });

  it("the filter_store cleanup still names its key (stale pin is RED)", () => {
    // The owner allowance above is not a file exemption: if the cleanup stops
    // naming the key, the allowance is stale and this fails.
    expect(
      stripComments(sources()[LEGACY_KEY_OWNER] ?? "").match(/filter_store/g) ?? [],
    ).toHaveLength(1);
  });

  it("rejects storage access inside the filter store (death control)", () => {
    const src = sources();
    src[FILTER_STORE] += '\nimport { saveRecord } from "#platform/storage.js";';
    expect(violations(src)).toContain(
      `${FILTER_STORE}: filter store must not touch storage`,
    );
  });

  it("the whole-layer reset owner still owns one (stale pin is RED)", () => {
    const files = sources();
    expect(files[WHOLE_LAYER_RESET_OWNER], WHOLE_LAYER_RESET_OWNER).toMatch(
      /filterStore\.reset\(\s*[^,()]+\)/,
    );
  });

  it("rejects a whole-layer reset outside the Heatmap reset-scope owner (death control)", () => {
    const src = sources();
    src["control/LayerControl/probe.ts"] = "this.filterStore.reset(id);";
    expect(violations(src)).toContain(
      `control/LayerControl/probe.ts: whole-layer filter reset outside ${WHOLE_LAYER_RESET_OWNER}`,
    );
  });

  it("rejects a clear path that writes a tombstone instead of resetting (death control)", () => {
    const src = sources();
    const hostFile = "control/LayerControl/domain/filterHost.ts";
    const host = (src[hostFile] ?? "").replace(
      /filterStore\.reset\(/g,
      "filterStore.__probeReset(",
    );
    expect(host).not.toBe(src[hostFile]); // the injection actually changed the source
    src[hostFile] = `${host}
const probe = (filter: LayerFilter | undefined) => { if (filter === undefined) this.filterStore.setFilter(id, FILTER_SOURCE.GENERIC, filter); };`;
    expect(violations(src)).toContain(
      `${hostFile}: clear must delete the intent via reset`,
    );
  });
});

describe("one value predicate for the probe and the full builder", () => {
  const HOST_FILE = "control/LayerControl/domain/filterHost.ts";
  const BUILDER_FILE = "core/layer/resolve/filterFeature.ts";

  it("both production call sites use the core predicate", () => {
    const files = sources();
    expect(files[HOST_FILE], HOST_FILE).toContain("isFilterableValue(");
    expect(files[BUILDER_FILE], BUILDER_FILE).toContain("isFilterableValue(");
  });

  it("RED: an inline probe predicate no longer matches the one-source pin", () => {
    const files = sources();
    const original = files[HOST_FILE];
    const injected = original.replace(
      "if (isFilterableValue(raw)) {",
      "if ((typeof raw === 'number' && Number.isFinite(raw)) || (typeof raw === 'string' && raw.length > 0) || typeof raw === 'boolean') {",
    );
    expect(injected).not.toBe(original); // injection actually landed
    expect(injected).not.toContain("if (isFilterableValue(raw)) {");
    expect(original).toContain("if (isFilterableValue(raw)) {"); // source is green
  });
});

describe("the mounted filter store face is the read-only reader", () => {
  const GLOBAL_DTS = "type/global.d.ts";
  const FILTER_SOURCE = "core/layer/model/filterSource.ts";
  const WRITE_MEMBERS = [
    "setAdapter",
    "releaseAdapter",
    "setFilter",
    "restore",
    "setDeclaration",
    "reset",
    "drop",
    "revalidate",
    "registerHost",
    "unregisterHost",
  ];
  const readerProblems = (face: string): string[] => {
    const body = face.match(/interface FilterStoreReader \{([\s\S]*?)\n\}/)?.[1];
    if (body === undefined) return ["FilterStoreReader not found"];
    return WRITE_MEMBERS.filter(name => new RegExp(`\\b${name}\\(`).test(body)).map(
      name => `FilterStoreReader must not declare ${name}`,
    );
  };

  it("mounts only the reader and keeps every write member off it", () => {
    const files = sources();
    expect(files[GLOBAL_DTS], GLOBAL_DTS).toContain("filterStore: FilterStoreReader;");
    expect(readerProblems(files[FILTER_SOURCE] ?? "")).toEqual([]);
  });

  it("RED: a write member on the reader face is reported", () => {
    const face =
      "interface FilterStoreReader {\n  sources(layerId: string): readonly string[];\n  registerHost(layerId: string, name: string, host: unknown): void;\n}";
    expect(readerProblems(face)).toEqual([
      "FilterStoreReader must not declare registerHost",
    ]);
  });
});
