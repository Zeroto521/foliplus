// Completeness + isolation gates: the shared fixture must cover the failure
// modes that two prior incidents (a missing `bindPopup` on marker mocks, a
// missing state field on LayerUI) exposed, and the global beforeEach(resetState) must keep
// localStorage clean across tests. Every field on `LayerUI` and every
// constructor on `window.L` that production code touches is exercised here so
// a new field landing in production code produces a loud test failure instead
// of a silent crash a dozen tests downstream.
import { configFactoryFor, makeLayerUIMock, restoreNativeFetch } from "./fixture.js";
import { describe, expect, it, vi } from "vitest";
import { LayerIntentStore } from "#control/LayerControl/domain/index.js";

// LayerUI keeps its fields private, so the completeness gate reads the mock
// through this explicit view instead of a `Record<string, unknown>` cast,
// which would leave every nested access `unknown`.
type UiView = {
  listPanel: {
    foldedRoles: Record<string, boolean>;
    lastDragHintAt: number;
    dragEntry: unknown;
    activeIdx: unknown;
    listCursor: unknown;
  };
  overlayPanel: {
    activeRenameId: unknown;
    stylePanelLayerId: unknown;
  };
  focusController: {
    focusRect: unknown;
    focusingLayerId: unknown;
    focusedPaneRestores: unknown[];
  };
  intentStore: LayerIntentStore;
  authorDefaults: Map<string, boolean>;
  getAuthorVisible: (id: string) => boolean | undefined;
  hasAuthorVisible: (id: string) => boolean;
  setAuthorVisible: (id: string, visible: boolean) => void;
  currentColor: string;
};

describe("window.L marker mock", () => {
  it("every marker instance exposes bindPopup (the missing-bindPopup incident)", () => {
    const marker = window.L.marker!();
    expect(typeof marker.bindPopup).toBe("function");
    expect(typeof marker.openPopup).toBe("function");
    expect(typeof marker.addTo).toBe("function");
    expect(typeof marker.on).toBe("function");
  });
});

describe("makeLayerUIMock — LayerUI field completeness", () => {
  it("covers every field the LayerUI constructor initialises", () => {
    const ui = makeLayerUIMock() as unknown as UiView;
    // Records (per-role user fold opinion)
    expect(typeof ui.listPanel.foldedRoles).toBe("object");
    expect(ui.listPanel.foldedRoles).not.toBeInstanceOf(Array);
    // Intent store (values + provenance axes)
    expect(ui.intentStore).toBeInstanceOf(LayerIntentStore);
    expect(ui.intentStore.dumpIntents()).toEqual({});
    expect(ui.intentStore.dumpProvenance()).toEqual({});
    // Maps
    expect(ui.authorDefaults).toBeInstanceOf(Map);
    expect(ui.authorDefaults.size).toBe(0);
    // Author-default view: the registry declaration is the source, the map
    // only records what the panel observed or overrode.
    expect(ui.getAuthorVisible("missing")).toBeUndefined();
    expect(ui.hasAuthorVisible("missing")).toBe(false);
    ui.setAuthorVisible("missing", false);
    expect(ui.getAuthorVisible("missing")).toBe(false);
    expect(ui.hasAuthorVisible("missing")).toBe(true);
    // Primitives with sensible defaults
    expect(ui.currentColor).toBe("#cccccc");
    expect(ui.listPanel.lastDragHintAt).toBe(0);
    // Null pointers
    expect(ui.overlayPanel.activeRenameId).toBeNull();
    expect(ui.listPanel.dragEntry).toBeNull();
    expect(ui.listPanel.activeIdx).toBeNull();
    expect(ui.listPanel.listCursor).toBeNull();
    expect(ui.focusController.focusRect).toBeNull();
    expect(ui.focusController.focusingLayerId).toBeNull();
    expect(ui.overlayPanel.stylePanelLayerId).toBeNull();
    // Arrays
    expect(ui.focusController.focusedPaneRestores).toEqual([]);
    // m getter alias for manager
    (ui as unknown as { manager: { foo: number } }).manager = { foo: 1 };
    expect((ui as unknown as { m: { foo: number } }).m.foo).toBe(1);
  });
});

describe("test isolation — localStorage does not leak across tests", () => {
  it("test A writes a value to localStorage", () => {
    window.localStorage.setItem("isol-test-key", "leaked-from-A");
  });

  it("test B sees no residue from test A (global beforeEach cleared it)", () => {
    expect(window.localStorage.getItem("isol-test-key")).toBeNull();
  });
});

describe("test isolation — fetch does not leak across tests", () => {
  it("test A replaces fetch with a mock", () => {
    globalThis.fetch = vi.fn() as unknown as typeof fetch;
    expect(vi.isMockFunction(globalThis.fetch)).toBe(true);
  });

  it("test B sees the native fetch restored by setup afterEach", () => {
    expect(vi.isMockFunction(globalThis.fetch)).toBe(false);
  });
});

describe("restoreNativeFetch — canonical fetch survives a mock", () => {
  it("captures the native fetch once and restores it after a mock", () => {
    const native = vi.fn();
    const target = { fetch: native } as unknown as { fetch: typeof fetch };
    restoreNativeFetch(target);
    target.fetch = vi.fn() as unknown as typeof fetch;
    restoreNativeFetch(target);
    expect(target.fetch).toBe(native);
  });

  it("keeps an undefined native fetch instead of capturing a later mock", () => {
    const target = { fetch: undefined } as unknown as { fetch: typeof fetch };
    restoreNativeFetch(target);
    target.fetch = vi.fn() as unknown as typeof fetch;
    restoreNativeFetch(target);
    expect(target.fetch).toBeUndefined();
  });
});

describe("configFactoryFor", () => {
  it("layers schema defaults, suite defaults and overrides in that order", () => {
    const make = configFactoryFor("TestControl", { position: "bottomleft", zoom: 3 });
    const config = make({ zoom: 5 });
    expect(config.name).toBe("TestControl");
    expect(config.position).toBe("bottomleft"); // the suite default
    expect(config.zoom).toBe(5); // the caller's override wins
  });
});
