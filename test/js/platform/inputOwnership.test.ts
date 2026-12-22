import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureInteraction } from "#core/interaction/index.js";
import {
  claimKeys,
  isNativeControl,
  keyOwner,
  nativeConsumesKey,
} from "#platform/inputOwnership.js";

// ─────────────────────────────────────────────────────────────────────────
// The input-ownership gate table.
//
// One table answers "does the focused control consume this key, so foliplus
// must neither act nor preventDefault?" and every call site asks it instead
// of re-deriving the answer. Each row is pinned twice:
//   1. the predicate itself — so editing the table turns the test red;
//   2. real event routing through the document-level dispatcher — so a
//      production change that reclaims a native key fails the gate.
// Events are dispatched on `document`, letting the browser's own routing
// hand the key to the focused control rather than a synthetic target.
// ─────────────────────────────────────────────────────────────────────────

const makeMap = (): any => ({
  foliplus: {},
  on: vi.fn(),
  off: vi.fn(),
  getContainer: vi.fn(() => document.createElement("div")),
});

/** Keys each control family consumes natively. */
const ARROWS = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"] as const;
const EDIT_KEYS = [...ARROWS, "Home", "End", "Enter"] as const;
const STEP_KEYS = [...ARROWS, "Home", "End", "PageUp", "PageDown"] as const;
const SELECT_KEYS = [...ARROWS, "Enter", " "] as const;
const EDITABLE_KEYS = [...ARROWS, "Home", "End", "Enter", "Backspace"] as const;
// Native activation: the browser fires the control's click from Enter (and,
// except for links, Space).
const ACTIVATE_KEYS = ["Enter", " "] as const;
const LINK_KEYS = ["Enter"] as const;
// A color picker is the one STEP-family control that also activates from
// Enter/Space (Chromium fires its click for both, measured on a bare page),
// so it keeps the step keys AND the activation keys.
const PICKER_KEYS = [...STEP_KEYS, "Enter", " "] as const;

type RowClass =
  "edit" | "step" | "toggle" | "select" | "editable" | "activate" | "link" | "picker";

const KEYS_OF: Record<RowClass, readonly string[]> = {
  edit: EDIT_KEYS,
  step: STEP_KEYS,
  toggle: [" "],
  select: SELECT_KEYS,
  editable: EDITABLE_KEYS,
  activate: ACTIVATE_KEYS,
  link: LINK_KEYS,
  picker: PICKER_KEYS,
};

const input = (type: string): HTMLInputElement => {
  const el = document.createElement("input");
  el.type = type;
  return el;
};

/** An ARIA widget: the role, not the tag, is what gives it a native key. */
const roleEl = (role: string): HTMLElement => {
  const el = document.createElement("div");
  el.setAttribute("role", role);
  el.tabIndex = 0;
  return el;
};

