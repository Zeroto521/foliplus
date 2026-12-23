// test/js/guard/control-logger-name — every control logger takes its prefix
// from the runtime CONFIG.name, never from a hardcoded control name.
//
// platform/log.ts states the contract: components pass CONFIG.name; only
// shared modules that take a caller name keep a parameterised one. A literal
// `createLogger("HeatmapControl")` (or the generic "foliplus") in
// foliplus/js/control/** is a second source for the control's identity: the
// Python CONF can rename the component and the diagnostic prefix would not
// follow. The static scan catches new literals; the read-time probes prove the
// current sites name their logger from the injected/ambient CONFIG.name when
// the diagnostic fires (a sentinel name no control has is installed first).
//
// Allowlist: exact `file:literal` entries with the reason the hardcoded name
// is correct there. An entry that no longer matches a violation is stale and
// fails, so the list cannot outlive its bug.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { globSync } from "tinyglobby";
import { describe, expect, it, vi } from "vitest";
import type { LayerDimension } from "#control/LayerControl/type.js";

const ROOT = resolve(".");
const CONTROL_ROOT = "foliplus/js/control";
/** A name no control has: a hardcoded prefix can never satisfy an assertion
 *  written against it, so a passing probe proves the CONFIG read. */
const SENTINEL = "SentinelControl";

// ── Static scan ─────────────────────────────────────────────────────────────

type LoggerLiteral = { file: string; line: number; literal: string };

/** The first-argument string literals of every createLogger(...) in source,
 *  including a no-arg thunk that only returns a literal (`() => "Name"` or
 *  `() => { return "Name"; }`). */
