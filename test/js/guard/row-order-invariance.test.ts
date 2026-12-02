// test/js/guard/row-order-invariance — hard invariant: per role the DOM row sequence
// equals the resolved View row sequence, item by item. The DOM is an id read face
// (data-layer-id / data-order-key / data-member-of), never a second order oracle.
// A sibling walk or a registry-neighbour snapshot can keep the happy path green
// while silently disagreeing with the View after a late registration; this guard
// pins both the source code and a live fixture to the one projection.
import { attachedPanel } from "../control/LayerControl/ui/fixture.js";
import { folderFixture } from "../control/LayerControl/ui/listPanel/drag.fixture.js";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ORDER_KIND } from "#core/layer/index.js";
import * as CONST from "#control/LayerControl/const.js";
import type { LayerUI } from "#control/LayerControl/ui/index.js";

const ROOT = process.cwd();
const PANEL_DIR = "foliplus/js/control/LayerControl/ui/listPanel";
const ROLES = ["overlay", "base"] as const;

// The only surviving sibling read is an idempotence short-circuit in
// syncRowOrder: the target sequence already came from the View, and the check
// merely avoids a redundant insertBefore (no ownership, no order inference).
// Every new sibling read must either be justified here or fail the guard.
const ALLOWED_SIBLING_READS: Record<string, string[]> = {
  "list.ts": ["previousElementSibling !== settled"],
};

const read = (rel: string): string => readFileSync(resolve(ROOT, rel), "utf8");

