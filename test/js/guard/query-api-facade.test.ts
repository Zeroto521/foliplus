// test/js/guard/query-api-facade — the read facade stays read-only and the write funnel stays single.
import { stripComments, walkProductionTs } from "./shared/source-scan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(".");
const API = "foliplus/js/core/layer/query/api.ts";
const CONTROLLER = "foliplus/js/control/LayerControl/controller.ts";
const CONTROL_DIR = resolve(ROOT, "foliplus/js/control");
const LAYER_CONTROL_PREFIX = "foliplus/js/control/LayerControl/";
const MEASURE_MANAGER = "foliplus/js/control/MeasureControl/manager/index.ts";
const read = (rel: string): string => readFileSync(resolve(ROOT, rel), "utf8");
const BANNED = [
  { label: "order doc write", re: /\b(?:orderDoc|orderDocValue)\s*=/ },
  { label: "filter write", re: /filterStore\.(setFilter|reset)\s*\(/ },
  { label: "command dispatch", re: /dispatchCommand\s*\(/ },
  {
    label: "registry mutation",
    re: /layerRegistry\.(insertAt|prepend|moveToFront|upsert)\s*\(/,
  },
  { label: "DOM access", re: /\bdocument\.|\bdocument<body>/ },
  { label: "bare filter literal", re: /["'](?:filter|hiddenFilterSets)["']/ },
];

const violations = (apiSrc: string, ctrlSrc: string): string[] => {
  const api = stripComments(apiSrc);
  const out: string[] = [];
  for (const { label, re } of BANNED) {
    if (re.test(api)) out.push(`${API}: ${label}`);
  }
  const ctrl = stripComments(ctrlSrc);
  const applies = [...ctrl.matchAll(/^\s*(?:private\s+)?applyCommand\s*\(/gm)].length;
  if (applies !== 1) out.push(`${CONTROLLER}: applyCommand count ${applies}`);
  if (/dispatchCommand\s*\([^)]*\)\s*[;{]/.test(api)) {
    out.push(`${API}: dispatchCommand in facade`);
  }
  return out;
};

const current = () => ({ api: read(API), ctrl: read(CONTROLLER) });

/** Every control except the LayerControl owner: it is the sole writer of the
 *  order document and is covered by its own apply-funnel guards. */
const firstPartySources = (): Map<string, string> =>
  new Map(
    walkProductionTs(CONTROL_DIR)
      .map(file => [relative(ROOT, file).replace(/\\/g, "/"), file] as const)
      .filter(([rel]) => !rel.startsWith(LAYER_CONTROL_PREFIX))
      .map(([rel, file]) => [rel, readFileSync(file, "utf8")]),
  );

const FIRST_PARTY_BANNED = [
  { label: "loadOrderDoc call", re: /\bloadOrderDoc\s*\(/ },
  { label: "saveOrderDoc call", re: /\bsaveOrderDoc\s*\(/ },
  { label: "applyOrder call", re: /\bapplyOrder\s*\(/ },
  { label: "dispatchCommand call", re: /\bdispatchCommand\s*\(/ },
];

const firstPartyViolations = (sources: Map<string, string>): string[] => {
  const out: string[] = [];
  for (const [rel, src] of sources) {
    const code = stripComments(src);
    for (const { label, re } of FIRST_PARTY_BANNED) {
      if (re.test(code)) out.push(`${rel}: ${label}`);
    }
  }
  return out;
};

describe("query read facade boundary", () => {
  it("keeps the real tree free of bypasses", () => {
    const files = current();
    expect(violations(files.api, files.ctrl)).toEqual([]);
  });

  it("goes RED on an order doc write in the facade", () => {
    const files = current();
    files.api += "\nconst bypass = () => { this.orderDocValue = next; };\n";
    expect(violations(files.api, files.ctrl)).toContain(`${API}: order doc write`);
  });

  it("goes RED on a duplicate apply funnel", () => {
    const files = current();
    files.ctrl += "\nprivate applyCommand(cmd: Command): void {}\n";
    expect(violations(files.api, files.ctrl)).toContain(
      `${CONTROLLER}: applyCommand count 2`,
    );
  });
});

const FILTER_STORE = "foliplus/js/core/layer/runtime/filterStore.ts";

/** The store may only reach the order document through its injected adapter:
 *  a direct OrderDoc import or an `orderDoc` reference would be a second doc
 *  channel beside read/write. */
const filterStoreViolations = (src: string): string[] => {
  const code = stripComments(src);
  const out: string[] = [];
  if (/\bOrderDoc\b/.test(code)) out.push(`${FILTER_STORE}: OrderDoc reference`);
  if (/\borderDoc\b/.test(code)) out.push(`${FILTER_STORE}: orderDoc reference`);
  return out;
};

describe("filterStore adapter boundary", () => {
  it("reaches the order document only through the injected adapter", () => {
    expect(filterStoreViolations(read(FILTER_STORE))).toEqual([]);
  });

  it("goes RED on a direct order-doc reach", () => {
    const src = `${read(FILTER_STORE)}
import type { OrderDoc } from "../model/orderDoc.js";
const probe: OrderDoc = orderDoc;
`;
    expect(filterStoreViolations(src)).toEqual([
      `${FILTER_STORE}: OrderDoc reference`,
      `${FILTER_STORE}: orderDoc reference`,
    ]);
  });
});

describe("first-party control write boundary", () => {
  it("scans non-LayerControl controls without a direct order write", () => {
    const sources = firstPartySources();
    expect(sources.size).toBeGreaterThan(0);
    expect(sources.has(MEASURE_MANAGER)).toBe(true);
    expect(sources.has(CONTROLLER)).toBe(false);
    expect(firstPartyViolations(sources)).toEqual([]);
  });

  it("goes RED on every first-party order-write channel", () => {
    for (const [call, label] of [
      ["loadOrderDoc(map)", "loadOrderDoc call"],
      ["saveOrderDoc(map, doc)", "saveOrderDoc call"],
      ["applyOrder(doc, {})", "applyOrder call"],
      ["dispatchCommand(cmd, ports)", "dispatchCommand call"],
    ] as const) {
      const sources = firstPartySources();
      sources.set(
        MEASURE_MANAGER,
        `${sources.get(MEASURE_MANAGER)}\nconst bypass = () => ${call};\n`,
      );
      expect(firstPartyViolations(sources)).toContain(`${MEASURE_MANAGER}: ${label}`);
    }
  });
});
