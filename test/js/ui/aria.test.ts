import { describe, expect, it } from "vitest";
import { applyExpandedA11y, ariaBool } from "#ui/aria.js";

describe("aria boolean vocabulary", () => {
  it("spells booleans exactly as before", () => {
    expect(ariaBool(true)).toBe("true");
    expect(ariaBool(false)).toBe("false");
  });

  it("paints aria-expanded on an existing element without touching DOM shape", () => {
    const el = document.createElement("button");
    applyExpandedA11y(el, false);
    expect(el.getAttribute("aria-expanded")).toBe("false");
    applyExpandedA11y(el, true);
    expect(el.getAttribute("aria-expanded")).toBe("true");
    expect(el.childNodes).toHaveLength(0);
  });
});
