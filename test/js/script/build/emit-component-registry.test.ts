// test/js/script/build/emit-component-registry.test.ts
// The generated control roster: one entry per Python control, key === value,
// and a stale committed file fails the verify mode instead of passing silently.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildComponentRegistry,
  componentNames,
  main,
} from "#script/build/emit-component-registry.mjs";

const dump = (controls: string[]) => ({
  version: 1,
  common: {},
  controls: Object.fromEntries(controls.map(name => [name, {}])),
});

let tmp: string | undefined;

afterEach(() => {
  vi.restoreAllMocks();
  if (tmp) {
    rmSync(tmp, { recursive: true, force: true });
    tmp = undefined;
  }
});

const tempFile = (name: string, text: string): string => {
  tmp ??= mkdtempSync(join(tmpdir(), "component-registry-"));
  const path = join(tmp, name);
  writeFileSync(path, text, "utf-8");
  return path;
};

describe("componentNames", () => {
  it("returns the control keys sorted", () => {
    expect(componentNames(dump(["SearchControl", "ExportControl"]))).toEqual([
      "ExportControl",
      "SearchControl",
    ]);
  });

  it("rejects a dump without a controls object", () => {
    expect(() => componentNames({})).toThrow(/no `controls`/);
  });

  it("rejects an empty roster instead of emitting a vacuous table", () => {
    expect(() => componentNames(dump([]))).toThrow(/empty/);
  });
});

describe("buildComponentRegistry", () => {
  it("emits every name as both key and value, sorted", async () => {
    const text = await buildComponentRegistry(dump(["ScaleControl", "MeasureControl"]));
    expect(text).toContain('MeasureControl: "MeasureControl",');
    expect(text).toContain('ScaleControl: "ScaleControl",');
    expect(text.indexOf("MeasureControl")).toBeLessThan(text.indexOf("ScaleControl"));
  });

  it("exports the table in one bottom export block", async () => {
    const text = await buildComponentRegistry(dump(["MeasureControl"]));
    expect(text).toContain("export { COMPONENTS };");
    expect(text).not.toContain("export const");
  });
});

describe("main", () => {
  it("writes the registry in write mode", async () => {
    const json = tempFile("dump.json", JSON.stringify(dump(["MeasureControl"])));
    const out = join(tmp!, "componentRegistry.ts");
    await main({ json, out, verify: false });
    expect(readFileSync(out, "utf-8")).toContain('MeasureControl: "MeasureControl",');
  });

  it("accepts a fresh file and rejects a stale one in verify mode", async () => {
    const json = tempFile("dump.json", JSON.stringify(dump(["MeasureControl"])));
    const out = join(tmp!, "componentRegistry.ts");
    await main({ json, out, verify: false });
    await expect(main({ json, out, verify: true })).resolves.toBeUndefined();

    writeFileSync(out, "stale\n", "utf-8");
    const exit = vi.spyOn(process, "exit").mockImplementation(((
      code?: string | number | null,
    ) => {
      throw new Error(`exit:${code}`);
    }) as never);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(main({ json, out, verify: true })).rejects.toThrow("exit:1");
    expect(exit).toHaveBeenCalledWith(1);
    expect(error.mock.calls.join("\n")).toContain("out of date");
  });
});