const ROWS: { label: string; cls: RowClass; make: () => HTMLElement }[] = [
  ...["text", "search", "email", "url", "tel", "number", "password"].map(type => ({
    label: `input[type=${type}]`,
    cls: "edit" as const,
    make: () => input(type),
  })),
  { label: "textarea", cls: "edit", make: () => document.createElement("textarea") },
  ...["range", "date", "time"].map(type => ({
    label: `input[type=${type}]`,
    cls: "step" as const,
    make: () => input(type),
  })),
  {
    // A color picker natively activates from Enter and Space too, so it is a
    // family of its own rather than a blanket Enter/Space grant to every step
    // control — range/date/time showed no such native click. Its fill/label
    // color inputs live inside a panel row, which is exactly where a stolen
    // activation key toggles the layer behind the form.
    label: "input[type=color]",
    cls: "picker",
    make: () => input("color"),
  },
  {
    // The ARIA equivalent of a range input: a slider primitive's thumb.
    label: 'div[role="slider"]',
    cls: "step",
    make: () => {
      const el = document.createElement("div");
      el.setAttribute("role", "slider");
      el.tabIndex = 0;
      return el;
    },
  },
  ...["checkbox", "radio"].map(type => ({
    label: `input[type=${type}]`,
    cls: "toggle" as const,
    make: () => input(type),
  })),
  {
    label: "select",
    cls: "select",
    make: () => {
      const el = document.createElement("select");
      el.appendChild(document.createElement("option"));
      return el;
    },
  },
  // Native activation controls. The browser turns Enter / Space on these into
  // a click; if foliplus claims the key instead, a panel close button (a real
  // <button>) toggles the layer row behind it — the regression this family
  // exists to pin. Enter and Space are separate families on purpose: a link
  // activates on Enter only, and Space on a focused link still scrolls.
  { label: "button", cls: "activate", make: () => document.createElement("button") },
  ...["button", "submit", "reset", "image", "file"].map(type => ({
    label: `input[type=${type}]`,
    cls: "activate" as const,
    make: () => input(type),
  })),
  {
    label: "summary",
    cls: "activate",
    // jsdom does not treat <summary> as focusable (browsers do), so give it a
    // tabindex for the routing half; classification is tag-based either way.
    make: () => {
      const el = document.createElement("summary");
      el.tabIndex = 0;
      return el;
    },
  },
  {
    label: "a[href]",
    cls: "link",
    make: () => {
      const el = document.createElement("a");
      el.href = "#";
      el.textContent = "link";
      return el;
    },
  },
  { label: 'div[role="button"]', cls: "activate", make: () => roleEl("button") },
  { label: 'div[role="link"]', cls: "link", make: () => roleEl("link") },
  ...["checkbox", "switch", "radio"].map(role => ({
    label: `div[role=${role}]`,
    cls: "toggle" as const,
    make: () => roleEl(role),
  })),
  // Tag beats role, both directions. A real <button role=link> keeps its
  // native Space activation; a real link that claims role=button stays
  // Enter-only, because a native anchor does not activate on Space — the
  // author owns the button keyboard contract there. An input's type likewise
  // wins over the role it is given.
  {
    label: 'button[role="link"]',
    cls: "activate",
    make: () => {
      const el = document.createElement("button");
      el.setAttribute("role", "link");
      return el;
    },
  },
  {
    label: 'a[href][role="button"]',
    cls: "link",
    make: () => {
      const el = document.createElement("a");
      el.href = "#";
      el.setAttribute("role", "button");
      return el;
    },
  },
  {
    label: 'input[type=checkbox][role="switch"]',
    cls: "toggle",
    make: () => {
      const el = input("checkbox");
      el.setAttribute("role", "switch");
      return el;
    },
  },
  {
    label: "[contenteditable]",
    cls: "editable",
    make: () => {
      const el = document.createElement("div");
      el.setAttribute("contenteditable", "true");
      el.tabIndex = 0;
      return el;
    },
  },
];

/** Keys each family does NOT own — foliplus keeps these. */
const NOT_OWNED: Record<RowClass, string[]> = {
  edit: ["PageUp", "PageDown", "Backspace"],
  step: ["Enter", "Backspace"],
  toggle: [...ARROWS, "Home", "End", "Enter"],
  select: ["PageUp", "PageDown", "Backspace"],
  editable: [],
  // Activation controls own no navigation key: the arrows still walk the row
  // list while the close button has focus, exactly as they do on a checkbox.
  activate: [...ARROWS, "Home", "End", "Backspace"],
  // Space is not a link activation key — the page scrolls. foliplus keeps it.
  link: [" ", ...ARROWS, "Home", "End", "Backspace"],
  // A picker owns every key its step family owns plus both activation keys;
  // Backspace is the only one it leaves to foliplus.
  picker: ["Backspace"],
};

