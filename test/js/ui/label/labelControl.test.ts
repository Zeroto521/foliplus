// ui/label/labelControl.ts — the shared label-control renderer that the heatmap
// panel and LayerControl's style drawer both build from. These tests pin its
// contract: which rows a declaration renders, how changes dispatch, how the
// refresh mirrors a remote write, and where its vocabulary resolves from.
import { asInvalidInput } from "#test/fixture.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTranslator } from "#platform/locale.js";
import type { LocaleTables } from "#platform/type.js";
import { renderLabelControls } from "#ui/index.js";

const STUB_OVERLAY = {
  register: () => () => {},
  id: "test.format",
  rank: 860,
};

interface Values {
  labelShow?: boolean;
  labelColor?: string;
  labelSize?: number;
  labelFormat?: string;
  labelCollide?: boolean;
}

/** The provider keys the component publishes — the renderer's capability set. */
type Available = Set<string>;

const fire = (el: HTMLElement, type: string): void => {
  el.dispatchEvent(new Event(type, { bubbles: true }));
};

const ALL_KEYS = (): Available =>
  new Set(["labelShow", "labelColor", "labelSize", "labelFormat", "labelCollide"]);

/** Render the controls into the document; the value reader and the apply
 *  callback stay mutable so a test can play a remote write or a teardown. */
const render = (
  init: {
    values?: Values;
    available?: Available;
    translate?: (key: string) => string;
  } = {},
) => {
  let values: Values | undefined = init.values ?? {};
  // A passed set is the exact declaration — that is what the "renders only the
  // declared rows" cases exercise; omitting it means the full vocabulary.
  const available = init.available ? new Set(init.available) : ALL_KEYS();
  const apply = vi.fn();
  const result = renderLabelControls({
    values: () => values,
    available,
    apply,
    translate: init.translate ?? ((key: string) => key),
    overlay: STUB_OVERLAY,
  });
  document.body.appendChild(result.root);
  return {
    ...result,
    apply,
    setValues: (next: Values | undefined) => {
      values = next;
    },
  };
};

const bodyOf = (root: HTMLElement): HTMLElement =>
  root.querySelector(".foliplus-style-body") as HTMLElement;

const inRoot = <T extends Element>(root: HTMLElement, sel: string): T =>
  root.querySelector(sel) as T;

const rowLabels = (root: HTMLElement): string[] =>
  [...root.querySelectorAll(".foliplus-form-label")].map(n => n.textContent ?? "");

afterEach(() => {
  document.body.innerHTML = "";
  delete (window.foliplus as { localeTables?: unknown }).localeTables;
  vi.restoreAllMocks();
});

describe("renderLabelControls — which rows render", () => {
  it("renders the whole vocabulary when every provider key is declared", () => {
    const { root } = render({ values: { labelShow: true, labelCollide: true } });

    expect(inRoot(root, ".foliplus-style-toggle-input")).not.toBeNull();
    expect(inRoot(root, ".foliplus-style-label-color-input")).not.toBeNull();
    expect(inRoot(root, ".foliplus-style-label-size-input")).not.toBeNull();
    expect(inRoot(root, ".foliplus-style-format-select")).not.toBeNull();
    expect(inRoot(root, ".foliplus-style-collide-input")).not.toBeNull();
  });

  it("renders only the rows whose provider key the component declared", () => {
    // The heatmap panel delegates no collide, so that row must not appear.
    const { root } = render({
      values: { labelShow: true },
      available: new Set(["labelShow", "labelFormat"]),
    });

    expect(inRoot(root, ".foliplus-style-toggle-input")).not.toBeNull();
    expect(inRoot(root, ".foliplus-style-format-select")).not.toBeNull();
    expect(inRoot(root, ".foliplus-style-label-color-input")).toBeNull();
    expect(inRoot(root, ".foliplus-style-label-size-input")).toBeNull();
    expect(inRoot(root, ".foliplus-style-collide-input")).toBeNull();
  });

  it("renders the size slot alone when only the size key is declared", () => {
    const { root } = render({ available: new Set(["labelShow", "labelSize"]) });

    expect(inRoot(root, ".foliplus-style-label-color-input")).toBeNull();
    expect(inRoot(root, ".foliplus-style-label-size-input")).not.toBeNull();
  });
});

describe("renderLabelControls — body collapse", () => {
  it("hides the body when labels are off and reveals it on flip", () => {
    const { root, apply } = render({ values: { labelShow: false } });
    const toggle = inRoot<HTMLInputElement>(root, ".foliplus-style-toggle-input");
    expect(bodyOf(root).classList.contains("foliplus-hidden")).toBe(true);

    toggle.checked = true;
    fire(toggle, "change");

    expect(bodyOf(root).classList.contains("foliplus-hidden")).toBe(false);
    expect(apply).toHaveBeenCalledWith({ isShown: true });
  });

  it("collapses again when the toggle goes back off", () => {
    const { root } = render({ values: { labelShow: true } });
    const toggle = inRoot<HTMLInputElement>(root, ".foliplus-style-toggle-input");

    toggle.checked = false;
    fire(toggle, "change");

    expect(bodyOf(root).classList.contains("foliplus-hidden")).toBe(true);
  });
});