/** Comments and literals are ignored: the guard inspects executable code. */
const codeOnly = (src: string): string =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, (m: string) => " ".repeat(m.length))
    .replace(/\/\/[^\r\n]*/g, (m: string) => " ".repeat(m.length))
    .replace(/"(?:[^"\\]|\\.)*"/g, (m: string) => " ".repeat(m.length))
    .replace(/'(?:[^'\\]|\\.)*'/g, (m: string) => " ".repeat(m.length))
    .replace(/`(?:[^`\\]|\\.)*`/g, (m: string) => " ".repeat(m.length))
    // Only blank regex literals that mention a banned token: a broad regex
    // would eat ordinary division expressions in these modules.
    .replace(/\/(?:[^/\\\r\n]|\\.)+\/[gimsuy]*/g, (m: string) =>
      /previousElementSibling|nextElementSibling|groupByFolder|layers\s*\.at/.test(m)
        ? " ".repeat(m.length)
        : m,
    );

/** The DOM row ids for one role, in document order. Every row carries a stable
 *  order key; role headers do not, so they are outside the compared sequence. */
const domIds = (ui: LayerUI, role: string): string[] =>
  Array.from(
    attachedPanel(ui).querySelectorAll<HTMLElement>(`[${CONST.DATA.ORDER_KEY}]`),
  )
    .filter(
      row =>
        (row.getAttribute(CONST.DATA.ROLE) ??
          row.getAttribute(CONST.DATA.LAYER_TYPE)) === role,
    )
    .map(row => row.getAttribute(CONST.DATA.ORDER_KEY) ?? "");

/** The same sequence from the resolved View: an entry row, then the member rows
 *  the entry projects. Both halves come from one orderView() read, never from
 *  registry order or from a DOM sibling walk. */
const viewIds = (ui: LayerUI, role: string): string[] => {
  const view = ui.c.orderView();
  const roleRows = view.rows[role as "overlay" | "base"] ?? [];
  const roleEntries = view.entries[role as "overlay" | "base"] ?? [];
  const out: string[] = [];
  for (const row of roleRows) {
    out.push(row.key);
    if (row.kind === ORDER_KIND.LAYER) continue;
    const domEntry = attachedPanel(ui).querySelector<HTMLElement>(
      `[${CONST.DATA.ORDER_KEY}="${CSS.escape(row.key)}"]`,
    );
    const branchKey =
      domEntry?.getAttribute(CONST.DATA.FOLDER_KEY) ??
      domEntry?.getAttribute(CONST.DATA.MEMBER_OF);
    if (!branchKey) continue;
    const entry = roleEntries.find(e => "members" in e && e.key === branchKey);
    for (const member of entry && "members" in entry ? entry.members : []) {
      out.push(`layer:${member.id}`);
    }
  }
  return out;
};

const assertRowOrder = (ui: LayerUI): void => {
  for (const role of ROLES) {
    expect(
      domIds(ui, role),
      `${role}: DOM rows must equal View.rows item by item`,
    ).toEqual(viewIds(ui, role));
  }
};

const orderViolations = (code: string, file: string): string[] => {
  const hits: string[] = [];
  const siblingReads = Array.from(
    code.matchAll(/\b(?:previousElementSibling|nextElementSibling)\b[^\r\n]*/g),
    m => m[0].trim(),
  );
  const unexpected = siblingReads.filter(
    read =>
      !(ALLOWED_SIBLING_READS[file] ?? []).some(allowed => read.includes(allowed)),
  );
  if (unexpected.length) {
    hits.push(
      `${file}: sibling reads are order/ownership oracles unless allowlisted with a reason`,
    );
  }
  if (/groupByFolder/.test(code)) {
    hits.push(
      `${file}: groupByFolder is a second registry projection, including aliased imports`,
    );
  }
  if (/ui\.c\.layers\s*\[[^\]]*[-+][^\]]*\]/.test(code)) {
    hits.push(`${file}: ui.c.layers[i - 1] is a registry neighbour snapshot`);
  }
  if (/layerRegistry\.indexOf\(/.test(code)) {
    hits.push(`${file}: layerRegistry.indexOf(...) is a positional anchor`);
  }
  if (/layers\s*\.at\s*\(\s*-/.test(code)) {
    hits.push(`${file}: layers.at(-n) is a registry neighbour snapshot`);
  }
  if (/layerRegistry\s*\.at\s*\(\s*-/.test(code)) {
    hits.push(`${file}: layerRegistry.at(-n) is a registry neighbour snapshot`);
  }
  return hits;
};

describe("row order invariance", () => {
  it("has no sibling-order or registry-neighbour source in the panel modules", () => {
    const files = readdirSync(resolve(ROOT, PANEL_DIR)).filter(f => f.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      expect(orderViolations(codeOnly(read(`${PANEL_DIR}/${file}`)), file)).toEqual([]);
    }
  });

  it("strips single-quoted strings and regex literals before scanning", () => {
    expect(codeOnly("const s = 'previousElementSibling';")).not.toContain(
      "previousElementSibling",
    );
    expect(codeOnly("const re = /previousElementSibling/g;")).not.toContain(
      "previousElementSibling",
    );
  });

  it("flags layers.at(-n) and aliased groupByFolder imports", () => {
    expect(orderViolations("const prev = ui.c.layers.at(-1);", "list.ts")).toContain(
      "list.ts: layers.at(-n) is a registry neighbour snapshot",
    );
    expect(
      orderViolations(
        "import { groupByFolder as gb } from '#core/layer/index.js';",
        "list.ts",
      ),
    ).toContain(
      "list.ts: groupByFolder is a second registry projection, including aliased imports",
    );
  });

  it("matches View.rows item by item for both roles", () => {
    const { ui } = folderFixture(["a", "b"]);
    assertRowOrder(ui);
  });

  it("fails item by item when one row leaves its View position", () => {
    const { ui } = folderFixture(["a", "b"]);
    const panel = attachedPanel(ui);
    const row = panel.querySelector(`[${CONST.DATA.LAYER_ID}="a1"]`);
    if (!row) throw new Error("folder fixture has no a1 row");
    // A stray append is the smallest DOM-only divergence: no View change, no
    // registry change, just a row out of its projected slot.
    panel.appendChild(row);
    expect(() => assertRowOrder(ui)).toThrow(/item by item/);
  });
});
