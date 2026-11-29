// test/js/core/layer/resolve/dimensions/icon.test.ts — glyph-colour seam parity.
import { describe, expect, it } from "vitest";
import { glyphColorOf } from "#core/layer/resolve/dimensions/icon.js";
import { authorGlyphColorOf } from "#core/leaflet/index.js";

const view = {} as Parameters<typeof glyphColorOf>[0];
const inlineIcon = {
  createIcon: () => {
    const div = document.createElement("div");
    const glyph = document.createElement("i");
    glyph.style.color = "rgb(1, 2, 3)";
    div.appendChild(glyph);
    return div;
  },
};

describe("glyphColorOf seam", () => {
  it("matches the owner for inline, declared and no author paint", () => {
    for (const icon of [
      inlineIcon,
      { options: { iconColor: "#123456" } },
      { options: {} },
    ]) {
      expect(glyphColorOf(view, "a", icon)).toBe(authorGlyphColorOf(icon));
    }
  });
});
