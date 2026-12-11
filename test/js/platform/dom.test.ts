import { repoPath } from "#test/path.js";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  buildPopupEl,
  createIconButton,
  createInlineEditInput,
  dom,
  removeInlineEditInput,
  setLabelTitle,
  stopEvent,
  updateItemLabel,
} from "#platform/dom.js";

describe("dom.el", () => {
  it("creates a basic element with tag", () => {
    const el = dom.el("div");
    expect(el.tagName).toBe("DIV");
  });

  it("sets class attribute", () => {
    const el = dom.el("div", { class: "foo bar" });
    expect(el.className).toBe("foo bar");
  });

  it("sets style from object", () => {
    const el = dom.el("div", { style: { color: "red", fontSize: "14px" } });
    expect(el.style.color).toBe("red");
    expect(el.style.fontSize).toBe("14px");
  });

  it("sets style from string", () => {
    const el = dom.el("div", { style: "color: blue; font-size: 16px" });
    expect(el.style.cssText).toContain("color: blue");
  });

  it("sets boolean properties", () => {
    const el = dom.el("input", { disabled: "", checked: true }) as HTMLInputElement;
    expect(el.disabled).toBe(true);
    expect(el.checked).toBe(true);
  });

  it("sets value property", () => {
    const el = dom.el("input", { value: "test" }) as HTMLInputElement;
    expect(el.value).toBe("test");
  });

  it("sets event handler", () => {
    const fn = vi.fn();
    const el = dom.el("button", { onclick: fn });
    el.click();
    expect(fn).toHaveBeenCalled();
  });

  it("appends child text", () => {
    const el = dom.el("p", null, "Hello");
    expect(el.textContent).toBe("Hello");
  });

  it("appends multiple children", () => {
    const el = dom.el("div", null, "A", "B", "C");
    expect(el.textContent).toBe("ABC");
  });

  it("appends a numeric child as text", () => {
    const el = dom.el("div", null, 42);
    expect(el.textContent).toBe("42");
  });

  it("inserts HTML via { html: ... }", () => {
    const el = dom.el("div", null, { html: "<span>inner</span>" });
    expect(el.querySelector("span")).not.toBeNull();
    expect(el.querySelector("span")!.textContent).toBe("inner");
  });

  it("appends child element", () => {
    const child = document.createElement("span");
    const el = dom.el("div", null, child);
    expect(el.firstChild).toBe(child);
  });

  it("skips null/undefined children", () => {
    const el = dom.el("div", null, "A", null, undefined, "B");
    expect(el.textContent).toBe("AB");
  });

  it("sets innerHTML", () => {
    const el = dom.el("div", { innerHTML: "<b>bold</b>" });
    expect(el.innerHTML).toBe("<b>bold</b>");
  });

  it("appends to parent via parent attr", () => {
    const parent = document.createElement("div");
    const el = dom.el("span", { parent });
    expect(parent.firstChild).toBe(el);
  });

  it("sets arbitrary attributes", () => {
    const el = dom.el("div", { "data-id": "42", title: "hello" });
    expect(el.getAttribute("data-id")).toBe("42");
    expect(el.getAttribute("title")).toBe("hello");
  });
});

/** The .foliplus-popup-content declaration block from the real stylesheet. */
const popupContentDeclarations = (): string => {
  const css = readFileSync(repoPath("foliplus/css/common/input.css"), "utf8");
  const match = css.match(/\.foliplus-popup-content\s*\{([^}]*)\}/);
  if (!match) throw new Error(".foliplus-popup-content rule not found");
  return match[1];
};

