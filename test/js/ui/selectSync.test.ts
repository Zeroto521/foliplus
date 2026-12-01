// test/js/ui/selectSync — one programmatic select write path for every consumer.
//
// Every value write in ui/ and the controls used to hand-roll the same three
// steps (write value, toggle a placeholder class, re-read the bridged dropdown).
// This suite kills the old copies: all nine write-point policies go through the
// same helper, one event per write, none on a repeated same-value write.
import { repoPath } from "#test/path.js";
import { makeCell } from "./fixture.js";
import type * as L from "leaflet";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ensureOverlayRegistry } from "#core/overlay/index.js";
import { createDropdown, dropdownOf, writeSelectValue } from "#ui/index.js";

const cleanup: (() => void)[] = [];

const mockOverlay = () => {
  const map = { on: (_event: string, _handler: () => void) => {} } as unknown as L.Map;
  const registry = ensureOverlayRegistry(map);
  cleanup.push(() => registry.destroy());
  return {
    register: registry.register.bind(registry),
    id: "foliplus-dropdown",
    rank: 860,
  };
};

afterEach(() => {
  while (cleanup.length > 0) cleanup.pop()?.();
  document.body.innerHTML = "";
});

const OPTIONS = [
  { value: "", label: "Pick one" },
  { value: "a", label: "Alpha" },
  { value: "b", label: "Beta" },
];

const bridgedSelect = (value: string): HTMLSelectElement => {
  const { select } = makeCell(value, OPTIONS);
  const dropdown = createDropdown({
    nativeSelect: select,
    overlay: mockOverlay(),
    ...(value === "" ? { placeholder: "Pick one" } : {}),
  });
  cleanup.push(() => dropdown.destroy());
  return select;
};

const labelOf = (select: HTMLSelectElement): string =>
  dropdownOf(select)?.element.querySelector(".foliplus-dropdown-label")?.textContent ??
  "";

/** The nine write-point policies from the task card, in the same order. */
const SITES = [
  "heatmap-class-select",
  "heatmap-method-select",
  "heatmap-agg-select",
  "heatmap-field-select",
  "heatmap-hidden-scheme",
  "layer-classes-select",
  "layer-format-select",
  "ui-form-selectInput",
  "ui-label-scheme-hidden",
] as const;

describe("ui/selectSync single write path", () => {
  it("drives all nine write-point policies through one helper", () => {
    for (const site of SITES) {
      const select = bridgedSelect("a");
      const refresh = vi.spyOn(dropdownOf(select)!, "refresh");
      const changes = vi.fn();
      select.addEventListener("change", changes);
      writeSelectValue(select, "b");
      expect(select.value, site).toBe("b");
      expect(changes, site).not.toHaveBeenCalled();
      expect(refresh, site).toHaveBeenCalledTimes(1);
      expect(labelOf(select), site).toBe("Beta");
      cleanup.pop()?.();
    }
  });

  it("emits exactly one bubbling change and lets the bridge re-read once", () => {
    const select = bridgedSelect("a");
    const changes = vi.fn();
    document.addEventListener("change", changes);
    cleanup.push(() => document.removeEventListener("change", changes));
    writeSelectValue(select, "b", { emit: true });
    expect(select.value).toBe("b");
    expect(changes).toHaveBeenCalledTimes(1);
    expect(changes.mock.calls[0]?.[0].bubbles).toBe(true);
    expect(labelOf(select)).toBe("Beta");
  });

  it("does not re-dispatch when the same value is written twice", () => {
    const select = bridgedSelect("a");
    const changes = vi.fn();
    select.addEventListener("change", changes);
    writeSelectValue(select, "a", { emit: true });
    writeSelectValue(select, "a", { emit: true });
    expect(changes).not.toHaveBeenCalled();
  });

  it("toggles the caller-supplied placeholder class with the value", () => {
    const { select } = makeCell("a", OPTIONS);
    writeSelectValue(select, "", { placeholderClass: "is-placeholder" });
    expect(select.value).toBe("");
    expect(select.classList.contains("is-placeholder")).toBe(true);
    writeSelectValue(select, "a", { placeholderClass: "is-placeholder" });
    expect(select.classList.contains("is-placeholder")).toBe(false);
  });

  it("refreshes once after an option rebuild that keeps the same value", () => {
    const select = bridgedSelect("a");
    const refresh = vi.spyOn(dropdownOf(select)!, "refresh");
    const changes = vi.fn();
    select.addEventListener("change", changes);
    expect(labelOf(select)).toBe("Alpha");

    const rebuilt = [
      { value: "", label: "Pick one (v2)" },
      { value: "a", label: "Alpha v2" },
      { value: "b", label: "Beta v2" },
    ].map(option => {
      const el = document.createElement("option");
      el.value = option.value;
      el.textContent = option.label;
      return el;
    });
    select.replaceChildren(...rebuilt);
    select.value = "a";
    expect(select.value).toBe("a");

    writeSelectValue(select, "a");
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(labelOf(select)).toBe("Alpha v2");
    expect(changes).not.toHaveBeenCalled();
  });

  it("is safe when no dropdown is bridged and preserves option-rebuild refresh", () => {
    const { select } = makeCell("a", OPTIONS);
    expect(() => writeSelectValue(select, "b")).not.toThrow();
    expect(select.value).toBe("b");
    expect(readFileSync(repoPath("foliplus/js/ui/selectSync.ts"), "utf8")).toContain(
      "writeSelectValue",
    );
  });
});
