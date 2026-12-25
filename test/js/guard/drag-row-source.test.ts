// test/js/guard/drag-row-source — the drag path resolves rows from the committed model frame, never from DOM attributes or a DOM order scan.
//
// drag.ts used to answer ownership from data-member-of / data-folder-key /
// data-layer-id and to find "the entry before the pointer" by walking
// querySelectorAll(rows). Both are the same bug: a second read of state this
// panel already owns as a projection. The committed RowFrameView (row key,
// entry key, element index) is the one source; the DOM may only locate the
// element the event landed in. This guard fails on any attribute/identity read
// or row-order scan in drag.ts, and on a drag.ts that stopped consuming the
// frame at all (so the guard cannot pass vacuously).
import { stripComments } from "./kit/source-scan.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const DRAG = join(
  process.cwd(),
  "foliplus",
  "js",
  "control",
  "LayerControl",
  "ui",
  "listPanel",
  "drag.ts",
);

/** Patterns that mean drag.ts answered a question from the DOM. Element
 *  discovery via closest() is deliberately NOT here: finding the row the
 *  pointer is in is DOM's one legitimate job. */
const FORBIDDEN: readonly { pattern: RegExp; why: string }[] = [
  { pattern: /\.getAttribute\s*\(/g, why: "attribute read" },
  { pattern: /\.setAttribute\s*\(/g, why: "attribute write" },
  { pattern: /\.hasAttribute\s*\(/g, why: "attribute read" },
  { pattern: /\.dataset\b/g, why: "dataset read" },
  { pattern: /\.querySelector(?:All)?\s*[<(]/g, why: "DOM row scan" },
  {
    pattern: /\bpreviousElementSibling\b|\bnextElementSibling\b/g,
    why: "sibling walk",
  },
  { pattern: /\bCONST\.DATA\./g, why: "DOM attribute vocabulary" },
];

/** The frame channel drag.ts must consume. */
const FRAME_IMPORT = 'from "./rowFrame.js"';
const FRAME_READS: readonly RegExp[] = [
  /\browAt\s*\(/g,
  /\bframeRows\s*\(/g,
  /\browNode\s*\(/g,
];

/** Every DOM-answer pattern that fires in already-stripped code, with the line
 *  the hit sits on. Pure over the code so a fixture can prove it still fires
 *  and that a read which survives only as prose does not. */
const domAnswerHits = (code: string): string[] => {
  const hits: string[] = [];
  for (const { pattern, why } of FORBIDDEN) {
    for (const match of code.match(pattern) ?? []) {
      const line = code.slice(0, code.indexOf(match)).split("\n").length;
      hits.push(`drag.ts:~${line} ${match} (${why})`);
    }
  }
  return hits;
};

describe("drag row source", () => {
  const raw = readFileSync(DRAG, "utf8");
  // Comments become spaces and newlines stay, so the `drag.ts:~<line>` a hit
  // reports below is the real source line; a stripper that deleted the
  // comment would shift every later line.
  const src = stripComments(raw);

  it("scans a real drag module, so the checks cannot pass on an empty file", () => {
    expect(raw.length).toBeGreaterThan(8000);
    expect(src).toContain("const handleDragStart");
    expect(src).toContain("const handleDrop");
    expect(src).toContain("const blockEntryBefore");
  });

  it("reads no row identity or order from the DOM", () => {
    expect(domAnswerHits(src)).toEqual([]);
  });

  it("catches a DOM read in code but not one only prose mentions", () => {
    // A removed read that survives as a comment must not count, a real one
    // still must, and the reported line must be the real line even after a
    // comment line: blanking keeps newlines, deleting would shift it.
    const prose = "// el.querySelectorAll(rows) was the old order scan\nconst x = 1;\n";
    expect(domAnswerHits(stripComments(prose))).toEqual([]);
    const real =
      "// explains the change\nconst rows = el.querySelectorAll('[data-id]');\n";
    const hits = domAnswerHits(stripComments(real));
    expect(hits).toHaveLength(1);
    expect(hits[0]).toContain(":~2");
    expect(hits[0]).toContain("DOM row scan");
  });

  it("takes every row fact from the committed frame", () => {
    expect(src).toContain(FRAME_IMPORT);
    for (const pattern of FRAME_READS) {
      expect(
        (src.match(pattern) ?? []).length,
        `drag.ts must read the frame through ${pattern}`,
      ).toBeGreaterThan(0);
    }
  });
});