describe("buildPopupEl", () => {
  it("builds a popup element with all fields", () => {
    const el = buildPopupEl(
      120.5,
      30.2,
      "Some Address",
      "Location",
      "Loading...",
      "Lng,Lat:",
      "Address:",
    );
    expect(el.classList.contains("foliplus-popup-content")).toBe(true);
    expect(el.textContent).toContain("Location");
    expect(el.textContent).toContain("120.500000, 30.200000");
    expect(el.textContent).toContain("Some Address");
    expect(el.textContent).toContain("Lng,Lat:");
    expect(el.textContent).toContain("Address:");
  });

  it("pins coordinates to the shared readout precision instead of echoing the raw value", () => {
    // A history entry saved from "121.47" holds 121.47, not 121.470000 — the
    // popup must still show six decimals so it matches the search panel and the
    // live readout.
    const el = buildPopupEl(
      121.47,
      31.23,
      null,
      "Location",
      "Loading...",
      "Lng,Lat:",
      "Address:",
    );
    expect(el.textContent).toContain("121.470000, 31.230000");
    expect(el.textContent).not.toContain("121.47,");
  });

  it("groups long coordinates with the same comma style as the other readouts", () => {
    const el = buildPopupEl(
      123.456789,
      -33.123456,
      null,
      "Location",
      "Loading...",
      "Lng,Lat:",
      "Address:",
    );
    expect(el.textContent).toContain("123.456789, -33.123456");
  });

  it("shows loading indicator when addr is null", () => {
    const el = buildPopupEl(
      120,
      30,
      null,
      "Location",
      "Loading...",
      "Lng,Lat:",
      "Address:",
    );
    expect(el.textContent).toContain("Loading...");
    expect(el.querySelector("svg")).not.toBeNull();
  });

  it("shows loading indicator when addr contains LOADING", () => {
    const el = buildPopupEl(
      120,
      30,
      "LOADING",
      "Location",
      "Loading...",
      "Lng,Lat:",
      "Address:",
    );
    expect(el.textContent).toContain("Loading...");
  });

  it("falls back to the loading label when addr is an empty string", () => {
    // An empty-string addr is falsy — the popup must still show something
    // useful instead of a blank address row.
    const el = buildPopupEl(
      120,
      30,
      "",
      "Location",
      "Loading...",
      "Lng,Lat:",
      "Address:",
    );
    expect(el.textContent).toContain("Loading...");
    expect(el.querySelector("svg")).not.toBeNull();
  });

  it("shows the actual address when addr is non-empty", () => {
    const el = buildPopupEl(
      120,
      30,
      "1 Main St, City",
      "Location",
      "Loading...",
      "Lng,Lat:",
      "Address:",
    );
    expect(el.textContent).toContain("1 Main St, City");
    expect(el.textContent).not.toContain("Loading...");
    expect(el.querySelector("svg")).toBeNull();
  });

  it("renders a poisoned address as text, never as markup", () => {
    // `addr` is a Nominatim reverse-geocode result — the one sink in the
    // codebase fed by a third-party API the page does not control.
    const el = buildPopupEl(
      120,
      30,
      "<img src=x onerror=alert(1)>1 Some Place",
      "Location",
      "Loading...",
      "Lng,Lat:",
      "Address:",
    );
    expect(el.querySelectorAll("img")).toHaveLength(0);
    expect(el.textContent).toContain("<img src=x onerror=alert(1)>1 Some Place");
  });
});

describe("createIconButton", () => {
  it("creates a button with class, title, and svg content", () => {
    const btn = createIconButton({
      class: "foliplus-tool-btn",
      title: "Zoom in",
      svg: "<svg/>",
    });
    expect(btn.tagName).toBe("BUTTON");
    expect(btn.className).toBe("foliplus-tool-btn");
    expect(btn.title).toBe("Zoom in");
    // insertAdjacentHTML normalizes the self-closing tag.
    expect(btn.innerHTML).toBe("<svg></svg>");
  });

  it("appends to parent when provided", () => {
    const parent = document.createElement("div");
    const btn = createIconButton({ class: "btn", svg: "<svg/>", parent });
    expect(parent.contains(btn)).toBe(true);
  });

  it("sets aria-label when provided", () => {
    const btn = createIconButton({
      class: "btn",
      title: "T",
      ariaLabel: "A",
      svg: "<svg/>",
    });
    expect(btn.getAttribute("aria-label")).toBe("A");
  });

  it("omits aria-label when not provided", () => {
    const btn = createIconButton({ class: "btn", title: "T", svg: "<svg/>" });
    expect(btn.hasAttribute("aria-label")).toBe(false);
  });

  it("sets data-* attributes from data map", () => {
    const btn = createIconButton({
      class: "btn",
      svg: "<svg/>",
      data: { mode: "distance" },
    });
    expect(btn.getAttribute("data-mode")).toBe("distance");
  });

  it("assigns onclick handler", () => {
    const fn = vi.fn();
    const btn = createIconButton({ class: "btn", svg: "<svg/>", onclick: fn });
    btn.click();
    expect(fn).toHaveBeenCalled();
  });
});

