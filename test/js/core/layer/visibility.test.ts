// Unit tests for core/layer/visibility - the single-source "is it visible now"
// aggregation. resolveVisibility is pure over an input record (the caller
// gathers each factor from its own single source); the LayerApi visibilityOf
// wrapper gathers those inputs and delegates here.
//
// Five factors AND together; visible is true only when all five hold. When
// visible is false, reason names the FIRST false factor in a fixed order
// (declared -> container -> zoom -> opacity -> filter) so the answer is
// stable. There is no ancestor factor: a folded ancestor hides rows in the
// panel projection, never on the map container.
import { describe, expect, it } from "vitest";
import { resolveVisibility } from "#core/layer/index.js";

describe("resolveVisibility", () => {
  it("all factors true -> visible, reason null", () => {
    const r = resolveVisibility({
      isDeclared: true,
      container: true,
      zoom: true,
      opacity: true,
      filter: true,
    });
    expect(r.isVisible).toBe(true);
    expect(r.reason).toBeNull();
  });

  it("false declared -> reason declared", () => {
    const r = resolveVisibility({
      isDeclared: false,
      container: true,
      zoom: true,
      opacity: true,
      filter: true,
    });
    expect(r.isVisible).toBe(false);
    expect(r.reason).toBe("visibility.declared");
  });

  it("false container -> reason container", () => {
    const r = resolveVisibility({
      isDeclared: true,
      container: false,
      zoom: true,
      opacity: true,
      filter: true,
    });
    expect(r.isVisible).toBe(false);
    expect(r.reason).toBe("visibility.container");
  });

  it("false zoom -> reason zoom", () => {
    const r = resolveVisibility({
      isDeclared: true,
      container: true,
      zoom: false,
      opacity: true,
      filter: true,
    });
    expect(r.isVisible).toBe(false);
    expect(r.reason).toBe("visibility.zoom");
  });

  it("false opacity -> reason opacity", () => {
    const r = resolveVisibility({
      isDeclared: true,
      container: true,
      zoom: true,
      opacity: false,
      filter: true,
    });
    expect(r.isVisible).toBe(false);
    expect(r.reason).toBe("visibility.opacity");
  });

  it("false filter -> reason filter", () => {
    const r = resolveVisibility({
      isDeclared: true,
      container: true,
      zoom: true,
      opacity: true,
      filter: false,
    });
    expect(r.isVisible).toBe(false);
    expect(r.reason).toBe("visibility.filter");
  });

  it("reason is the FIRST false factor in fixed order", () => {
    const r = resolveVisibility({
      isDeclared: false,
      container: false,
      zoom: false,
      opacity: false,
      filter: false,
    });
    expect(r.reason).toBe("visibility.declared");
  });

  it("factors echo the inputs (diagnostic)", () => {
    const input = {
      isDeclared: true,
      container: false,
      zoom: true,
      opacity: true,
      filter: true,
    };
    const r = resolveVisibility(input);
    expect(r.factors).toEqual(input);
  });
});
