// test/js/guard/row-order-invariance — hard invariant: per role the DOM row sequence
// equals the resolved View row sequence, item by item. The DOM is an id read face
// (data-layer-id / data-order-key / data-member-of), never a second order oracle.
// The only DOM anchor lookup allowed in the panel is a key query against View-derived
// prevKey; a sibling walk or a registry-neighbour snapshot can keep the happy path
// green while silently disagreeing with the View after a late registration.
import { attachedPanel } from "../control/LayerControl/ui/fixture.js";
import { folderFixture } from "../control/LayerControl/ui/listPanel/drag.fixture.js";
import { asDouble } from "../fixture.js";
import { walkFiles } from "./kit/sourceScan.js";
import { codeOnlyLiterals } from "./kit/vocabularyScan.js";
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { ORDER_KIND, type OrderView } from "#core/layer/index.js";
import * as CONST from "#control/LayerControl/const.js";
import type { LayerUI } from "#control/LayerControl/ui/index.js";
import { buildRowFrame } from "#control/LayerControl/ui/listPanel/rowFrame.js";

const ROOT = process.cwd();
const PANEL_DIR = "foliplus/js/control/LayerControl/ui/listPanel";
const ROLES = ["overlay", "base"] as const;

// ONE carve-out, exact-matched: syncRowOrder compares an already-placed node to
// the predecessor it just wrote — an idempotence short-circuit, not an order read.
// Every other sibling token (including a second `!== settled` with a different
// receiver) is a violation. This replaces the old substring match, which could
// silently admit a new read that merely contained the allowed phrase.
const ALLOWED_SIBLING_READS: Record<string, string[]> = {
  "list.ts": ["node.previousElementSibling !== settled"],
};

// The real read face: the root-row anchor is looked up by the stable data-order-key
// of a View-derived prevKey. Pinning this positively is what stops a scanner change
// from widening the allowlist: dropping this lookup is RED even when no sibling
// token appears. The two expressions below are matched against RAW source because
// codeOnlyLiterals() deliberately blanks template literals (which carry the key token).
// Matches the call with or without the options argument: the frame read is
// the invariant, the per-call content option is not.
const VIEW_ANCHOR = /buildRowFrame\(ui(?:,|\))/;
const IDENTITY_LOOKUP = /getAttribute\(CONST\.DATA\.(LAYER_ID|FOLDER_KEY|ROLE)\)/;

const read = (rel: string): string => readFileSync(resolve(ROOT, rel), "utf8");

/** codeOnlyLiterals leaves regex literals (shared gap); blank only the ones that
 *  mention a banned token, so ordinary division stays readable. */
const BANNED_IN_REGEX =
  /previousElementSibling|nextElementSibling|groupByFolder|layers\s*\.at/;
const scanCode = (src: string): string =>
  codeOnlyLiterals(src).replace(/\/(?:[^/\\\r\n]|\\.)+\/[gimsuy]*/g, m =>
    BANNED_IN_REGEX.test(m) ? " ".repeat(m.length) : m,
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
const viewIds = (ui: LayerUI, role: string): string[] =>
  buildRowFrame(ui)
    .filter(row => row.role === role && !row.key.startsWith("role:"))
    .map(row => row.key);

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
    code.matchAll(
      /(?:[A-Za-z_$][\w$]*\.)?(?:previousElementSibling|nextElementSibling)(?:\s*!==\s*[A-Za-z_$][\w$]*)?/g,
    ),
    m => m[0].trim(),
  );
  const unexpected = siblingReads.filter(
    read => !(ALLOWED_SIBLING_READS[file] ?? []).some(allowed => read === allowed),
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

/** Positive counterpart to orderViolations: the real read face must stay. */
const readFaceViolations = (src: string, file: string): string[] => {
  const hits: string[] = [];
  if (file === "list.ts" && !VIEW_ANCHOR.test(src)) {
    hits.push(
      `${
        file
      }: row order must come from the pure frame, not a sibling or registry neighbour`,
    );
  }
  if (file === "rowFrame.ts" && !IDENTITY_LOOKUP.test(src)) {
    hits.push(`${file}: nodes must be resolved by DOM identity, not by adjacency`);
  }
  return hits;
};
it("has no sibling-order or registry-neighbour source in the panel modules", () => {
  // invariant-red: test:has no sibling-order or registry-neighbour source in the panel modules
  const files = [...walkFiles(resolve(ROOT, PANEL_DIR), { extensions: [".ts"] })].map(
    file => basename(file),
  );
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) {
    const raw = read(`${PANEL_DIR}/${file}`);
    expect(orderViolations(scanCode(raw), file)).toEqual([]);
    expect(readFaceViolations(raw, file)).toEqual([]);
  }
});