describe("stopEvent", () => {
  it("stops propagation and prevents default on a DOM event", () => {
    const event = {
      stopPropagation: vi.fn(),
      preventDefault: vi.fn(),
    } as unknown as Event;
    stopEvent(event);
    expect(event.stopPropagation).toHaveBeenCalled();
    expect(event.preventDefault).toHaveBeenCalled();
  });

  it("unwraps Leaflet events via originalEvent", () => {
    const original = {
      stopPropagation: vi.fn(),
      preventDefault: vi.fn(),
    } as unknown as Event;
    stopEvent({ originalEvent: original });
    expect(original.stopPropagation).toHaveBeenCalled();
    expect(original.preventDefault).toHaveBeenCalled();
  });
});

describe("updateItemLabel", () => {
  it("updates the label text, its resident title, and the checkbox aria-label", () => {
    const item = dom.el("div", { "data-layer-id": "a" });
    item.appendChild(dom.el("label", null, "Old"));
    const checkbox = dom.el("input", { type: "checkbox" }) as HTMLInputElement;
    const colorInput = dom.el("input", { type: "color" }) as HTMLInputElement;
    item.appendChild(checkbox);
    item.appendChild(colorInput);
    document.body.appendChild(item);

    const label = updateItemLabel(item, "New");
    expect(label?.textContent).toBe("New");
    // The label keeps the whole name as its resident tooltip: a rename
    // repaints through this write point, so the title must follow the text.
    expect(label?.title).toBe("New");
    expect(checkbox.getAttribute("aria-label")).toBe("New");
    // The tooltip slot stays the Select/Deselect label — a layer name in
    // there reads as a tooltip for the wrong control.
    expect(checkbox.title).toBe("");
    // A row with both toggles keeps the color input as a separate control.
    expect(colorInput.getAttribute("aria-label")).toBeNull();
    expect(colorInput.title).toBe("");
  });

  it("updates the color input's aria-label when the row has no checkbox", () => {
    // The color basemap row's only toggle is the swatch, so it must be the
    // one that announces the rename — otherwise assistive tech keeps reading
    // the locale default after a rename.
    const item = dom.el("div", { "data-layer-id": "color" });
    item.appendChild(dom.el("label", null, "Old"));
    const colorInput = dom.el("input", { type: "color" }) as HTMLInputElement;
    colorInput.setAttribute("aria-label", "Old");
    item.appendChild(colorInput);
    document.body.appendChild(item);

    const label = updateItemLabel(item, "New");

    expect(label?.title).toBe("New");
    expect(colorInput.getAttribute("aria-label")).toBe("New");
    // `title` is the tooltip slot, not the name — a rename must not move
    // into it.
    expect(colorInput.title).toBe("");
  });

  it("updates just the label when the item has no checkbox", () => {
    const item = dom.el("div", null);
    item.appendChild(dom.el("label", null, "OnlyLabel"));
    const label = updateItemLabel(item, "Renamed");
    expect(label?.textContent).toBe("Renamed");
    expect(label?.title).toBe("Renamed");
  });

  it("removes the title for an empty name instead of writing an empty one", () => {
    // An empty title attribute would swallow the row tooltip on hover, so the
    // empty-name defense steps aside rather than blanking.
    const item = dom.el("div", null);
    const label = dom.el("label", null, "Old") as HTMLLabelElement;
    label.title = "Old";
    item.appendChild(label);

    updateItemLabel(item, "");

    expect(label.textContent).toBe("");
    expect(label.hasAttribute("title")).toBe(false);
  });

  it("returns null for a null item or a label-less item", () => {
    expect(updateItemLabel(null, "x")).toBeNull();
    expect(updateItemLabel(dom.el("div"), "x")).toBeNull();
  });

  it("returns null when the label itself is absent", () => {
    const item = dom.el("div", { "data-layer-id": "b" });
    item.appendChild(dom.el("input", { type: "checkbox" }));
    expect(updateItemLabel(item, "x")).toBeNull();
  });
});