describe("nativeConsumesKey — classification edge cases", () => {
  it("a hidden input owns no key", () => {
    // The inert type is not rendered, so it consumes nothing at all.
    expect(nativeConsumesKey(input("hidden"), "ArrowDown")).toBe(false);
    expect(nativeConsumesKey(input("hidden"), "Enter")).toBe(false);
  });

  it("an input type outside the owning-nothing set never owns nothing", () => {
    // Table completeness: a new native control type may not silently become a
    // key foliplus claims. Every type but the known inert one owns at least one
    // navigation/activation key, so none of them classifies as none.
    for (const type of [
      "text",
      "search",
      "number",
      "range",
      "color",
      "date",
      "time",
      "datetime-local",
      "week",
      "month",
      "checkbox",
      "radio",
      // Button-like inputs are inert for *typing* but own their activation
      // keys, so they must never fall into the owning-nothing set.
      "button",
      "submit",
      "reset",
      "image",
      "file",
      "hidden",
      "xyz",
    ]) {
      const ownsNavOrSpace =
        nativeConsumesKey(input(type), "ArrowDown") ||
        nativeConsumesKey(input(type), " ");
      if (type === "hidden") expect(ownsNavOrSpace, type).toBe(false);
      else expect(ownsNavOrSpace, type).toBe(true);
    }
  });

  it("a plain element owns nothing", () => {
    expect(nativeConsumesKey(document.createElement("div"), "ArrowDown")).toBe(false);
  });

  it("an inherited Object.prototype role name is not a widget class", () => {
    // ROLE_CLASSES is a plain object keyed by a DOM role attribute. Inherited
    // names must read as "no role": the unguarded lookup returned a function
    // and the native table then threw on keys.has.
    for (const role of ["constructor", "toString", "__proto__", "valueOf"]) {
      expect(nativeConsumesKey(roleEl(role), "ArrowDown"), role).toBe(false);
    }
  });

  it("an input whose type property is absent is treated as text", () => {
    // The `?? "text"` fallback: an input with no `type` still owns the edit
    // family's navigation keys, so an unrecognized type cannot silently become
    // a key foliplus claims. Overriding on the instance (not the prototype)
    // keeps the override scoped to this one element.
    const el = document.createElement("input");
    const { tagName } = el;
    Object.defineProperty(el, "type", {
      configurable: true,
      get() {
        return undefined;
      },
    });
    Object.defineProperty(el, "tagName", {
      configurable: true,
      get() {
        return tagName;
      },
    });
    expect(nativeConsumesKey(el, "ArrowDown")).toBe(true);
  });
});

describe("nativeConsumesKey — the one table", () => {
  it.each(ROWS)("$label consumes every key in its row", row => {
    const el = row.make();
    for (const key of KEYS_OF[row.cls]) {
      expect(nativeConsumesKey(el, key), `${row.label} / ${key}`).toBe(true);
    }
  });

  it.each(ROWS)("$label does not consume the keys it does not own", row => {
    const el = row.make();
    for (const key of NOT_OWNED[row.cls]) {
      expect(nativeConsumesKey(el, key), `${row.label} / ${key}`).toBe(false);
    }
  });

  it("returns false for a non-control target no matter the key", () => {
    const row = document.createElement("div");
    row.className = "foliplus-layer-item";
    for (const key of ["ArrowDown", " ", "Enter", "a"]) {
      expect(nativeConsumesKey(row, key)).toBe(false);
    }
  });

  it("a contenteditable consumes every key but the owner keys", () => {
    const el = document.createElement("div");
    el.setAttribute("contenteditable", "true");
    for (const key of ["ArrowUp", "Home", "Enter", "Backspace", "a", "z", "Delete"]) {
      expect(nativeConsumesKey(el, key), key).toBe(true);
    }
    expect(nativeConsumesKey(el, "Escape")).toBe(false);
  });

  it("returns false for a null target", () => {
    expect(nativeConsumesKey(null, "ArrowDown")).toBe(false);
  });
});

describe("the Escape whitelist lives in one place", () => {
  it("Escape is never handed to a native control, in any row", () => {
    for (const row of ROWS) {
      const el = row.make();
      if (row.cls !== "editable") {
        expect(nativeConsumesKey(el, "Escape"), row.label).toBe(false);
        continue;
      }
      // A contenteditable consumes every key except the owner keys.
      expect(nativeConsumesKey(el, "Escape")).toBe(false);
    }
  });
});

