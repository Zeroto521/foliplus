// test/js/core/lifecycle/component.test.ts
// The one component-name resolver: explicit class declaration, then
// CONFIG.name, then the class name, then the anonymous fallback.
import { describe, expect, it } from "vitest";
import { componentNameOf } from "#core/lifecycle/index.js";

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

  it("prefers the class's explicit componentName over every other source", () => {
    class Probe {
      static componentName = "acme.probe";
      readonly config = { name: "ProbeControl" };
    }
    expect(componentNameOf(new Probe())).toBe("acme.probe");
  });

  it("prefers the runtime config name over the class name", () => {
    class LegacyName {
      readonly config = { name: "MeasureControl" };
    }
    expect(componentNameOf(new LegacyName())).toBe("MeasureControl");
  });

  it("falls back to the class name when nothing is declared", () => {
    class Bare {}
    expect(componentNameOf(new Bare())).toBe("Bare");
  });

  it("skips blank declarations instead of delivering an empty name", () => {
    class Blank {
      static componentName = "  ";
      readonly config = { name: "" };
    }
    expect(componentNameOf(new Blank())).toBe("Blank");
  });

  it("reads a class with no name as anonymous", () => {
    expect(componentNameOf(new (class {})())).toBe("anonymous");
  });
});