describe("removeInlineEditInput", () => {
  it("removes the first input from a label", () => {
    const label = dom.el("label");
    const input = dom.el("input", { type: "text" });
    label.appendChild(input);
    label.appendChild(dom.el("span", null, "trailing"));

    const removed = removeInlineEditInput(label as HTMLLabelElement);
    expect(removed).toBe(input);
    expect(label.querySelector("input")).toBeNull();
    // trailing content preserved
    expect(label.textContent).toBe("trailing");
  });

  it("returns null for a null label", () => {
    expect(removeInlineEditInput(null)).toBeNull();
  });

  it("returns null when the label has no input", () => {
    const label = dom.el("label");
    label.appendChild(dom.el("span", null, "text"));
    expect(removeInlineEditInput(label as HTMLLabelElement)).toBeNull();
    expect(label.textContent).toBe("text");
  });

  it("puts the replaced text back, so a no-op commit leaves no blank label", () => {
    // The input takes the label's place, so removing it has to restore the
    // text: a commit that changes nothing (Enter on the default name) never
    // rebuilds the row, and the label would stay empty until something else
    // repainted it.
    const label = dom.el("label", null, "Roads");
    createInlineEditInput({
      label: label as HTMLLabelElement,
      initialValue: "Roads",
      className: "edit",
      ariaLabel: "Rename",
      onCommit: () => {},
      onCancel: () => {},
      isActive: () => true,
    });
    expect(label.textContent).toBe("");

    removeInlineEditInput(label as HTMLLabelElement);

    expect(label.textContent).toBe("Roads");
  });
});