describe("native activators inside a row — not row shortcuts", () => {
  // The reported regression: Tab to the × in an attributes / style panel's
  // header, press Space or Enter, and the layer checkbox behind the panel
  // toggles instead of the button activating. The style panel's Fill / Label
  // Color inputs are the other native activator living inside a row: Chromium
  // fires their click from the same two keys. LayerControl registers the
  // row-toggle shortcut on the panel container for Space and Enter, so this
  // block reproduces exactly that registration shape.
  let map: any;
  let panel: HTMLElement;
  let toggleRow: ReturnType<typeof vi.fn>;
  let escapePanel: ReturnType<typeof vi.fn>;
  let cleanup: () => void;

  beforeEach(() => {
    map = makeMap();
    panel = document.createElement("div");
    panel.className = "foliplus-panel foliplus-layer-ctrl";
    document.body.appendChild(panel);
    toggleRow = vi.fn();
    escapePanel = vi.fn();
    cleanup = ensureInteraction(map).register("RowToggle", [
      { key: " ", container: panel, handler: toggleRow as (event: Event) => void },
      { key: "Enter", container: panel, handler: toggleRow as (event: Event) => void },
      {
        key: "Escape",
        container: panel,
        handler: escapePanel as (event: Event) => void,
      },
    ]);
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = "";
  });

  /** The real <button> the shared panel header renders for the close ×. */
  const closeButton = (): HTMLButtonElement => {
    const close = document.createElement("button");
    close.type = "button";
    close.className = "foliplus-ctrl-btn foliplus-close-btn";
    panel.appendChild(close);
    close.focus();
    return close;
  };

  /** Let the browser route the key from document, as the reported bug did. */
  const press = (el: HTMLElement, key: string): KeyboardEvent => {
    el.focus();
    const event = new KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
    });
    document.dispatchEvent(event);
    return event;
  };

  it.each([
    ["Space", " "],
    ["Enter", "Enter"],
  ])("%s on the close button keeps its native activation", (_label, key) => {
    const close = closeButton();
    const event = press(close, key);
    // The button needs the key for its own activation: no cancel, no row
    // toggle. Letting it through is the whole fix.
    expect(event.defaultPrevented, key).toBe(false);
    expect(toggleRow, key).not.toHaveBeenCalled();
  });

  it.each([
    ["Space", " "],
    ["Enter", "Enter"],
  ])("%s on a color input keeps its native activation", (_label, key) => {
    // <input type=color> is what the style panel's Fill / Label Color row and
    // the color basemap's fill row render. Classified with the step family it
    // owned arrows/Home/End only, so the row shortcut stole Enter/Space and
    // toggled the layer behind the form instead of opening the picker.
    const picker = document.createElement("input");
    picker.type = "color";
    panel.appendChild(picker);
    const event = press(picker, key);
    expect(event.defaultPrevented, key).toBe(false);
    expect(toggleRow, key).not.toHaveBeenCalled();
  });

  it("Escape on the close button still reaches the panel shortcut", () => {
    const close = closeButton();
    const event = press(close, "Escape");
    expect(event.defaultPrevented).toBe(true);
    expect(escapePanel).toHaveBeenCalledTimes(1);
    expect(toggleRow).not.toHaveBeenCalled();
  });

  it("Space on the row itself still toggles — the guard is not a blanket skip", () => {
    const row = document.createElement("div");
    row.className = "foliplus-layer-item";
    row.tabIndex = 0;
    panel.appendChild(row);
    row.focus();
    const event = new KeyboardEvent("keydown", {
      key: " ",
      bubbles: true,
      cancelable: true,
    });
    document.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(toggleRow).toHaveBeenCalledTimes(1);
  });
});

describe("real-event gates — document-level dispatch", () => {
  let map: any;
  let panel: HTMLElement;
  let handled: ReturnType<typeof vi.fn>;
  let cleanup: () => void;

  /** Every key any row can own — deduped, so each key maps to one shortcut. */
  const KEYS = [
    ...new Set([
      ...EDIT_KEYS,
      ...STEP_KEYS,
      ...SELECT_KEYS,
      " ",
      "Backspace",
      "Escape",
    ]),
  ];

  beforeEach(() => {
    map = makeMap();
    panel = document.createElement("div");
    panel.className = "foliplus-panel";
    document.body.appendChild(panel);
    handled = vi.fn();
    const defs = KEYS.map(key => ({
      key,
      container: panel,
      handler: handled as (event: Event) => void,
    }));
    cleanup = ensureInteraction(map).register("PanelKeys", defs);
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = "";
  });

  /** Focus the control, then let the browser route the key from document. */
  const press = (el: HTMLElement, key: string): KeyboardEvent => {
    el.focus();
    const event = new KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
    });
    document.dispatchEvent(event);
    return event;
  };

  it.each(ROWS)("$label owns its keys — foliplus neither acts nor prevents", row => {
    const control = row.make();
    panel.appendChild(control);
    for (const key of KEYS_OF[row.cls]) {
      const event = press(control, key);
      // The native control keeps the key: no cancel, no foliplus handler.
      expect(event.defaultPrevented, `${row.label} / ${key}`).toBe(false);
      expect(handled, `${row.label} / ${key}`).not.toHaveBeenCalled();
    }
  });

  it.each(ROWS)("$label leaves the keys it does not own to foliplus", row => {
    const control = row.make();
    panel.appendChild(control);
    for (const key of NOT_OWNED[row.cls]) {
      const event = press(control, key);
      expect(event.defaultPrevented, `${row.label} / ${key}`).toBe(true);
      expect(handled, `${row.label} / ${key}`).toHaveBeenCalledTimes(1);
      handled.mockClear();
    }
  });

  it("Escape reaches foliplus from every control family and may be cancelled", () => {
    for (const row of ROWS) {
      const control = row.make();
      panel.appendChild(control);
      const event = press(control, "Escape");
      expect(event.defaultPrevented, row.label).toBe(true);
      expect(handled, row.label).toHaveBeenCalledTimes(1);
      handled.mockClear();
    }
  });
});

