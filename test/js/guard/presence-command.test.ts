// test/js/guard/presence-command — presence writes are core commands, not controller-built docs.
//
// Registration, retirement and delete used to build the next OrderDoc in the
// controller and pass it to a typed dispatch with a decorative label. The
// write funnel now owns the pure doctodoc run step; a caller-side
// presentDeclared/orderRestore/orderSuppress call would be a second write
// point that validation and no-op detection cannot see.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const COMMAND = "foliplus/js/core/layer/command/dispatch.ts";
const PRESENT = "foliplus/js/core/layer/command/present.ts";
const CONTROLLER = "foliplus/js/control/LayerControl/controller.ts";
const SCANNED = [COMMAND, PRESENT, CONTROLLER] as const;

/** Exact file|line exemptions, each with a reason: only the core run step. */
const ALLOWED_BUILDER_CALLS: Record<string, string> = {
  [`${COMMAND}|const placed = presentDeclared(`]:
    "the one core run step building a presence doc; callers only send runtime facts",
};

const FORBIDDEN = /\b(presentDeclared|orderRestore|orderSuppress)\s*\(/;

const codeLines = (src: string): string[] =>
  src.split("\n").map(line => line.replace(/\/\/.*$/, ""));

const staleAllowlist = (entries: Record<string, string>): string[] =>
  Object.keys(entries).filter(key => {
    const cut = key.indexOf("|");
    const file = key.slice(0, cut);
    const line = key.slice(cut + 1);
    return !readFileSync(resolve(ROOT, file), "utf8")
      .split("\n")
      .some(actual => actual.trim() === line);
  });

/** Presence run steps actually present in the dispatcher body. */
const presenceStepsOf = (src: string): string[] => {
  const body =
    src.match(
      /const runCommand = \(cmd: Command, current: OrderDoc\): OrderDoc => \{([\s\S]*?)\n\};/,
    )?.[1] ?? "";
  return ["PRESENT", "ABSENT", "REQUEST_DELETE"].filter(type =>
    body.includes(`COMMAND_TYPES.${type}`),
  );
};

const violationsOf = (
  file: string,
  src: string,
  overrides: Record<string, string> = {},
): string[] => {
  const hits: string[] = [];
  for (const [i, raw] of codeLines(src).entries()) {
    const line = raw.trim();
    const m = line.match(FORBIDDEN);
    if (!m) continue;
    const key = `${file}|${line}`;
    if (ALLOWED_BUILDER_CALLS[key] !== undefined || overrides[key] !== undefined) {
      continue;
    }
    hits.push(`${file}:${i + 1}: caller-side ${m[1]} doc build`);
  }
  return hits;
};

describe("presence command funnel", () => {
  it("scans a non-trivial surface", () => {
    const src = readFileSync(resolve(ROOT, CONTROLLER), "utf8");
    expect(src.split("\n").length).toBeGreaterThan(1000);
    expect(SCANNED).toHaveLength(3);
  });

  it("keeps caller-side presence doc builders out of the funnel surface", () => {
    const hits = SCANNED.flatMap(file =>
      violationsOf(file, readFileSync(resolve(ROOT, file), "utf8")),
    );
    expect(hits, "presence docs are built in core commands, not at call sites").toEqual(
      [],
    );
  });

  it("wires the three presence intents through the dispatcher run step", () => {
    const src = readFileSync(resolve(ROOT, COMMAND), "utf8");
    for (const [type, builder] of [
      ["PRESENT", "presentDeclared("],
      ["ABSENT", "return current"],
      ["REQUEST_DELETE", "suppress("],
    ] as const) {
      expect(src, type).toContain(`COMMAND_TYPES.${type}`);
      expect(src, type).toContain(builder);
    }
    const src2 = readFileSync(resolve(ROOT, COMMAND), "utf8");
    expect(src2).toContain(
      "placed.nodes[key]?.tombstone ? restore(placed, key) : placed",
    );
  });

  it("injects a caller-side builder and reports it (red proof)", () => {
    const controller = readFileSync(resolve(ROOT, CONTROLLER), "utf8");
    const injected = controller.replace(
      "  registerLayer(opts: RegisterLayerOptions): HTMLElement | null {",
      '  registerLayer(opts: RegisterLayerOptions): HTMLElement | null {\n    const bad = presentDeclared(this.orderDoc, opts.id, "overlay", null);',
    );
    expect(injected).not.toBe(controller);
    expect(violationsOf(CONTROLLER, injected)).not.toEqual([]);
  });

  it("detects a removed presence run step (red proof)", () => {
    const src = readFileSync(resolve(ROOT, COMMAND), "utf8");
    expect(presenceStepsOf(src)).toEqual(["PRESENT", "ABSENT", "REQUEST_DELETE"]);
    const removed = src.replace(
      "if (cmd.kind === COMMAND_TYPES.ABSENT) return current;",
      "",
    );
    expect(removed).not.toBe(src);
    // The same predicate that scans the real source must go red on injection.
    expect(presenceStepsOf(removed)).toEqual(["PRESENT", "REQUEST_DELETE"]);
  });

  it("keeps every allowlist entry live (no vacuous pass)", () => {
    expect(staleAllowlist(ALLOWED_BUILDER_CALLS)).toEqual([]);
    expect(
      staleAllowlist({ [`${CONTROLLER}|retired line`]: "retired exemption" }),
    ).toHaveLength(1);
  });
});
