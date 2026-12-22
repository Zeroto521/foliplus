// test/js/core/lifecycle/component.test.ts
// The one component-name resolver: CONFIG.name, then an explicit class
// declaration, then the anonymous fallback. The class name is not a source:
// the release build minifies it, so it is not a stable identity.
import { describe, expect, it } from "vitest";
import { assertComponentName, componentNameOf } from "#core/lifecycle/index.js";

describe("componentNameOf", () => {
  it("keeps a resolved string, trimmed", () => {
    expect(componentNameOf("MeasureControl")).toBe("MeasureControl");
    expect(componentNameOf("  foliplus.measure  ")).toBe("foliplus.measure");
  });

  it("reads a blank or missing string as anonymous", () => {
    expect(componentNameOf("")).toBe("anonymous");
    expect(componentNameOf("   ")).toBe("anonymous");
    expect(componentNameOf(null)).toBe("anonymous");
    expect(componentNameOf(undefined)).toBe("anonymous");
  });

  it("prefers the runtime config name over an explicit class declaration", () => {
    class Probe {
      static componentName = "acme.probe";
      readonly config = { name: "ProbeControl" };
    }
    // CONFIG.name is the key every per-map registry uses; the static is the
    // fallback for a control built without defineControl (no CONFIG at all).
    expect(componentNameOf(new Probe())).toBe("ProbeControl");
  });

  it("falls back to the explicit class declaration when there is no config", () => {
    class Probe {
      static componentName = "acme.probe";
    }
    expect(componentNameOf(new Probe())).toBe("acme.probe");
  });

  it("prefers the runtime config name over the class name", () => {
    class LegacyName {
      readonly config = { name: "MeasureControl" };
    }
    expect(componentNameOf(new LegacyName())).toBe("MeasureControl");
  });

  it("reads an undeclared class as anonymous (the class name is minified)", () => {
    class Bare {}
    expect(componentNameOf(new Bare())).toBe("anonymous");
  });

  it("skips blank declarations instead of delivering an empty name", () => {
    class Blank {
      static componentName = "  ";
      readonly config = { name: "" };
    }
    expect(componentNameOf(new Blank())).toBe("anonymous");
  });

  it("reads a class with no name as anonymous", () => {
    expect(componentNameOf(new (class {})())).toBe("anonymous");
  });
});

describe("assertComponentName", () => {
  it("accepts a roster name and rejects an inherited object key", () => {
    // `"toString" in COMPONENTS` is true through Object.prototype, so the check
    // must be own-property membership, not `in`.
    const logged: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => logged.push(args.map(String).join(" "));
    try {
      assertComponentName("MeasureControl");
      assertComponentName("toString");
    } finally {
      console.error = original;
    }
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatch(/^\[lifecycle\] invalid component name: "toString"/);
  });
});