describe("real-event gates — the element-bound path is gated too", () => {
  let map: any;

  beforeEach(() => {
    map = makeMap();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("a binding on a container defers to a native control it now holds", () => {
    // The binding sits on a panel div, not on the slider — the slider moved
    // in later, so the container binding must not swallow its arrow keys.
    const host = document.createElement("div");
    document.body.appendChild(host);
    const slider = input("range");
    host.appendChild(slider);

    const handler = vi.fn();
    const cleanup = ensureInteraction(map).register("Bypass", [
      { key: "ArrowDown", element: host, handler },
    ]);
    slider.focus();
    const event = new KeyboardEvent("keydown", {
      key: "ArrowDown",
      bubbles: true,
      cancelable: true,
    });
    slider.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
    expect(handler).not.toHaveBeenCalled();
    cleanup();
  });

  it("a binding on a checkbox-less row div keeps Space when a row is focused", () => {
    // Same bypass, control that does NOT own the key: the claim still fires.
    const host = document.createElement("div");
    document.body.appendChild(host);
    const row = document.createElement("div");
    row.className = "foliplus-layer-item";
    host.appendChild(row);

    const handler = vi.fn();
    const cleanup = ensureInteraction(map).register("BypassRow", [
      { key: " ", element: host, handler },
    ]);
    row.focus({ preventScroll: true } as FocusOptions);
    const event = new KeyboardEvent("keydown", {
      key: " ",
      bubbles: true,
      cancelable: true,
    });
    row.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(handler).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it("a binding on the focused control itself is an explicit claim", () => {
    // The caller bound to this exact element, which is what `element:` means:
    // an opt-in that overrides the native consumer. Combobox navigation
    // (arrows move the selection, not the caret) rides on this.
    const slider = input("range");
    document.body.appendChild(slider);

    const handler = vi.fn();
    const cleanup = ensureInteraction(map).register("Claim", [
      { key: "ArrowDown", element: slider, handler },
    ]);
    slider.focus();
    const event = new KeyboardEvent("keydown", {
      key: "ArrowDown",
      bubbles: true,
      cancelable: true,
    });
    slider.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(handler).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it("Escape still reaches an element-bound claim from a text input", () => {
    const field = input("text");
    document.body.appendChild(field);
    const handler = vi.fn();
    const cleanup = ensureInteraction(map).register("ClaimEsc", [
      { key: "Escape", element: field, handler },
    ]);
    field.focus();
    const event = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    field.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(handler).toHaveBeenCalledTimes(1);
    cleanup();
  });
});

describe("keyOwner", () => {
  it("reads document.activeElement directly", () => {
    const field = input("text");
    document.body.appendChild(field);
    field.focus();
    // target on the event is unrelated — activeElement wins regardless.
    expect(keyOwner({ target: document.body })).toBe(field);
    document.body.innerHTML = "";
  });

  it("falls back to event.target when activeElement is not an Element", () => {
    // activeElement is normally `body` in jsdom; force a non-Element so the
    // fallback branch is exercised.
    Object.defineProperty(document, "activeElement", {
      value: null,
      configurable: true,
      writable: true,
    });
    const field = input("text");
    expect(keyOwner({ target: field })).toBe(field);
    expect(keyOwner({ target: "not an element" })).toBeNull();
    expect(keyOwner({})).toBeNull();
    // Restore the real accessor.
    Object.defineProperty(document, "activeElement", {
      configurable: true,
      get() {
        return document.body;
      },
    });
  });
});

describe("isNativeControl", () => {
  it("returns false for null", () => {
    expect(isNativeControl(null)).toBe(false);
  });

  it("returns true for every pointer-control tag", () => {
    for (const tag of ["button", "input", "select", "textarea"]) {
      expect(isNativeControl(document.createElement(tag)), tag).toBe(true);
    }
  });

  it('returns true for a role="slider" thumb', () => {
    const el = document.createElement("div");
    el.setAttribute("role", "slider");
    expect(isNativeControl(el)).toBe(true);
  });

  it("returns true for a contenteditable element", () => {
    const el = document.createElement("div");
    el.setAttribute("contenteditable", "true");
    expect(isNativeControl(el)).toBe(true);
  });

  it("returns false for a plain non-control element", () => {
    expect(isNativeControl(document.createElement("div"))).toBe(false);
  });
});
describe("combobox trigger — the migrated select owns the select's keys", () => {
  // The regression this guards: every panel select became a
  // <button aria-haspopup="listbox"> trigger. A <button> is classified
  // "activate" (Enter/Space only), so ArrowLeft/ArrowRight on a focused
  // trigger fell through to LayerControl's container shortcut — pressing an
  // arrow on the select toggled a layer's visibility.
  let map: any;
  let panel: HTMLElement;
  let toggleRow: ReturnType<typeof vi.fn>;
  let cleanup: () => void;

  const ARROWS = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];

  beforeEach(() => {
    map = makeMap();
    panel = document.createElement("div");
    panel.className = "foliplus-panel foliplus-layer-ctrl";
    document.body.appendChild(panel);
    toggleRow = vi.fn();
    cleanup = ensureInteraction(map).register(
      "RowArrows",
      ARROWS.map(key => ({
        key,
        container: panel,
        handler: toggleRow as (event: Event) => void,
      })),
    );
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = "";
  });

  const trigger = (): HTMLButtonElement => {
    const el = document.createElement("button");
    el.type = "button";
    el.className = "foliplus-form-select foliplus-dropdown-trigger";
    el.setAttribute("aria-haspopup", "listbox");
    el.setAttribute("aria-expanded", "false");
    panel.appendChild(el);
    return el;
  };

  const press = (el: HTMLElement, key: string): KeyboardEvent => {
    el.focus();
    const event = new KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
    });
    document.dispatchEvent(event);
    return event;
  };

  it("owns the select family's keys, not a plain button's", () => {
    const el = trigger();
    for (const key of [...ARROWS, "Enter", " "]) {
      expect(nativeConsumesKey(el, key), key).toBe(true);
    }
    // Escape stays foliplus-owned whatever the control is.
    expect(nativeConsumesKey(el, "Escape")).toBe(false);
  });

  it.each(ARROWS)("%s on the trigger never reaches the row shortcut", key => {
    const el = trigger();
    const event = press(el, key);
    expect(event.defaultPrevented, key).toBe(false);
    expect(toggleRow, key).not.toHaveBeenCalled();
  });

  it("a plain button in the same panel still activates natively only", () => {
    const plain = document.createElement("button");
    plain.type = "button";
    panel.appendChild(plain);
    expect(nativeConsumesKey(plain, "ArrowLeft")).toBe(false);
    expect(nativeConsumesKey(plain, "Enter")).toBe(true);
  });

  it("the popup's option rows are not triggers", () => {
    const option = document.createElement("button");
    option.type = "button";
    option.setAttribute("role", "option");
    panel.appendChild(option);
    // role=option has no row in the ARIA table: it activates, it does not own
    // the arrows — the open list's own handler claims those and stops them.
    expect(nativeConsumesKey(option, "Enter")).toBe(true);
    expect(nativeConsumesKey(option, "ArrowLeft")).toBe(false);
  });
});
describe("claimKeys — a floating surface owns the keys it claimed", () => {
  let root: HTMLElement;
  let cell: HTMLButtonElement;

  beforeEach(() => {
    root = document.createElement("div");
    root.className = "foliplus-icon-grid";
    cell = document.createElement("button");
    cell.type = "button";
    cell.setAttribute("role", "gridcell");
    root.appendChild(cell);
    document.body.appendChild(root);
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("a claimed surface consumes the surface keys for a descendant press", () => {
    const release = claimKeys(root);
    // A grid cell is a <button> ("activate": Enter/Space only) — the arrows
    // would fall through to the layer row. The claim answers them as owned.
    for (const key of [
      "ArrowUp",
      "ArrowDown",
      "ArrowLeft",
      "ArrowRight",
      "Home",
      "End",
      "Enter",
      " ",
    ]) {
      expect(nativeConsumesKey(cell, key), key).toBe(true);
    }
    // Escape stays foliplus-owned no matter the claim.
    expect(nativeConsumesKey(cell, "Escape")).toBe(false);
    release();
  });

  it("release returns the keys to the native table", () => {
    const release = claimKeys(root);
    expect(nativeConsumesKey(cell, "ArrowRight")).toBe(true);
    release();
    // After release the cell is a plain button again: arrows fall through.
    expect(nativeConsumesKey(cell, "ArrowRight")).toBe(false);
    expect(nativeConsumesKey(cell, "Enter")).toBe(true);
  });

  it("a press outside the claimed surface is unaffected", () => {
    const outside = document.createElement("div");
    document.body.appendChild(outside);
    const release = claimKeys(root);
    expect(nativeConsumesKey(outside, "ArrowRight")).toBe(false);
    release();
  });

  it("a claim root with a non-descendant owner does not leak to siblings", () => {
    const sibling = document.createElement("button");
    sibling.type = "button";
    root.appendChild(sibling);
    const release = claimKeys(root);
    // Both descendants are inside the root → both owned.
    expect(nativeConsumesKey(sibling, "ArrowDown")).toBe(true);
    release();
    expect(nativeConsumesKey(sibling, "ArrowDown")).toBe(false);
  });

  it("release is idempotent", () => {
    const release = claimKeys(root);
    release();
    release();
    expect(nativeConsumesKey(cell, "ArrowRight")).toBe(false);
  });

  it("custom key sets are honoured and released", () => {
    const release = claimKeys(root, new Set(["PageDown"]));
    expect(nativeConsumesKey(cell, "PageDown")).toBe(true);
    expect(nativeConsumesKey(cell, "ArrowRight")).toBe(false);
    release();
    expect(nativeConsumesKey(cell, "PageDown")).toBe(false);
  });

  it("a second claim on the same root merges its key set", () => {
    const first = claimKeys(root, new Set(["ArrowRight"]));
    const second = claimKeys(root, new Set(["PageDown"]));
    expect(nativeConsumesKey(cell, "ArrowRight")).toBe(true);
    expect(nativeConsumesKey(cell, "PageDown")).toBe(true);
    // Releasing the first leaves the second's keys claimed.
    first();
    expect(nativeConsumesKey(cell, "ArrowRight")).toBe(false);
    expect(nativeConsumesKey(cell, "PageDown")).toBe(true);
    second();
    expect(nativeConsumesKey(cell, "PageDown")).toBe(false);
  });

  it("the gate walks a non-HTMLElement ancestor without throwing", () => {
    // A claim root may be reached through an SVG ancestor (the walk uses
    // parentElement, which an SVG <g> is not an HTMLElement for).
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "g");
    const inner = document.createElement("button");
    inner.type = "button";
    svg.appendChild(inner);
    root.appendChild(svg);
    const release = claimKeys(root);
    expect(nativeConsumesKey(inner, "ArrowRight")).toBe(true);
    // Release from the non-HTMLElement path too.
    release();
    expect(nativeConsumesKey(inner, "ArrowRight")).toBe(false);
  });

  it("release-then-reclaim starts a fresh claim", () => {
    const first = claimKeys(root);
    first();
    // After release the WeakMap entry is gone; a new claim must rebuild it.
    const second = claimKeys(root, new Set(["PageDown"]));
    expect(nativeConsumesKey(cell, "PageDown")).toBe(true);
    expect(nativeConsumesKey(cell, "ArrowRight")).toBe(false);
    second();
    expect(nativeConsumesKey(cell, "PageDown")).toBe(false);
  });

  it("the gate returns false for a null owner", () => {
    expect(nativeConsumesKey(null, "ArrowRight")).toBe(false);
  });

  it("a second release after the first emptied the claim is a no-op (early return)", () => {
    const first = claimKeys(root);
    const second = claimKeys(root);
    // Release the first: it removes every shared key and deletes the entry.
    first();
    expect(nativeConsumesKey(cell, "ArrowRight")).toBe(false);
    // The second release runs against a deleted entry: current is undefined
    // and the release returns without touching anything. No throw, no leak.
    second();
    expect(nativeConsumesKey(cell, "ArrowRight")).toBe(false);
  });
});
