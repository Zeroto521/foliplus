// test/js/guard/overlay-registration — injected overlay registrars must register real entries.
// A consumer that passes a no-op registrar still type-checks and renders in unit
// tests, but the overlay never enters the shared registry at runtime.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const PANEL_HOST = "foliplus/js/ui/panelHost.ts";
const PANEL_ADAPTER = "foliplus/js/core/leaflet/panelOverlay.ts";
const FILES = [
  "foliplus/js/ui/dropdown.ts",
  "foliplus/js/ui/listbox.ts",
  "foliplus/js/ui/schemePicker.ts",
  PANEL_HOST,
] as const;

const NOOP_RE = /^\(\s*\)\s*=>|noop/i;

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
    // panelHost calls the injected port instead of forwarding it as a property.
    // A no-op replacement removes the call entirely, so require the real call
    // rather than merely scanning for a "register" token.
    if (rel === PANEL_HOST) {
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

  it("teeth: a no-op panelHost overlay port is reported", () => {
    const src = readFileSync(resolve(ROOT, PANEL_HOST), "utf8");
    const sources: Record<string, string> = {
      [PANEL_HOST]: src.replace(
        "const detach = opts.overlay.register(entry);",
        "const detach = () => {};",
      ),
    };
    const findings = registrarFindings(sources);
    expect(findings.some(f => f.includes(PANEL_HOST))).toBe(true);
  });

  it("teeth: a no-op core panel adapter is reported", () => {
    const src = readFileSync(resolve(ROOT, PANEL_ADAPTER), "utf8");
    const sources: Record<string, string> = {
      [PANEL_ADAPTER]: src.replace(
        "register: entry => registry.register(entry as OverlayEntry),",
        "register: () => {},",
      ),
    };
    const findings = registrarFindings(sources);
    expect(findings.some(f => f.includes(PANEL_ADAPTER))).toBe(true);
  });
});