const literalLoggerArgs = (source: string): { index: number; literal: string }[] => {
  const found: { index: number; literal: string }[] = [];
  const re =
    /createLogger\(\s*(?:\(\s*\)\s*=>\s*(?:\{\s*return\s+)?)?(["'`])([^"'`]*)\1/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(source)) !== null) {
    // An interpolated template is a dynamic name, not a hardcoded one.
    if (match[1] === "`" && match[2].includes("${")) continue;
    found.push({ index: match.index, literal: match[2] });
  }
  return found;
};

const lineOf = (source: string, index: number): number =>
  source.slice(0, index).split("\n").length;

const literalLoggers = (sources: ReadonlyMap<string, string>): LoggerLiteral[] =>
  [...sources].flatMap(([file, source]) =>
    literalLoggerArgs(source).map(({ index, literal }) => ({
      file,
      line: lineOf(source, index),
      literal,
    })),
  );

/** Exact `file:literal` exemptions, each with the reason a hardcoded name is
 *  correct there. Empty today: every control logger is CONFIG.name-derived. */
const ALLOWLIST: Readonly<Record<string, string>> = {};

const keyOf = (violation: LoggerLiteral): string =>
  `${violation.file}:${violation.literal}`;

const unallowed = (
  violations: LoggerLiteral[],
  allow: Readonly<Record<string, string>> = ALLOWLIST,
): LoggerLiteral[] => violations.filter(violation => !(keyOf(violation) in allow));

const staleAllowlist = (
  violations: LoggerLiteral[],
  allow: Readonly<Record<string, string>> = ALLOWLIST,
): string[] =>
  Object.keys(allow).filter(key => !violations.some(v => keyOf(v) === key));

const CONTROL_FILES = globSync({ cwd: ROOT, patterns: [`${CONTROL_ROOT}/**/*.ts`] })
  .map(rel => rel.split("\\").join("/"))
  .sort();

const CONTROL_SOURCES = new Map(
  CONTROL_FILES.map(rel => [rel, readFileSync(resolve(ROOT, rel), "utf8")]),
);

describe("control logger names", () => {
  it("scans the control tree", () => {
    expect(CONTROL_FILES.length).toBeGreaterThan(100);
  });

  it("no control module hardcodes a logger name", () => {
    expect(unallowed(literalLoggers(CONTROL_SOURCES))).toEqual([]);
  });

  it("the allowlist is live: no stale entry, every reason non-empty", () => {
    const violations = literalLoggers(CONTROL_SOURCES);
    expect(staleAllowlist(violations)).toEqual([]);
    for (const [key, reason] of Object.entries(ALLOWLIST)) {
      expect(reason.trim().length, `${key} needs a reason`).toBeGreaterThan(0);
    }
  });

  // ── Teeth ────────────────────────────────────────────────────────────────
  // The real tree proves today's cleanliness; these prove the rule stays red
  // after a future relaxation, fed through the same pure helpers.

  it("teeth: a hardcoded control name and the generic foliplus name are violations", () => {
    const injected = new Map([
      [
        "foliplus/js/control/DemoControl/ui/panel.ts",
        'const log = createLogger("DemoControl");',
      ],
      [
        "foliplus/js/control/DemoControl/ui/other.ts",
        'const log = createLogger("foliplus");',
      ],
      [
        "foliplus/js/control/DemoControl/ui/thunk.ts",
        'const log = createLogger(() => "ThunkControl");',
      ],
      [
        "foliplus/js/control/DemoControl/ui/block.ts",
        'const log = createLogger(() => { return "BlockControl"; });',
      ],
      [
        "foliplus/js/control/DemoControl/ui/ok.ts",
        "const log = createLogger(CONFIG.name);",
      ],
      [
        "foliplus/js/control/DemoControl/ui/lazy.ts",
        "const log = createLogger(() => CONFIG.name);",
      ],
    ]);
    expect(literalLoggers(injected).map(v => v.literal)).toEqual([
      "DemoControl",
      "foliplus",
      "ThunkControl",
      "BlockControl",
    ]);
    expect(unallowed(literalLoggers(injected))).toHaveLength(4);
  });

  it("teeth: an allowlisted literal is filtered, a stale entry is reported", () => {
    const violations = literalLoggers(
      new Map([
        [
          "foliplus/js/control/DemoControl/ui/panel.ts",
          'const log = createLogger("DemoControl");',
        ],
      ]),
    );
    const allow = {
      "foliplus/js/control/DemoControl/ui/panel.ts:DemoControl":
        "demo control has no runtime CONFIG",
    };
    expect(unallowed(violations, allow)).toEqual([]);
    expect(staleAllowlist(violations, allow)).toEqual([]);
    expect(
      staleAllowlist(violations, {
        ...allow,
        "foliplus/js/control/DemoControl/ui/gone.ts:DemoControl": "removed module",
      }),
    ).toEqual(["foliplus/js/control/DemoControl/ui/gone.ts:DemoControl"]);
  });
});

// ── Read-time probes ───────────────────────────────────────────────────────
// Control modules must read CONFIG.name when they log (config-narrowing bans
// module-level free reads), so each probe installs the sentinel, imports the
// module and triggers its diagnostic path.

const withSentinelConfig = async <T>(run: () => Promise<T>): Promise<T> => {
  const saved = window.CONFIG;
  window.CONFIG = { ...saved, name: SENTINEL };
  try {
    vi.resetModules();
    return await run();
  } finally {
    window.CONFIG = saved;
  }
};

describe("control logger names at read time", () => {
  it("the no-op envs name their logger from the live CONFIG.name", async () => {
    await withSentinelConfig(async () => {
      const heatmap = await import("#control/HeatmapControl/manager/env.js");
      const heatmapLog = heatmap.NO_OP_ENV.log;
      expect(heatmap.NO_OP_ENV.log).toBe(heatmapLog);
      expect(heatmapLog.msg("probe")).toBe(`[${SENTINEL}] probe`);
      const layer = await import("#control/LayerControl/env.js");
      const layerLog = layer.NO_OP_ENV.log;
      expect(layer.NO_OP_ENV.log).toBe(layerLog);
      expect(layerLog.msg("probe")).toBe(`[${SENTINEL}] probe`);
      // One instance serves every name; the prefix resolves at output time.
      window.CONFIG.name = "OtherControl";
      expect(heatmap.NO_OP_ENV.log).toBe(heatmapLog);
      expect(heatmapLog.msg("probe")).toBe("[OtherControl] probe");
      expect(layer.NO_OP_ENV.log).toBe(layerLog);
      expect(layerLog.msg("probe")).toBe("[OtherControl] probe");
    });
  });

  it("the shared declared-key warn sink names its logger from CONFIG.name", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await withSentinelConfig(async () => {
        const { readDeclaredKey } =
          await import("#control/LayerControl/declared/key.js");
        readDeclaredKey(
          { foliplus: { probe: "raw" } },
          "overlay1",
          "probe",
          (_raw, _layerId, reject) => {
            reject("shape", "bad shape");
            return { invalid: ["shape"] };
          },
        );
      });
      expect(warn.mock.calls[0][0]).toBe(`[${SENTINEL}] bad shape`);
    } finally {
      warn.mockRestore();
    }
  });

  it("a successful or cached declared read allocates no logger", async () => {
    const reads: string[] = [];
    const saved = window.CONFIG;
    window.CONFIG = {
      ...saved,
      get name() {
        reads.push("name");
        return SENTINEL;
      },
    };
    try {
      vi.resetModules();
      const { readDeclaredKey } = await import("#control/LayerControl/declared/key.js");
      const layer = { foliplus: { probe: "raw" } };
      const parse = () => ({ invalid: [] as string[] });
      readDeclaredKey(layer, "overlay1", "probe", parse);
      expect(reads).toEqual([]);
      // A cache hit returns before the warn sink could be built.
      readDeclaredKey(layer, "overlay1", "probe", parse);
      expect(reads).toEqual([]);
    } finally {
      window.CONFIG = saved;
    }
  });

  it("a successful dimension registration allocates no logger", async () => {
    const reads: string[] = [];
    const saved = window.CONFIG;
    window.CONFIG = {
      ...saved,
      get name() {
        reads.push("name");
        return SENTINEL;
      },
    };
    try {
      vi.resetModules();
      const { registerDimension } =
        await import("#control/LayerControl/ui/style/dimensionRegistry.js");
      // The registry only reads `key` on this path; a full descriptor would
      // add nothing to the probe.
      const probe = { key: "probe-dimension" } as unknown as LayerDimension<unknown>;
      registerDimension(probe);
      expect(reads).toEqual([]);
      expect(() => registerDimension(probe)).toThrow(
        new RegExp(`^\\[${SENTINEL}\\] dimension "probe-dimension" already registered`),
      );
      expect(reads.length).toBeGreaterThan(0);
    } finally {
      window.CONFIG = saved;
    }
  });

  it("the measure token error names its logger from CONFIG.name", async () => {
    const root = document.documentElement;
    const size = root.style.getPropertyValue("--foliplus-dot-size");
    const stroke = root.style.getPropertyValue("--foliplus-dot-stroke");
    root.style.removeProperty("--foliplus-dot-size");
    root.style.removeProperty("--foliplus-dot-stroke");
    try {
      await withSentinelConfig(async () => {
        const { nodeRadius, resetNodeRadiusCache } =
          await import("#control/MeasureControl/util.js");
        resetNodeRadiusCache();
        expect(() => nodeRadius()).toThrow(
          new RegExp(`^\\[${SENTINEL}\\] --foliplus-dot-size`),
        );
      });
    } finally {
      if (size) root.style.setProperty("--foliplus-dot-size", size);
      if (stroke) root.style.setProperty("--foliplus-dot-stroke", stroke);
    }
  });

  it("a duplicate dimension registration names its logger from CONFIG.name", async () => {
    await withSentinelConfig(async () => {
      const { registerDimension } =
        await import("#control/LayerControl/ui/style/dimensionRegistry.js");
      await import("#control/LayerControl/ui/style/dimensionRegistration.js");
      const { DIM } = await import("#core/layer/index.js");
      // The registry rejects on the key alone, before it reads the descriptor.
      expect(() =>
        registerDimension({ key: DIM.OPACITY } as LayerDimension<unknown>),
      ).toThrow(new RegExp(`^\\[${SENTINEL}\\] dimension "`));
    });
  });
});