describe("createInlineEditInput", () => {
  it("creates a focused, selected input seeded with the initial value", () => {
    const label = dom.el("label");
    document.body.appendChild(label);
    const input = createInlineEditInput({
      label: label as HTMLLabelElement,
      initialValue: "Start",
      className: "editing",
      ariaLabel: "Rename",
      onCommit: vi.fn(),
      onCancel: vi.fn(),
      isActive: () => true,
    });
    expect(input).toBeInstanceOf(HTMLInputElement);
    expect(input.value).toBe("Start");
    expect(input.className).toContain("editing");
    expect(input.getAttribute("aria-label")).toBe("Rename");
    expect(label.querySelector("input")).toBe(input);
  });

  it("commits a trimmed non-empty value on Enter", () => {
    const label = dom.el("label");
    document.body.appendChild(label);
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    const input = createInlineEditInput({
      label: label as HTMLLabelElement,
      initialValue: "",
      className: "",
      ariaLabel: "",
      onCommit,
      onCancel,
      isActive: () => true,
    });
    input.value = "  Trimmed  ";
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    expect(onCommit).toHaveBeenCalledWith("Trimmed");
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("cancels on Escape without committing", () => {
    const label = dom.el("label");
    document.body.appendChild(label);
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    const input = createInlineEditInput({
      label: label as HTMLLabelElement,
      initialValue: "",
      className: "",
      ariaLabel: "",
      onCommit,
      onCancel,
      isActive: () => true,
    });
    input.value = "abandon";
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    expect(onCancel).toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("shows the cancel path for an empty/whitespace Enter", () => {
    const label = dom.el("label");
    document.body.appendChild(label);
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    const input = createInlineEditInput({
      label: label as HTMLLabelElement,
      initialValue: "",
      className: "",
      ariaLabel: "",
      onCommit,
      onCancel,
      isActive: () => true,
    });
    input.value = "   ";
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    expect(onCancel).toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("commits on blur with the current value", () => {
    const label = dom.el("label");
    document.body.appendChild(label);
    const onCommit = vi.fn();
    const input = createInlineEditInput({
      label: label as HTMLLabelElement,
      initialValue: "",
      className: "",
      ariaLabel: "",
      onCommit,
      onCancel: vi.fn(),
      isActive: () => true,
    });
    input.value = "BlurValue";
    input.dispatchEvent(new Event("blur"));
    expect(onCommit).toHaveBeenCalledWith("BlurValue");
  });

  it("skips blur-commit while isActive returns false (double-commit guard)", () => {
    const label = dom.el("label");
    document.body.appendChild(label);
    const onCommit = vi.fn();
    const input = createInlineEditInput({
      label: label as HTMLLabelElement,
      initialValue: "",
      className: "",
      ariaLabel: "",
      onCommit,
      onCancel: vi.fn(),
      isActive: () => false, // e.g. Enter/Escape already tore the input down
    });
    input.value = "stale";
    input.dispatchEvent(new Event("blur"));
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("commits on blur when isActive returns true", () => {
    const label = dom.el("label");
    document.body.appendChild(label);
    const onCommit = vi.fn();
    const input = createInlineEditInput({
      label: label as HTMLLabelElement,
      initialValue: "",
      className: "",
      ariaLabel: "",
      onCommit,
      onCancel: vi.fn(),
      isActive: () => true,
    });
    input.value = "StillActive";
    input.dispatchEvent(new Event("blur"));
    expect(onCommit).toHaveBeenCalledWith("StillActive");
  });

  it("clears the label text and appends the input", () => {
    const label = dom.el("label");
    label.appendChild(document.createTextNode("Original"));
    document.body.appendChild(label);
    const input = createInlineEditInput({
      label: label as HTMLLabelElement,
      initialValue: "",
      className: "",
      ariaLabel: "",
      onCommit: vi.fn(),
      onCancel: vi.fn(),
      isActive: () => true,
    });
    const labelText = label.textContent;
    expect(labelText).toBe("");
    expect(label.contains(input)).toBe(true);
  });

  it("stops every key from bubbling so arrow keys keep the caret", () => {
    const label = dom.el("label");
    document.body.appendChild(label);
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    const input = createInlineEditInput({
      label: label as HTMLLabelElement,
      initialValue: "SomeName",
      className: "",
      ariaLabel: "",
      onCommit,
      onCancel,
      isActive: () => true,
    });

    // A document-level listener stands in for the InteractionManager; it must
    // NOT receive the ArrowLeft keydown, otherwise it would preventDefault and
    // swallow the caret move.
    const docListener = vi.fn();
    document.addEventListener("keydown", docListener);
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowLeft",
        bubbles: true,
        cancelable: true,
      }),
    );
    document.removeEventListener("keydown", docListener);

    expect(docListener).not.toHaveBeenCalled();
    // Arrow keys must not commit or cancel — only Enter/Escape do.
    expect(onCommit).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
  });
});

describe("setLabelTitle", () => {
  it("is a no-op for a null label", () => {
    // The row rebuild calls this with the label it just looked up, which can be
    // null when the row carries no label element. A null must not throw.
    expect(() => setLabelTitle(null, "Roads")).not.toThrow();
    expect(() => setLabelTitle(null, "")).not.toThrow();
  });

  it("sets the title when a name is given and clears it on an empty name", () => {
    const label = dom.el("label");
    setLabelTitle(label as HTMLLabelElement, "Roads");
    expect(label.title).toBe("Roads");
    setLabelTitle(label as HTMLLabelElement, "");
    expect(label.hasAttribute("title")).toBe(false);
  });
});

describe("createInlineEditInput — repeated open", () => {
  it("keeps the FIRST captured text when opened twice without a remove", () => {
    // A second open must not overwrite the recorded original with the empty
    // string the first open left in the label: the teardown restores that
    // original, so overwriting it would blank the label on cancel.
    const label = dom.el("label", null, "Roads");
    const opts = {
      label: label as HTMLLabelElement,
      initialValue: "Roads",
      className: "edit",
      ariaLabel: "Rename",
      onCommit: vi.fn(),
      onCancel: vi.fn(),
      isActive: () => true,
    };
    createInlineEditInput(opts);
    expect(label.textContent).toBe("");
    // Second open, no intervening removeInlineEditInput.
    createInlineEditInput(opts);

    removeInlineEditInput(label as HTMLLabelElement);
    expect(label.textContent).toBe("Roads");
  });
});

describe("createInlineEditInput — first open on a fresh label (#1282)", () => {
  it("records the original text the first time a label is opened", () => {
    // The guard records the text only on the first open. A fresh label has no
    // WeakMap entry, so the has() branch is false and the original is captured.
    const label = dom.el("label", null, "First");
    const opts = {
      label: label as HTMLLabelElement,
      initialValue: "First",
      className: "edit",
      ariaLabel: "Rename",
      onCommit: vi.fn(),
      onCancel: vi.fn(),
      isActive: () => true,
    };
    createInlineEditInput(opts);
    expect(label.textContent).toBe("");
    removeInlineEditInput(label as HTMLLabelElement);
    expect(label.textContent).toBe("First");
  });

  it("keeps the popup-content overflow rule in the stylesheet source", () => {
    const declarations = popupContentDeclarations();
    expect(declarations).toMatch(/overflow-wrap:\s*anywhere/);
    expect(declarations).toMatch(/word-break:\s*break-word/);
    expect(declarations).toMatch(/max-height:/);
    expect(declarations).toMatch(/overflow-y:\s*auto/);
  });
});
