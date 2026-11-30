// test/js/guard/overlay-registration — injected overlay registrars must register real entries.
// A consumer that passes a no-op registrar still type-checks and renders in unit
// tests, but the overlay never enters the shared registry at runtime.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const FILES = [
  "foliplus/js/ui/dropdown.ts",
  "foliplus/js/ui/listbox.ts",
  "foliplus/js/ui/schemePicker.ts",
] as const;

const registrarFindings = (sources: Record<string, string>): string[] => {
  const out: string[] = [];
  for (const rel of FILES) {
    const src = sources[rel] ?? readFileSync(resolve(ROOT, rel), "utf8");
    for (const match of src.matchAll(/register:\s*([^,\n}]+)/g)) {
      const rhs = match[1].trim();
      if (!rhs.includes("register")) {
        out.push(`${rel}: register: ${rhs} does not reach the shared registry`);
      }
      if (/^\(\s*\)\s*=>/.test(rhs) || /noop/i.test(rhs)) {
        out.push(`${rel}: register: ${rhs} is a no-op registrar`);
      }
    }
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
});