/** Allowlist entries that no longer name a live read; one RED probe below
 *  proves this check itself bites, not just the real-tree call. */
const staleSiblingReads = (
  allow: Record<string, string[]>,
  codeOf: (file: string) => string,
): string[] =>
  Object.entries(allow).flatMap(([file, reads]) =>
    reads
      .filter(read => !codeOf(file).includes(read))
      .map(read => `${file}: allowlisted read "${read}" is stale`),
  );

it("keeps every allowlisted sibling read live (stale entry is RED)", () => {
  expect(
    staleSiblingReads(ALLOWED_SIBLING_READS, file =>
      scanCode(read(`${PANEL_DIR}/${file}`)),
    ),
  ).toEqual([]);
  // Injected RED: the same check on a dead entry reports it, so the clean
  // result above cannot be an always-empty function.
  expect(
    staleSiblingReads({ "list.ts": ["nextElementSibling"] }, () => "const x = 1;"),
  ).toEqual(['list.ts: allowlisted read "nextElementSibling" is stale']);
});

it("strips single-quoted strings and regex literals before scanning", () => {
  expect(scanCode("const s = 'previousElementSibling';")).not.toContain(
    "previousElementSibling",
  );
  expect(scanCode("const re = /previousElementSibling/g;")).not.toContain(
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

it("flags a new sibling read and a sibling-derived anchor (RED controls)", () => {
  // A second sibling read, even with the same `!== settled` phrase but a
  // different receiver, must be RED: the allowlist is exact, not substring.
  expect(
    orderViolations("const p = other.previousElementSibling !== settled;", "list.ts"),
  ).toContain(
    "list.ts: sibling reads are order/ownership oracles unless allowlisted with a reason",
  );
  expect(orderViolations("const p = node.nextElementSibling;", "list.ts")).toContain(
    "list.ts: sibling reads are order/ownership oracles unless allowlisted with a reason",
  );
  const siblingAnchor =
    "const prevKey = ownIdx > 0 ? nodes[ownIdx - 1].key : null;\nconst anchor = node.previousElementSibling;";
  expect(readFaceViolations(siblingAnchor, "list.ts")).toContain(
    "list.ts: row order must come from the pure frame, not a sibling or registry neighbour",
  );
  expect(
    readFaceViolations("const node = container.children[0];", "rowFrame.ts"),
  ).toContain("rowFrame.ts: nodes must be resolved by DOM identity, not by adjacency");
  // The real source passes both scanners.
  expect(orderViolations(scanCode(read(`${PANEL_DIR}/list.ts`)), "list.ts")).toEqual(
    [],
  );
  expect(readFaceViolations(read(`${PANEL_DIR}/list.ts`), "list.ts")).toEqual([]);
  expect(readFaceViolations(read(`${PANEL_DIR}/rowFrame.ts`), "rowFrame.ts")).toEqual(
    [],
  );
});

it("a DOM-only divergence is RED", () => {
  const { ui } = folderFixture(["a", "b"]);
  const panel = attachedPanel(ui);
  const row = panel.querySelector<HTMLElement>(`[${CONST.DATA.LAYER_ID}="a1"]`);
  if (!row) throw new Error("folder fixture has no a1 row");
  panel.appendChild(row);
  expect(() => assertRowOrder(ui)).toThrow(/item by item/);
});

it("a late View projection change with an unchanged DOM is RED", () => {
  const { ui } = folderFixture(["a", "b"]);
  assertRowOrder(ui); // green baseline: DOM rows equal View.rows item by item

  // Late registration / late content: the View projection changes after the
  // rows were rendered, but the DOM still carries the old sequence. A sibling
  // or registry order oracle would stay green; the item-by-item comparison
  // must catch the divergence. No DOM write — only the View moves.
  const view = ui.c.orderView();
  const sample = ui.c.layers.find(layer => layer.role === "overlay");
  if (!sample) throw new Error("fixture has no overlay layer");
  const lateLayer = { ...sample, id: "late" };
  const lateProjection = asDouble<OrderView>({
    ...view,
    rows: {
      ...view.rows,
      overlay: [
        { key: "layer:late", kind: ORDER_KIND.LAYER },
        ...(view.rows.overlay ?? []),
      ],
    },
    entries: {
      ...view.entries,
      overlay: [{ kind: ORDER_KIND.LAYER, layer: lateLayer }, ...view.entries.overlay],
    },
  });
  const spy = vi.spyOn(ui.c, "orderView").mockReturnValue(lateProjection);
  try {
    expect(() => assertRowOrder(ui)).toThrow(/item by item/);
  } finally {
    spy.mockRestore();
  }
  assertRowOrder(ui); // restoring the real View is green again
});
