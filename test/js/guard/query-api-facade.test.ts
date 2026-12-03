// test/js/guard/query-api-facade — the read facade stays read-only and the write funnel stays single.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(".");
const API = "foliplus/js/core/layer/query/api.ts";
const CONTROLLER = "foliplus/js/control/LayerControl/controller.ts";
const read = (rel: string): string => readFileSync(resolve(ROOT, rel), "utf8");
const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\r\n]*/g, "");

const BANNED = [
  { label: "order doc write", re: /\borderDoc\s*=/ },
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

describe("query read facade boundary", () => {
  it("keeps the real tree free of bypasses", () => {
    const files = current();
    expect(violations(files.api, files.ctrl)).toEqual([]);
  });

  it("goes RED on an order doc write in the facade", () => {
    const files = current();
    files.api += "\nconst bypass = () => { this.orderDoc = next; };\n";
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
