// test/js/core/exportContract — the export-marker contract and its Python mirror.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  EXPORT_ATTR,
  EXPORT_EXCLUDE_SELECTOR,
  EXPORT_LABEL_SELECTOR,
  EXPORT_VALUE,
} from "#core/exportContract.js";

describe("export marker contract", () => {
  it("pins the attribute and its closed values", () => {
    expect(EXPORT_ATTR).toBe("data-foliplus-export");
    expect(EXPORT_VALUE).toEqual({ EXCLUDE: "exclude", LABEL: "label" });
    expect(EXPORT_LABEL_SELECTOR).toBe("[data-foliplus-export='label']");
    expect(EXPORT_EXCLUDE_SELECTOR).toBe('[data-foliplus-export="exclude"]');
  });

  it("Python side declares the same attribute and values", () => {
    const source = readFileSync(resolve("foliplus/control/ExportControl.py"), "utf8");
    expect(source).toContain(`EXPORT_ATTR = "${EXPORT_ATTR}"`);
    expect(source).toContain(`EXPORT_VALUE_EXCLUDE = "${EXPORT_VALUE.EXCLUDE}"`);
    expect(source).toContain(`EXPORT_VALUE_LABEL = "${EXPORT_VALUE.LABEL}"`);
  });
});
