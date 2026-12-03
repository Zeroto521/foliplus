import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { stripComments } from "#script/check/source-scan.mjs";

const REPO_ROOT = process.cwd();
const JS_ROOT = resolve(REPO_ROOT, "foliplus", "js");
const PRIMITIVE = "foliplus/js/platform/dom.ts";
const DOM_EXEMPT = /\/\/\s*dom-exempt:\s*\S+/;
const BARE_WRITE =
  /\bdocument\.createElement(?:NS)?\s*\(|\.insertAdjacentHTML\s*\(|\b[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\.innerHTML\s*=/g;

/** Per-file budget. Each entry is a reviewed exemption cluster; reducing a
 *  site requires lowering or deleting its entry in the same PR. */
const ALLOWLIST: readonly { file: string; count: number; reason: string }[] = [
  {
    file: "foliplus/js/core/leaflet/markerIcon.ts",
    count: 5,
    reason: "Leaflet-authorized sprite probes and pixel-identical icon DOM",
  },
  {
    file: "foliplus/js/core/leaflet/glyphSource.ts",
    count: 1,
    reason: "hidden glyph availability probe, removed after read",
  },
  {
    file: "foliplus/js/ui/schemePicker.ts",
    count: 2,
    reason: "clear owned containers before dom.el rebuild",
  },
  {
    file: "foliplus/js/control/HeatmapControl/ui/panel.ts",
    count: 1,
    reason: "static translated panel template",
  },
  {
    file: "foliplus/js/control/HeatmapControl/ui/field.ts",
    count: 2,
    reason: "clear owned select before dom.el option rebuild",
  },
  {
    file: "foliplus/js/control/SearchControl/logic/panel.ts",
    count: 1,
    reason: "clear owned panel before dom.el result rebuild",
  },
  {
    file: "foliplus/js/control/SearchControl/index.ts",
    count: 2,
    reason: "static icon SVG literals, no assembled attributes",
  },
  {
    file: "foliplus/js/control/ExportControl/session.ts",
    count: 1,
    reason: "transient object-URL preview image",
  },
  {
    file: "foliplus/js/control/ExportControl/ui.ts",
    count: 2,
    reason: "clear owned toolbar before rebuild and on crop teardown",
  },
  {
    file: "foliplus/js/control/FullscreenControl/logic.ts",
    count: 1,
    reason: "static icon SVG literals",
  },
  {
    file: "foliplus/js/control/LayerControl/controller.ts",
    count: 1,
    reason: "teardown clears owned panel subtree",
  },
  {
    file: "foliplus/js/control/LayerControl/ui/focus/focusMarquee.ts",
    count: 1,
    reason: "SVG namespace path; dom.el cannot create namespaced nodes",
  },
  {
    file: "foliplus/js/control/LayerControl/ui/listPanel/list.ts",
    count: 3,
    reason: "owned clear plus module-owned static SVG literals",
  },
  {
    file: "foliplus/js/control/LayerControl/ui/listPanel/rowView.ts",
    count: 2,
    reason: "module-owned count and type SVG literals",
  },
  {
    file: "foliplus/js/control/LayerControl/ui/style/border.ts",
    count: 1,
    reason: "CSS color normalization probe",
  },
  {
    file: "foliplus/js/control/LayerControl/ui/style/fill.ts",
    count: 1,
    reason: "color input value-normalization probe",
  },
  {
    file: "foliplus/js/control/LayerControl/ui/style/icon.ts",
    count: 4,
    reason: "static glyph SVG and owned preview clears",
  },
];

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return full.endsWith(".ts") ? [full] : [];
  });
const relOf = (file: string) => relative(REPO_ROOT, file).split(sep).join("/");

const findWrites = (src: string): number[] => {
  const stripped = stripComments(src);
  return [...stripped.matchAll(BARE_WRITE)].map(m => {
    const before = stripped.slice(0, m.index);
    return before.split("\n").length - 1;
  });
};

const unexempted = (src: string): number[] => {
  const lines = src.split(/\r?\n/);
  return findWrites(src).filter(i => {
    const window = lines.slice(Math.max(0, i - 2), i);
    return !window.some(line => DOM_EXEMPT.test(line));
  });
};

const actualCounts = (): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const file of walk(JS_ROOT)) {
    const rel = relOf(file);
    if (rel === PRIMITIVE) continue;
    const n = findWrites(readFileSync(file, "utf8")).length;
    if (n) counts.set(rel, n);
  }
  return counts;
};

describe("bare DOM write budget", () => {
  const counts = actualCounts();
  const total = [...counts.values()].reduce((a, b) => a + b, 0);

  it("never grows beyond the reviewed budget", () => {
    expect(total).toBeLessThanOrEqual(31);
  });

  it("allowlist matches the real per-file counts and has no stale entries", () => {
    const expected = new Map(ALLOWLIST.map(e => [e.file, e.count]));
    expect([...counts.keys()].sort()).toEqual([...expected.keys()].sort());
    for (const [file, count] of counts) {
      expect(count, `${file} exceeded its reviewed budget`).toBeLessThanOrEqual(
        expected.get(file) ?? 0,
      );
      expect(expected.get(file), `${file} is stale`).toBeGreaterThan(0);
    }
  });

  it("every remaining bare write carries a dom-exempt reason", () => {
    const failures: string[] = [];
    for (const file of walk(JS_ROOT)) {
      const rel = relOf(file);
      if (rel === PRIMITIVE) continue;
      for (const line of unexempted(readFileSync(file, "utf8"))) {
        failures.push(`${rel}:${line + 1}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("an unexplained new bare write is RED (self-test)", () => {
    expect(unexempted('const el = document.createElement("div");')).toEqual([0]);
    expect(
      unexempted(
        '// dom-exempt: static SVG\nconst el = document.createElement("div");',
      ),
    ).toEqual([]);
  });
});