describe("renderLabelControls — change dispatch", () => {
  it("dispatches the format select and the collide switch as one patch each", () => {
    const { root, apply } = render({
      values: { labelShow: true, labelCollide: true },
    });

    const format = inRoot<HTMLSelectElement>(root, ".foliplus-style-format-select");
    format.value = "comma";
    fire(format, "change");
    expect(apply).toHaveBeenCalledWith({ format: "comma" });

    const collide = inRoot<HTMLInputElement>(root, ".foliplus-style-collide-input");
    collide.checked = false;
    fire(collide, "change");
    expect(apply).toHaveBeenCalledWith({ isCollisionAvoided: false });
  });

  it("binds color and size live and clamps the size on commit", () => {
    const { root, apply } = render({ values: { labelShow: true, labelSize: 11 } });

    const color = inRoot<HTMLInputElement>(root, ".foliplus-style-label-color-input");
    color.value = "#00ff00";
    fire(color, "input");
    expect(apply).toHaveBeenCalledWith({ color: "#00ff00" });

    const size = inRoot<HTMLInputElement>(root, ".foliplus-style-label-size-input");
    size.value = "18";
    fire(size, "input");
    expect(apply).toHaveBeenCalledWith({ size: 18 });

    // Out of range is left alone on input and rewritten to the bound on commit.
    size.value = "99";
    fire(size, "input");
    expect(apply).toHaveBeenCalledTimes(2);
    fire(size, "change");
    expect(size.value).toBe("32");
    expect(apply).toHaveBeenLastCalledWith({ size: 32 });
  });

  it("leaves an unrecognised change alone so a panel-level handler still sees it", () => {
    const { root } = render({ values: { labelShow: true } });
    const stray = document.createElement("input");
    root.appendChild(stray);
    const event = new Event("change", { bubbles: true, cancelable: true });
    const stop = vi.fn();
    Object.defineProperty(event, "stopPropagation", { value: stop });
    stray.dispatchEvent(event);

    expect(stop).not.toHaveBeenCalled();
  });
});

describe("renderLabelControls — refresh", () => {
  it("mirrors a remote write into every control", () => {
    const { root, setValues, refresh } = render({
      values: {
        labelShow: false,
        labelCollide: true,
        labelFormat: "auto",
        labelColor: "#111111",
        labelSize: 11,
      },
    });

    setValues({
      labelShow: true,
      labelCollide: false,
      labelFormat: "percent",
      labelColor: "#00ff00",
      labelSize: 20,
    });
    refresh();

    expect(inRoot<HTMLInputElement>(root, ".foliplus-style-toggle-input").checked).toBe(
      true,
    );
    expect(bodyOf(root).classList.contains("foliplus-hidden")).toBe(false);
    expect(inRoot<HTMLSelectElement>(root, ".foliplus-style-format-select").value).toBe(
      "percent",
    );
    expect(
      inRoot<HTMLInputElement>(root, ".foliplus-style-collide-input").checked,
    ).toBe(false);
    expect(
      inRoot<HTMLInputElement>(root, ".foliplus-style-label-color-input").value,
    ).toBe("#00ff00");
    expect(
      inRoot<HTMLInputElement>(root, ".foliplus-style-label-size-input").value,
    ).toBe("20");
  });

  it("bails when the provider publishes nothing, leaving the controls as-is", () => {
    const { root, setValues, refresh } = render({ values: { labelShow: true } });
    const toggle = inRoot<HTMLInputElement>(root, ".foliplus-style-toggle-input");
    expect(toggle.checked).toBe(true);

    setValues(undefined);
    refresh();

    // A provider that gates on readiness must not reset the panel to defaults.
    expect(toggle.checked).toBe(true);
  });

  it("skips the control the user is editing", () => {
    const { root, setValues, refresh } = render({
      values: { labelShow: true, labelFormat: "auto" },
    });
    // The select is bridged into the shared dropdown: the hidden native select
    // cannot take focus, so the trigger is where the user "is" while picking.
    const trigger = inRoot<HTMLButtonElement>(root, ".foliplus-dropdown-trigger");
    trigger.focus();

    setValues({ labelShow: true, labelFormat: "percent" });
    refresh();

    expect(document.activeElement).toBe(trigger);
    expect(inRoot<HTMLSelectElement>(root, ".foliplus-style-format-select").value).toBe(
      "auto",
    );
  });
});

describe("renderLabelControls — shared vocabulary", () => {
  it("resolves foliplus.label* from the common table, not a component table", () => {
    // The regression this guards: the renderer was fed a component-scoped
    // translator, so its "style_label_*" keys missed the heatmap's table and
    // the panel rendered raw keys. The vocabulary is now component-agnostic and
    // lives in the common table, resolved through an unscoped translator.
    window.foliplus.localeTables = {
      en: {
        "foliplus.label": "Labels!",
        "foliplus.label_style": "Appearance",
        "foliplus.label_format": "Format",
        "foliplus.label_format_auto": "Auto!",
        "foliplus.label_collide": "Collide",
        "foliplus.label_tooltip": "Toggle labels",
      },
    };
    const { root } = render({
      values: { labelShow: true, labelCollide: true },
      translate: createTranslator({
        name: "AnyControl",
        localeCode: "en",
        localeTables: asInvalidInput<LocaleTables | undefined>(null),
      }),
    });

    expect(rowLabels(root)).toEqual(["Labels!", "Appearance", "Format", "Collide"]);
    expect(
      root.querySelector(".foliplus-style-format-select option")?.textContent,
    ).toBe("Auto!");
    expect(
      inRoot(root, ".foliplus-style-toggle-input").getAttribute("aria-label"),
    ).toBe("Toggle labels");
  });
});
