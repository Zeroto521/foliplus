import { asDouble, configFactoryFor } from "#test/fixture.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createControlEnv, defineControl } from "#core/lifecycle/index.js";
import { registerHintIcon } from "#core/overlay/index.js";

// createControlEnv registers the hint icon via #core/overlay/index.js — stub it so the
// factory under test stays focused on the shell it builds.
vi.mock("#core/overlay/index.js", () => ({
  registerHintIcon: vi.fn(),
  ensureHint: vi.fn(() => ({ set: vi.fn(), clear: vi.fn(), registerIcon: vi.fn() })),
}));

/** The one CONFIG factory, narrowed to this control's name. */
const makeConfig = configFactoryFor("TestControl");

beforeEach(() => {
  vi.mocked(registerHintIcon).mockClear();
  vi.stubGlobal("foliplus", {
    hint: { set: vi.fn(), clear: vi.fn(), registerIcon: vi.fn() },
  });
});

describe("defineControl — bare shell", () => {
  it("returns a constructable class named after config.name", () => {
    const Ctrl = defineControl({ config: makeConfig() });
    const ctrl = new Ctrl();
    expect(ctrl.constructor.name).toBe("TestControl");
    expect(ctrl.config.name).toBe("TestControl");
    expect(typeof ctrl.translate).toBe("function");
    expect(typeof ctrl._).toBe("function");
    expect(typeof ctrl.log.msg).toBe("function");
    expect(typeof ctrl.log.warn).toBe("function");
  });

  it("omits manager/mgr when createManager is not provided", () => {
    // Fullscreen / Scale / Locate / Search keep state on the instance.
    const Ctrl = defineControl({ config: makeConfig() });
    const ctrl = new Ctrl() as InstanceType<typeof Ctrl> & {
      manager?: unknown;
      mgr?: { id: string };
      greet?: () => string;
      buildDom?: () => string;
    };
    expect(ctrl.manager).toBeUndefined();
    expect(ctrl.mgr).toBeUndefined();
  });

  it("refuses the reserved owner root without the internal authority", () => {
    const Ctrl = defineControl({
      config: makeConfig(),
      ownerNamespace: "foliplus.evil",
    });
    const ctrl = new Ctrl();
    // Leaflet's `Control.addTo` sets the control's own `_map`; arrange it
    // directly so `onAdd()` runs — the reserved-root refusal is what this pins.
    ctrl._map = { on: vi.fn(), off: vi.fn() };
    expect(() => ctrl.onAdd()).toThrow(/\[ControlIdentity\].*reserved/);
  });
});

