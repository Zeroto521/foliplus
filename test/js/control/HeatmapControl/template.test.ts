import { beforeEach, describe, expect, it, vi } from "vitest";
import { panelContentHTML } from "#control/HeatmapControl/template.js";

describe("panelContentHTML", () => {
  beforeEach(() => {
    vi.stubGlobal("CONFIG", { name: "HeatmapControl" });
  });

  const translate = (key: string) => {
    const map: Record<string, string> = {
      layer: "Layer",
      agg_method: "Method",
      agg_count: "Count",
      agg_sum: "Sum",
      agg_avg: "Average",
      agg_min: "Min",
      agg_max: "Max",
      field: "Field",
      jenks: "Jenks",
      quantile: "Quantile",
      equal: "Equal",
      heads: "Heads",
      scheme: "Color",
      clear: "Clear",
    };
    return map[key] ?? key;
  };

  it("returns a string containing the heatmap panel structure", () => {
    const html = panelContentHTML(translate);
    expect(typeof html).toBe("string");

    // Section containers
    expect(html).toContain("foliplus-heatmap-config-body");
    expect(html).toContain("foliplus-heatmap-extra-body");

    // Section headings are gone: the panel is one flat row list, matching the
    // style and attributes panels.
    expect(html).not.toContain("foliplus-section-heading");

    // Form rows — shared common/form.css primitives
    expect(html).toContain("foliplus-form-row");
    expect(html).toContain("foliplus-form-label");
    expect(html).toContain("foliplus-form-control");
    expect(html).toContain("foliplus-form-select");
  });

  it("includes the template-owned data-heatmap-* query targets", () => {
    const html = panelContentHTML(translate);
    const expectedAttrs = [
      "data-heatmap-layer",
      "data-heatmap-extra-body",
      "data-heatmap-agg",
      "data-heatmap-ramp-rows",
      "data-heatmap-btn-clear",
    ];
    for (const attr of expectedAttrs) {
      expect(html).toContain(attr);
    }
  });

  it("leaves the shared classification rows to the ramp-rows mount", () => {
    const html = panelContentHTML(translate);
    // Field / Classes / Scheme are ui/rampForm primitives mounted by ui.ts.
    // The template keeps their host only, so the markup cannot be duplicated.
    for (const attr of [
      "data-heatmap-field",
      "data-heatmap-field-select",
      "data-heatmap-method",
      "data-heatmap-class-count",
      "data-heatmap-scheme-ctrl",
      "data-heatmap-scheme-hidden",
    ]) {
      expect(html).not.toContain(attr);
    }
    expect(html).toContain("data-heatmap-ramp-rows");
  });

  it("includes translated form labels for its own rows", () => {
    const html = panelContentHTML(translate);
    expect(html).toContain("Layer");
    expect(html).toContain("Method");
    expect(html).toContain("Clear");
    // Field / Classify / Scheme labels now come from ui.ts + rampForm; the
    // template carries the mount only (the comment may name the rows).
    expect(html).not.toContain(">Field<");
    expect(html).not.toContain(">Classify<");
  });

  it("includes translated action button text", () => {
    const html = panelContentHTML(translate);
    expect(html).toContain("Clear");
    // Live-updating controls mean there is no confirm/OK action to translate.
    expect(html).not.toContain("OK");
  });

  it("includes aggregation method options", () => {
    const html = panelContentHTML(translate);
    expect(html).toContain('value="count"');
    expect(html).toContain('value="sum"');
    expect(html).toContain('value="avg"');
    expect(html).toContain('value="min"');
    expect(html).toContain('value="max"');
    expect(html).toContain("Count");
    expect(html).toContain("Sum");
    expect(html).toContain("Average");
    expect(html).toContain("Min");
    expect(html).toContain("Max");
  });

  it("does not duplicate the classification controls markup", () => {
    const html = panelContentHTML(translate);
    // Option lists (method order, 2-9 class counts) and the scheme trigger are
    // built once by ui/rampForm and mounted by ui.ts.
    expect(html).not.toContain('value="jenks"');
    expect(html).not.toContain('value="2"');
    expect(html).not.toContain("foliplus-heatmap-scheme-bar");
    expect(html).not.toContain('role="combobox"');
  });

  it("includes section divider", () => {
    const html = panelContentHTML(translate);
    expect(html).toContain("foliplus-section-divider");
  });

  it("includes action button row (clear only — the panel is live-updating)", () => {
    const html = panelContentHTML(translate);
    expect(html).toContain("foliplus-heatmap-btn-row");
    expect(html).toContain("foliplus-heatmap-btn-clear");
    expect(html).not.toContain("foliplus-heatmap-btn-confirm");
    expect(html).not.toContain("data-heatmap-btn-confirm");
  });

  it("extra body uses shared foliplus-hidden class by default", () => {
    const html = panelContentHTML(translate);
    expect(html).toContain("data-heatmap-extra-body>");
    expect(html).toMatch(/foliplus-heatmap-extra-body\s+foliplus-hidden/);
  });

  it("mounts the shared rows inside the style-rows block", () => {
    const html = panelContentHTML(translate);
    expect(html).toMatch(/foliplus-heatmap-section-block"\s+data-heatmap-ramp-rows/);
  });
  it("clear button carries panel-btn and the heatmap clear hook on one element", () => {
    const html = panelContentHTML(translate);
    const doc = new DOMParser().parseFromString(html, "text/html");
    const btn = doc.querySelector("button[data-heatmap-btn-clear]");
    expect(btn).not.toBeNull();
    expect(btn!.classList.contains("foliplus-panel-btn")).toBe(true);
    expect(btn!.classList.contains("foliplus-heatmap-btn-clear")).toBe(true);
  });

  it("keeps the label before the control inside every form row", () => {
    // Visual contract: <label> opens before the .foliplus-form-control cell in
    // the same row. Asserted on the built DOM (jsdom) because the template now
    // reads the shared chrome from vocabulary constants; the Python rendering
    // test cannot see through those constants without pinning JS internals.
    const dom = new DOMParser().parseFromString(
      panelContentHTML(translate),
      "text/html",
    );
    const rows = Array.from(dom.querySelectorAll(".foliplus-form-row"));
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      const label = row.querySelector(".foliplus-form-label");
      const control = row.querySelector(".foliplus-form-control");
      expect(label).not.toBeNull();
      expect(control).not.toBeNull();
      expect(
        label!.compareDocumentPosition(control!) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });
});
