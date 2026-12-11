// test/js/control/LayerControl/ui/listPanel/railVocabulary.test.ts - the row
// vocabulary is the document vocabulary plus the synthetic role header, and the
// cursor ref codec constructs and reads back through the same table.
import { describe, expect, it } from "vitest";
import { ORDER_KIND } from "#core/layer/index.js";
import {
  ROW_KIND,
  rowKindOf,
} from "#control/LayerControl/ui/listPanel/railVocabulary.js";

describe("row vocabulary", () => {
  it("mirrors every document kind plus the synthetic role header", () => {
    // Exact: a hand-written mirror that misses or invents a kind fails here.
    expect(Object.keys(ROW_KIND).sort()).toEqual(
      [...Object.keys(ORDER_KIND), "ROLE"].sort(),
    );
    expect(Object.keys(ROW_KIND)).toHaveLength(Object.keys(ORDER_KIND).length + 1);
    for (const [name, kind] of Object.entries(ORDER_KIND)) {
      expect(ROW_KIND[name as keyof typeof ROW_KIND]).toBe(kind);
      expect(rowKindOf(kind)).toBe(kind);
    }
    expect(rowKindOf(ORDER_KIND.LAYER)).toBe(ROW_KIND.LAYER);
  });
});