describe("defineControl — optional spec arms", () => {
  it("checks expected identity before setup and still initializes on mismatch", () => {
    const order: string[] = [];
    const onError = vi.fn(() => order.push("compatibility"));
    vi.stubGlobal("foliplus", {
      version: "1.0.0",
      runtimeFingerprint: "aaaaaaaaaaaa",
      onError,
      hint: { set: vi.fn(), clear: vi.fn(), registerIcon: vi.fn() },
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const setup = vi.fn(() => order.push("setup"));
    defineControl({
      config: makeConfig(),
      expectedIdentity: { version: "2.0.0", schema: "bbbbbbbbbbbb" },
      setup,
    });
    expect(order).toEqual(["compatibility", "setup"]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith("component", expect.any(Error));
    warn.mockRestore();
  });

  it("does not check compatibility when expected identity is omitted", () => {
    vi.stubGlobal("foliplus", {
      version: "1.0.0",
      runtimeFingerprint: "aaaaaaaaaaaa",
      onError: vi.fn(),
      hint: { set: vi.fn(), clear: vi.fn(), registerIcon: vi.fn() },
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    defineControl({ config: makeConfig() });
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("calls setup once with the env", () => {
    const setup = vi.fn();
    defineControl({ config: makeConfig(), setup });
    expect(setup).toHaveBeenCalledTimes(1);
    const env = setup.mock.calls[0][0] as { config: ComponentConfig };
    expect(env.config.name).toBe("TestControl");
  });

  it("manager starts null and mgr lazily creates exactly once", () => {
    const createManager = vi.fn(() => ({ id: "mgr" }));
    const Ctrl = defineControl({ config: makeConfig(), createManager });
    const ctrl = new Ctrl() as InstanceType<typeof Ctrl> & {
      manager?: unknown;
      mgr?: { id: string };
      greet?: () => string;
      buildDom?: () => string;
    };
    expect(ctrl.manager).toBeNull();
    const m1 = ctrl.mgr;
    expect(createManager).toHaveBeenCalledTimes(1);
    expect(m1).toEqual({ id: "mgr" });
    // Re-read returns the cached instance, no second factory call.
    expect(ctrl.mgr).toBe(m1);
    expect(createManager).toHaveBeenCalledTimes(1);
  });

  it("buildDom proxies the spec fn with the instance as this", () => {
    const buildDom = vi.fn(function (this: { config: ComponentConfig }) {
      return this.config.name;
    });
    const Ctrl = defineControl({ config: makeConfig(), buildDom });
    const ctrl = new Ctrl() as InstanceType<typeof Ctrl> & {
      manager?: unknown;
      mgr?: { id: string };
      greet?: () => string;
      buildDom?: () => string;
    };
    expect(ctrl.buildDom!()).toBe("TestControl");
    expect(buildDom).toHaveBeenCalledTimes(1);
  });

  it("destroy runs the hook and nulls manager when createManager was given", () => {
    const destroy = vi.fn();
    const Ctrl = defineControl({
      config: makeConfig(),
      createManager: () => ({ id: "mgr" }),
      destroy,
    });
    const ctrl = new Ctrl() as InstanceType<typeof Ctrl> & {
      manager?: unknown;
      mgr?: { id: string };
      greet?: () => string;
      buildDom?: () => string;
    };
    void ctrl.mgr; // materialize the manager
    ctrl.destroy();
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(ctrl.manager).toBeNull();
  });

  it("destroy runs the hook and leaves the instance untouched without createManager", () => {
    const destroy = vi.fn();
    const Ctrl = defineControl({ config: makeConfig(), destroy });
    const ctrl = new Ctrl() as InstanceType<typeof Ctrl> & {
      manager?: unknown;
      mgr?: { id: string };
      greet?: () => string;
      buildDom?: () => string;
    };
    ctrl.destroy();
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it("nulls the manager on destroy even when the spec omits a destroy hook", () => {
    // The factory's manager contract: createManager-only specs must still get
    // a destroy that nulls manager, so re-add rebuilds a fresh manager.
    const createManager = vi.fn(() => ({ id: "mgr" }));
    const Ctrl = defineControl({ config: makeConfig(), createManager });
    const ctrl = new Ctrl() as InstanceType<typeof Ctrl> & {
      manager?: unknown;
      mgr?: { id: string };
      greet?: () => string;
      buildDom?: () => string;
    };
    const m1 = ctrl.mgr;
    expect(m1).toEqual({ id: "mgr" });
    ctrl.destroy();
    expect(ctrl.manager).toBeNull();
    // Re-access rebuilds — the factory's nulling is what makes re-add fresh.
    expect(ctrl.mgr).toEqual({ id: "mgr" });
    expect(createManager).toHaveBeenCalledTimes(2);
  });
});

describe("defineControl — owner multiplicity", () => {
  it("defaults a first-party control owner to single", () => {
    const Ctrl = defineControl({ config: makeConfig() });
    expect(asDouble<{ ownerMultiplicity: string }>(Ctrl).ownerMultiplicity).toBe(
      "single",
    );
  });

  it("keeps an explicit multi opt-in", () => {
    const Ctrl = defineControl({ config: makeConfig(), multiplicity: "multi" });
    expect(asDouble<{ ownerMultiplicity: string }>(Ctrl).ownerMultiplicity).toBe(
      "multi",
    );
  });
});

describe("createControlEnv", () => {
  it("registers the hint icon when provided", () => {
    createControlEnv({ name: "MeasureControl" }, "<svg/>");
    expect(vi.mocked(registerHintIcon)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(registerHintIcon)).toHaveBeenCalledWith(
      "MeasureControl",
      "<svg/>",
    );
  });

  it("skips icon registration when icon is omitted (ScaleControl)", () => {
    createControlEnv({ name: "ScaleControl" });
    expect(vi.mocked(registerHintIcon)).not.toHaveBeenCalled();
  });

  it("throws when runtime is missing", () => {
    vi.stubGlobal("foliplus", undefined);
    expect(() => createControlEnv({ name: "ScaleControl" })).toThrow(
      "foliplus runtime not found",
    );
    expect(vi.mocked(registerHintIcon)).not.toHaveBeenCalled();
  });
});
