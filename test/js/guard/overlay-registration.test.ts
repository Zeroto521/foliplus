// test/js/guard/overlay-registration — injected overlay registrars must register real entries.
// A consumer that passes a no-op registrar still type-checks and renders in unit
// tests, but the overlay never enters the shared registry at runtime.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const PANEL_FOLD = "foliplus/js/ui/panel/fold.ts";
const PANEL_ADAPTER = "foliplus/js/core/leaflet/panelOverlay.ts";
const HEATMAP_PANEL = "foliplus/js/control/HeatmapControl/ui/panel.ts";
const BORDER_STYLE = "foliplus/js/control/LayerControl/ui/style/border.ts";
const FILL_VALUE = "foliplus/js/control/LayerControl/ui/style/fillValue.ts";
const CALL_STYLE_FILES = [HEATMAP_PANEL, BORDER_STYLE, FILL_VALUE] as const;
const FILES = [
  "foliplus/js/ui/listbox/dropdown.ts",
  "foliplus/js/ui/listbox/listbox.ts",
  "foliplus/js/ui/scheme/schemePicker.ts",
  PANEL_FOLD,
  ...CALL_STYLE_FILES,
] as const;

const NOOP_RE = /^\(\s*\)\s*=>|noop/i;
const REGISTRY_CALL_RE =
  /ensureOverlayRegistry\([^)\n]*\)\.register\s*\(\s*([^)\n]*?)\s*\)/g;

const registrarFindings = (sources: Record<string, string>): string[] => {
  const out: string[] = [];
  for (const rel of FILES) {
    const src = sources[rel] ?? readFileSync(resolve(ROOT, rel), "utf8");
    for (const match of src.matchAll(/register:\s*([^,\n}]+)/g)) {
      const rhs = match[1].trim();
      if (!rhs.includes("register")) {
        out.push(`${rel}: register: ${rhs} does not reach the shared registry`);
      }
      if (NOOP_RE.test(rhs)) {
        out.push(`${rel}: register: ${rhs} is a no-op registrar`);
      }
    }
    // panelFold calls the injected port instead of forwarding it as a property.
    // A no-op replacement removes the call entirely, so require the real call
    // rather than merely scanning for a "register" token.
    if (rel === PANEL_FOLD) {
      const calls = [...src.matchAll(/\.overlay\.register\s*\(\s*([^)\n]*?)\s*\)/g)];
      if (calls.length === 0) {
        out.push(`${rel}: overlay.register call is missing (no-op registrar)`);
      }
      for (const call of calls) {
        const arg = call[1].trim();
        if (!arg || NOOP_RE.test(arg)) {
          out.push(`${rel}: overlay.register(${arg}) is a no-op registrar`);
        }
      }
    }
    // Control-side picker ports forward straight to ensureOverlayRegistry().
    // The property scan alone would accept a no-op whose name contains
    // "register", so require the real registry call and a real argument.
    if ((CALL_STYLE_FILES as readonly string[]).includes(rel)) {
      const calls = [...src.matchAll(REGISTRY_CALL_RE)];
      if (calls.length === 0) {
        out.push(`${rel}: registry.register call is missing (no-op registrar)`);
      }
      for (const call of calls) {
        const arg = call[1].trim();
        if (!arg || NOOP_RE.test(arg)) {
          out.push(
            `${rel}: ensureOverlayRegistry(...).register(${arg}) is a no-op registrar`,
          );
        }
      }
    }
  }
  // The DOM host may only receive the port from this one core-side adapter.
  const adapter =
    sources[PANEL_ADAPTER] ?? readFileSync(resolve(ROOT, PANEL_ADAPTER), "utf8");
  if (!/register:\s*entry\s*=>\s*registry\.register\(/.test(adapter)) {
    out.push(`${PANEL_ADAPTER}: real registry port is missing or no-op`);
  }
  return out;
};

describe("overlay registration", () => {
  it("every injected registrar reaches the shared registry", () => {
    expect(registrarFindings({})).toEqual([]);
  });

  it("teeth: a no-op registrar is reported", () => {
    const sources: Record<string, string> = {};
    for (const rel of FILES) {
      sources[rel] = readFileSync(resolve(ROOT, rel), "utf8");
    }
    sources[FILES[0]] = sources[FILES[0]].replace(
      "register: opts.overlay.register,",
      "register: () => {},",
    );
    expect(registrarFindings(sources).length).toBeGreaterThan(0);
  });

  it("teeth: a no-op panelFold overlay port is reported", () => {
    const src = readFileSync(resolve(ROOT, PANEL_FOLD), "utf8");
    const sources: Record<string, string> = {
      [PANEL_FOLD]: src.replace(
        "const detach = opts.overlay.register(entry);",
        "const detach = () => {};",
      ),
    };
    const findings = registrarFindings(sources);
    expect(findings.some(f => f.includes(PANEL_FOLD))).toBe(true);
  });

  it("teeth: a no-op core panel adapter is reported", () => {
    const src = readFileSync(resolve(ROOT, PANEL_ADAPTER), "utf8");
    const sources: Record<string, string> = {
      [PANEL_ADAPTER]: src.replace(
        "register: entry => registry.register(withRank(entry)),",
        "register: () => {},",
      ),
    };
    const findings = registrarFindings(sources);
    expect(findings.some(f => f.includes(PANEL_ADAPTER))).toBe(true);
  });

  it("teeth: a no-op heatmap picker registrar is reported", () => {
    const src = readFileSync(resolve(ROOT, HEATMAP_PANEL), "utf8");
    const sources: Record<string, string> = {
      [HEATMAP_PANEL]: src.replace(
        "register: entry => ensureOverlayRegistry(ctrl.manager.map).register(entry),",
        "register: () => {},",
      ),
    };
    const findings = registrarFindings(sources);
    expect(findings.some(f => f.includes(HEATMAP_PANEL))).toBe(true);
  });

  it("teeth: a no-op border picker registrar is reported", () => {
    const src = readFileSync(resolve(ROOT, BORDER_STYLE), "utf8");
    const sources: Record<string, string> = {
      [BORDER_STYLE]: src.replace(
        "register: entry => ensureOverlayRegistry(ui.c.map).register(entry),",
        "register: () => {},",
      ),
    };
    const findings = registrarFindings(sources);
    expect(findings.some(f => f.includes(BORDER_STYLE))).toBe(true);
  });

  it("teeth: a no-op fill picker registrar is reported", () => {
    const src = readFileSync(resolve(ROOT, FILL_VALUE), "utf8");
    const sources: Record<string, string> = {
      [FILL_VALUE]: src.replace(
        "register: entry => ensureOverlayRegistry(ui.c.map).register(entry),",
        "register: () => {},",
      ),
    };
    const findings = registrarFindings(sources);
    expect(findings.some(f => f.includes(FILL_VALUE))).toBe(true);
  });
});
