import { describe, expect, it } from "vitest";
import { KEY } from "#ui/key.js";

describe("keyboard-key vocabulary", () => {
  it("spells each KeyboardEvent.key value exactly as the host protocol does", () => {
    expect(KEY.ARROW_DOWN).toBe("ArrowDown");
    expect(KEY.ARROW_UP).toBe("ArrowUp");
    expect(KEY.ARROW_LEFT).toBe("ArrowLeft");
    expect(KEY.ARROW_RIGHT).toBe("ArrowRight");
    expect(KEY.ENTER).toBe("Enter");
    expect(KEY.ESCAPE).toBe("Escape");
    expect(KEY.TAB).toBe("Tab");
    expect(KEY.PAGE_UP).toBe("PageUp");
    expect(KEY.PAGE_DOWN).toBe("PageDown");
    expect(KEY.HOME).toBe("Home");
    expect(KEY.END).toBe("End");
    expect(KEY.DELETE).toBe("Delete");
    expect(KEY.BACKSPACE).toBe("Backspace");
    expect(KEY.SPACE).toBe(" ");
  });

  it("keeps every entry in the derived Key union so comparisons stay typed", () => {
    const values = Object.values(KEY) as string[];
    expect(values).toContain("ArrowDown");
    expect(values).toContain("Enter");
    expect(values).toContain("Escape");
    expect(values).toContain(" ");
    // No duplicate spellings of the same key.
    expect(new Set(values).size).toBe(values.length);
  });
});
