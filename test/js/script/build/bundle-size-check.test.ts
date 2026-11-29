import { runCli, trapExit } from "../fixture.js";
import { spawnSync } from "child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { brotliCompressSync } from "zlib";
import {
  EXIT_NO_BASELINE,
  MIN_GROWTH_BYTES,
  buildRows,
  check,
  emit,
  fmtBytes,
  fmtDelta,
  fmtDeltaBytes,
  fmtPct,
  main,
  parseArgs,
  rangeLine,
  rowCells,
  shortSha,
  summarize,
  toolVersion,
} from "#script/build/bundle-size-check.mjs";
import { stripLeadingBlockComment } from "#script/build/bundle-size-lib.mjs";
import { baselineStaleProblems } from "#script/build/bundle-stale.mjs";
import { computeSourceHash } from "#script/build/source-hash.mjs";
import { resolveVersion } from "#script/build/version.mjs";

// The "defaults --root to the checkout" case runs the tool without --root, so
// it reads the checkout's own foliplus/dist. Without a prior build there is no
// dist/, so the case skips cleanly instead of crashing on the missing dir.
const distReady = existsSync(resolve(process.cwd(), "foliplus/dist"));

// The gates now REFUSE a dev dist (devDistMessage -> EXIT_FUSE) rather than
// measuring it, so there is no "skip on dev" case: the checkout-default case
// below passes devDist:false to exercise the normal minified path.

type BundleArgs = {
  help: boolean;
  errors: string[];
  root?: string;
  emit?: string;
  baseline?: string;
  report?: string;
  threshold: number;
  enforce: boolean;
  base?: string;
  head?: string;
};

const BundleArgs = (argv: string[] = []): BundleArgs =>
  parseArgs(argv) as unknown as BundleArgs;

const brotli = (s: string) => brotliCompressSync(Buffer.from(s)).length;

// `check` measures brotli bytes, and brotli crushes a repeated literal to a few
// bytes: the old fixtures (a ten-byte statement ×100, "a" ×2000) compressed to
// 33 B and 11 B respectively. Any percentage breach built on such a fixture is
// therefore a handful of bytes and lands under the absolute floor, so the gate
// cannot fire at all and the test quietly stops testing the threshold.
// `payload` is incompressible, so its compressed size tracks its raw length and
// a fractional baseline produces a genuinely material delta.
const payload = (bytes: number) => {
  let x = 0x2f6e2b1;
  let out = "";
  for (let i = 0; i < bytes; i++) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    out += String.fromCharCode(33 + (x % 94));
  }
  return out;
};

// A fixture whose brotli size is large enough for the floor to be inert: past
// this length 10% growth already means more than `MIN_GROWTH_BYTES`, so the
// verdict here is the percentage verdict alone.
const BODY = payload(4096);

let tmpRoots: string[] = [];

const mkTmp = (): string => {
  const dir = join(
    tmpdir(),
    `size-check-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  tmpRoots.push(dir);
  return dir;
};

const mkDist = (root: string, files: Record<string, string>) => {
  const dir = join(root, "foliplus", "dist");
  mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, name), content, "utf-8");
  }
};

// The dev-dist guard (shared devDistMessage in bundle-size-lib.mjs). A
// build:dev dist would bake inflated sizes into a baseline every later PR
// diffs against, so both check() and emit() must REFUSE it with EXIT_FUSE and
// a human-readable message. Driven through the devDist dep seam, never the
// real dist. EXIT_FUSE is 1 (bundle-size-lib exit table).
describe("bundle-size-check dev-dist guard", () => {
  const errInto = () => vi.spyOn(console, "error").mockImplementation(() => {});

  it("check() refuses a dev dist with a non-zero exit and a clear message", () => {
    const root = mkTmp();
    mkDist(root, { "foliplus-LocateControl.min.js": "x" });
    const error = errInto();
    try {
      expect(check({}, root, { devDist: true })).toBe(1);
      const text = error.mock.calls.join("\n");
      expect(text).toMatch(/dev \(unminified\) build/i);
      expect(text).toContain("npm run build");
    } finally {
      error.mockRestore();
    }
  });

  it("emit() refuses a dev dist so no inflated baseline is captured", () => {
    const root = mkTmp();
    mkDist(root, { "foliplus-LocateControl.min.js": "x" });
    const error = errInto();
    try {
      expect(emit({ emit: join(root, "base.json") }, root, { devDist: true })).toBe(1);
      expect(existsSync(join(root, "base.json"))).toBe(false);
      expect(error.mock.calls.join("\n")).toMatch(/dev \(unminified\) build/i);
    } finally {
      error.mockRestore();
    }
  });

  it("check() measures normally when the dist is not a dev build", () => {
    // Reverse proof: devDist:false reaches the size read, so the guard cannot
    // degenerate into "always refuse". No baseline -> the bare-listing path.
    const root = mkTmp();
    mkDist(root, { "foliplus-LocateControl.min.js": "x" });
    expect(check({}, root, { devDist: false })).not.toBe(1);
  });
});

// Write a baseline sizes file to `root` and return its path.
const writeBaseline = (root: string, data: unknown): string => {
  mkdirSync(root, { recursive: true });
  const path = join(root, "base.json");
  writeFileSync(path, JSON.stringify(data), "utf-8");
  return path;
};

// Captures console output and returns "[exit code]\n[output]". `error: true`
// also swallows `console.error`, which `check` uses for the failure listing.
const runCheck = (root: string, data: unknown, error = false): string => {
  const baseline = writeBaseline(root, data);
  const logs: string[] = [];
  const warn = console.warn;
  const log = console.log;
  const origErr = console.error;
  console.warn = (...a) => logs.push(a.join(" "));
  console.log = (...a) => logs.push(a.join(" "));
  if (error) console.error = (...a) => logs.push(a.join(" "));
  try {
    const code = check(BundleArgs([`--baseline=${baseline}`]), root);
    return `${String(code)}\n${logs.join("\n")}`;
  } finally {
    console.warn = warn;
    console.log = log;
    if (error) console.error = origErr;
  }
};

// parseArgs wired to compare against a baseline written to `root`.
const argsWithBaseline = (root: string, data: unknown) =>
  BundleArgs([`--baseline=${writeBaseline(root, data)}`]);

afterEach(() => {
  for (const dir of tmpRoots) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
  tmpRoots = [];
});

describe("stripLeadingBlockComment", () => {
  it("removes the esbuild banner comment and its trailing newline", () => {
    const src = "/*! foliplus@v0.3.1-127-g1a1bd10 · common */\n\n:root{--a:1}";
    expect(stripLeadingBlockComment(src)).toBe(":root{--a:1}");
  });

  it("treats the banner as a non-greedy first comment only", () => {
    const src = "/*! banner */\nvar a=1;/* keep */";
    expect(stripLeadingBlockComment(src)).toBe("var a=1;/* keep */");
  });

  it("tolerates a UTF-8 BOM before the banner", () => {
    const src = "﻿/*! banner */\nbody{}";
    expect(stripLeadingBlockComment(src)).toBe("body{}");
  });

  it("leaves a bundle without a leading block comment untouched", () => {
    const src = "var a=1;/* inline */";
    expect(stripLeadingBlockComment(src)).toBe(src);
  });
});

describe("parseArgs", () => {
  // Runs on the shared `args.mjs` parser, so its flag defaults are `false`
  // rather than `null` — both are falsy, which is all the call sites use.
  it("defaults to check mode with threshold 10", () => {
    const a = BundleArgs([]);
    expect(a.emit).toBeFalsy();
    expect(a.threshold).toBe(10);
    expect(a.baseline).toBeFalsy();
    expect(a.report).toBeFalsy();
    expect(a.root).toBeFalsy();
    expect(a.enforce).toBe(false);
    expect(a.errors).toEqual([]);
  });

  it("parses --enforce as an on/off switch, not a value", () => {
    // A bare flag: the parser must not swallow the next argument as its value.
    expect(BundleArgs(["--enforce"]).enforce).toBe(true);
    expect(BundleArgs(["--enforce", "--threshold=20"]).threshold).toBe(20);
  });

  it("parses --emit and --root", () => {
    const a = BundleArgs(["--emit=/tmp/sizes.json", "--root=/tmp/base"]);
    expect(a.emit).toBe("/tmp/sizes.json");
    expect(a.root).toBe("/tmp/base");
  });

  it("parses --threshold=N", () => {
    expect(BundleArgs(["--threshold=25"]).threshold).toBe(25);
  });

  it("records a non-numeric --threshold as an error instead of a silent default", () => {
    // A bad threshold is a user mistake, not a case to fall back on: running
    // with the default 10 would report success at the wrong band.
    const a = BundleArgs(["--threshold=abc"]);
    expect(a.threshold).toBe(10);
    expect(a.errors).toEqual(["--threshold must be a number: abc"]);
  });

  it("keeps a fractional --threshold", () => {
    // A fractional threshold is a legitimate choice for a small bundle set, so
    // truncating it to an integer would silently widen the band.
    expect(BundleArgs(["--threshold=15.5"]).threshold).toBe(15.5);
  });

  it("records unknown flags and arguments", () => {
    const a = BundleArgs(["--bogus", "positional"]);
    expect(a.errors).toEqual(["Unknown flag: --bogus", "Unknown argument: positional"]);
  });

  it("parses --baseline and --report", () => {
    const a = BundleArgs(["--baseline=/tmp/base.json", "--report=/tmp/report.md"]);
    expect(a.baseline).toBe("/tmp/base.json");
    expect(a.report).toBe("/tmp/report.md");
  });

  it("honors a value after the flag, not just --flag=value", () => {
    expect(BundleArgs(["--threshold", "20"]).threshold).toBe(20);
  });

  it("recognizes --help", () => {
    expect(BundleArgs(["--help"]).help).toBe(true);
  });
});

describe("buildRows", () => {
  it("classifies over/trivial/low/up/down/same/new/missing", () => {
    // Sizes are all in the kilobyte range so the absolute floor does not
    // dominate the verdict; "e" is the one deliberately-small exception.
    const current = {
      "a.min.js": 4800,
      "b.min.js": 3600,
      "c.min.js": 4000,
      "d.min.js": 4240,
      "e.min.js": 471,
      "f.min.js": 4160,
      "new.min.js": 5000,
    };
    const baseline = {
      files: {
        "a.min.js": 4000,
        "b.min.js": 4000,
        "c.min.js": 4000,
        "d.min.js": 4000,
        "e.min.js": 371,
        "f.min.js": 4000,
        "gone.min.js": 4000,
      },
    };
    const byFile = Object.fromEntries(
      buildRows(current, baseline, 10).map(r => [r.file, r]),
    );
    expect(byFile["a.min.js"].status).toBe("over"); // +20% and +800 B: both bars
    expect(byFile["b.min.js"].status).toBe("down"); // -10%
    expect(byFile["c.min.js"].status).toBe("same");
    // +6% inside the 5% low-margin band, and +240 B so the floor does not
    // swallow it.
    expect(byFile["d.min.js"].status).toBe("low");
    // +100 B on 371 B is +27%: the percentage bar alone calls this over, but
    // the growth is still under the absolute floor, so it stays trivial.
    expect(byFile["e.min.js"].status).toBe("trivial");
    expect(byFile["e.min.js"].over).toBe(false);
    expect(byFile["f.min.js"].status).toBe("up"); // +4% and +160 B
    expect(byFile["new.min.js"].status).toBe("new");
    expect(byFile["gone.min.js"].status).toBe("missing");
    expect(byFile["gone.min.js"].over).toBe(false);
  });

  it("treats a baseline without a files map as empty", () => {
    const rows = buildRows({ "a.min.js": 100 }, {}, 10);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("new");
    expect(rows[0].prev).toBeNull();
  });

  it("treats a non-numeric baseline entry as absent", () => {
    // A hand-edited capture could carry a non-numeric value; the comparison
    // would otherwise render "NaN%" in the report table.
    const rows = buildRows({ "a.min.js": 100 }, { files: { "a.min.js": "nope" } }, 10);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("new");
    expect(rows[0].prev).toBeNull();
    expect(rows[0].pct).toBeNull();
    expect(fmtPct(rows[0].curr, rows[0].prev)).toBe("—");
    expect(fmtDelta(rows[0].curr, rows[0].prev)).toBe("—");
  });

  it("treats a zero-size baseline entry as an unknown percentage", () => {
    const rows = buildRows({ "a.min.js": 100 }, { files: { "a.min.js": 0 } }, 10);
    expect(rows[0].delta).toBe(100);
    expect(rows[0].pct).toBeNull();
    expect(rows[0].status).toBe("up");
  });

  it("classifies a sub-0.05% drift as same, not up/down", () => {
    // A 1-byte shift on a ~10 KB bundle rounds to "0.0%" — the status must agree.
    const rows = buildRows(
      { "up.min.js": 10001, "down.min.js": 9999, "flat.min.js": 10000 },
      { files: { "up.min.js": 10000, "down.min.js": 10000, "flat.min.js": 10000 } },
      10,
    );
    const byFile = Object.fromEntries(rows.map(r => [r.file, r]));
    expect(byFile["up.min.js"].pct).toBeCloseTo(0.01, 2); // +0.01% → displays 0.0%
    expect(byFile["up.min.js"].status).toBe("same");
    expect(byFile["down.min.js"].status).toBe("same");
    expect(byFile["flat.min.js"].status).toBe("same");
  });

  it("reports an empty baseline as 0.00 KB, not an em-dash", () => {
    // A baseline total of 0 (every bundle empty) is a real number, so the
    // total row must show it — the em-dash is only for the no-baseline case.
    const rows = buildRows({ "a.min.js": 100 }, { files: { "a.min.js": 0 } }, 10);
    const t = summarize(rows);
    expect(t.curr).toBe(100);
    expect(t.prev).toBe(0);
    expect(t.hasPrev).toBe(true);
    expect(t.delta).toBe(100);
    expect(t.pct).toBeNull();
  });

  it("classifies a zero-baseline bundle by its raw byte delta", () => {
    // A zero baseline leaves the percentage incalculable, so `statusOf` falls
    // back to the delta — and the two must agree, or an unchanged bundle reads
    // "up". The real source of such a baseline is a build that emitted an empty
    // file, which `emit` records as its banner-stripped size.
    const baseline = { files: { "up.min.js": 0, "flat.min.js": 0 } };
    const rows = buildRows({ "up.min.js": 100, "flat.min.js": 0 }, baseline, 10);
    const byFile = Object.fromEntries(rows.map(r => [r.file, r]));
    // No percentage is derivable from a zero baseline — the delta decides.
    expect(byFile["flat.min.js"].pct).toBeNull();
    expect(byFile["flat.min.js"].status).toBe("same");
    expect(byFile["up.min.js"].status).toBe("up");
    // `over` is judged on the percentage, so an incalculable one can never trip
    // the threshold — however large the absolute growth is.
    expect(byFile["up.min.js"].over).toBe(false);
    expect(byFile["flat.min.js"].over).toBe(false);
  });
});

describe("summarize", () => {
  it("aggregates current and baseline totals", () => {
    const rows = buildRows(
      { "a.min.js": 100, "b.min.js": 200 },
      { files: { "a.min.js": 80, "b.min.js": 250 } },
      10,
    );
    const t = summarize(rows);
    expect(t.curr).toBe(300);
    expect(t.prev).toBe(330);
    expect(t.delta).toBe(-30);
    expect(t.pct).toBeCloseTo(-9.09, 1);
  });

  it("counts new bundles into current and missing into baseline", () => {
    const rows = buildRows(
      { "a.min.js": 100, "new.min.js": 50 },
      { files: { "a.min.js": 100, "gone.min.js": 10 } },
      10,
    );
    const t = summarize(rows);
    expect(t.curr).toBe(150);
    expect(t.prev).toBe(110);
    expect(t.delta).toBe(40);
  });

  it("leaves delta null when there is no baseline to diff against", () => {
    // Every bundle is "new" — reporting the whole total as growth would be wrong.
    const rows = buildRows({ "a.min.js": 100 }, null, 10);
    const t = summarize(rows);
    expect(t.curr).toBe(100);
    expect(t.prev).toBe(0);
    expect(t.hasPrev).toBe(false);
    expect(t.delta).toBeNull();
    expect(t.pct).toBeNull();
  });

  it("marks hasPrev true when at least one baseline size is present", () => {
    const t = summarize(
      buildRows({ "a.min.js": 100 }, { files: { "a.min.js": 80 } }, 10),
    );
    expect(t.hasPrev).toBe(true);
    expect(t.delta).toBe(20);
  });
});

describe("formatters", () => {
  it("formats KB", () => {
    expect(fmtBytes(1024)).toBe("1.00 KB");
  });

  it("formats deltas with sign", () => {
    expect(fmtDelta(1100, 1000)).toBe("+0.10 KB");
    expect(fmtDelta(900, 1000)).toBe("-0.10 KB");
  });

  it("returns em-dash for missing/new deltas", () => {
    expect(fmtDelta(null, 100)).toBe("—");
    expect(fmtDelta(100, null)).toBe("—");
  });

  it("formats percentages with sign and guards null/zero", () => {
    expect(fmtPct(110, 100)).toBe("+10.0%");
    expect(fmtPct(90, 100)).toBe("-10.0%");
    expect(fmtPct(null, 100)).toBe("—");
    expect(fmtPct(100, null)).toBe("—");
    expect(fmtPct(100, 0)).toBe("—");
  });

  it("formats deltas in bytes, keeping a zero delta bare", () => {
    // The floor is a byte count, so the growth held against it renders in bytes:
    // "+0.01 KB" drops the number that actually decides the verdict.
    expect(fmtDeltaBytes(411, 404)).toBe("+7 B");
    expect(fmtDeltaBytes(404, 404)).toBe("0 B");
    expect(fmtDeltaBytes(397, 404)).toBe("-7 B");
    expect(fmtDeltaBytes(null, 404)).toBe("—");
    expect(fmtDeltaBytes(404, null)).toBe("—");
  });

  it("falls back to · for an unknown status marker", () => {
    // buildRows only emits the known statuses, but the marker lookup is defensive.
    expect(rowCells({ status: "bogus", curr: null, prev: null }).icon).toBe("·");
  });

  it("labels an over-threshold row with its percentage", () => {
    // The label is what the reader sees instead of a bare marker, and it is the
    // only place the row's own percentage is shown.
    const row = { status: "over", curr: 120, prev: 100 };
    expect(rowCells(row).label).toBe("OVER +20.0%");
    expect(rowCells(row).currStr).toBe("0.12 KB");
    expect(rowCells(row).prevStr).toBe("0.10 KB");
  });
});

describe("check", () => {
  it("returns 0 when all bundles are within threshold", () => {
    const root = mkTmp();
    const content = BODY;
    const size = brotli(content);
    mkDist(root, { "a.min.js": content });
    expect(check(argsWithBaseline(root, { files: { "a.min.js": size } }), root)).toBe(
      0,
    );
  });

  it("returns 0 when a bundle exceeds the threshold", () => {
    // The breach is a policy call, not a broken check: the table has already
    // been written, so a non-zero exit here would only hide it from the PR
    // comment that follows. `--enforce` is the explicit opt-in.
    const root = mkTmp();
    const content = BODY;
    const size = brotli(content);
    mkDist(root, { "a.min.js": content });
    // baseline 20% smaller → 25% growth > 10%
    expect(
      check(
        argsWithBaseline(root, { files: { "a.min.js": Math.round(size * 0.8) } }),
        root,
      ),
    ).toBe(0);
  });

  it("returns non-zero when a bundle exceeds the threshold with --enforce", () => {
    const root = mkTmp();
    const content = BODY;
    const size = brotli(content);
    mkDist(root, { "a.min.js": content });
    const baseline = writeBaseline(root, {
      files: { "a.min.js": Math.round(size * 0.8) },
    });
    const over = check(BundleArgs(["--enforce", `--baseline=${baseline}`]), root);
    // 2 is the threshold-exit code, distinct from the 1 a malformed-args or
    // missing-dist failure uses.
    expect(over).toBe(2);
    // Within threshold: enforce changes nothing.
    const ok = check(
      BundleArgs([
        "--enforce",
        `--baseline=${writeBaseline(root, { files: { "a.min.js": size } })}`,
      ]),
      root,
    );
    expect(ok).toBe(0);
  });

  it("warns but returns 0 when a bundle is in the low-margin band", () => {
    const root = mkTmp();
    const content = BODY;
    const size = brotli(content);
    mkDist(root, { "a.min.js": content });
    // baseline 7% smaller → ~7.5% growth, inside the 5% low-margin band (not over)
    expect(
      check(
        argsWithBaseline(root, { files: { "a.min.js": Math.round(size * 0.93) } }),
        root,
      ),
    ).toBe(0);
  });

  it("honors an explicit --threshold", () => {
    const root = mkTmp();
    const content = BODY;
    const size = brotli(content);
    mkDist(root, { "a.min.js": content });
    // 25% growth but --threshold=30 → not over
    const args = BundleArgs([
      "--threshold=30",
      `--baseline=${writeBaseline(root, { files: { "a.min.js": Math.round(size * 0.8) } })}`,
    ]);
    expect(check(args, root)).toBe(0);
  });

  it("warns but returns 0 when there is no baseline", () => {
    const root = mkTmp();
    mkDist(root, { "a.min.js": "const x = 1;" });
    expect(check(BundleArgs([]), root)).toBe(0);
  });

  it("returns EXIT_NO_BASELINE when --enforce is passed without a baseline", () => {
    // --enforce is an explicit opt-in to a hard gate; skipping the gate
    // because the base wasn't captured is not "passing", and letting it
    // through silently would hide the gap from the PR. EXIT_NO_BASELINE
    // is its own code — distinct from the 1 (build error) that a
    // malformed flag produces — so the CI log can tell "no evidence"
    // from "evidence says over threshold".
    const root = mkTmp();
    mkDist(root, { "a.min.js": "const x = 1;" });
    expect(check(BundleArgs(["--enforce"]), root)).toBe(EXIT_NO_BASELINE);
  });

  it("renders the total row as em-dashes when the baseline records no sizes", () => {
    // A capture taken from a build that produced nothing has an empty files map:
    // every bundle reads "new" and the total has nothing to add up, so the
    // baseline cell must show "—" rather than a misleading 0.00 KB.
    const root = mkTmp();
    mkDist(root, { "a.min.js": BODY });
    const report = join(root, "report.md");
    const args = BundleArgs([
      `--baseline=${writeBaseline(root, { files: {} })}`,
      `--report=${report}`,
    ]);
    expect(check(args, root)).toBe(0);
    const total = fmtBytes(brotli(BODY));
    expect(readFileSync(report, "utf-8")).toContain(
      `**Total:** ${total} · **Δ** — (—) · 1 of 1 bundles changed`,
    );
    expect(readFileSync(report, "utf-8")).toContain(
      `| **Total** | **${total}** | **—** | **—** | **—** | |`,
    );
  });

  it("appends a Markdown summary when GITHUB_STEP_SUMMARY is set", () => {
    const root = mkTmp();
    const summary = join(root, "summary.md");
    const content = "const x = 1;".repeat(50);
    mkDist(root, { "a.min.js": content });
    const args = argsWithBaseline(root, { files: { "a.min.js": brotli(content) } });
    const prev = process.env.GITHUB_STEP_SUMMARY;
    process.env.GITHUB_STEP_SUMMARY = summary;
    try {
      // first call: summary file does not exist → catch branch; second: exists → append.
      expect(check(args, root)).toBe(0);
      expect(check(args, root)).toBe(0);
    } finally {
      if (prev === undefined) delete process.env.GITHUB_STEP_SUMMARY;
      else process.env.GITHUB_STEP_SUMMARY = prev;
    }
    expect(readFileSync(summary, "utf-8")).toContain("Bundle Size Check");
  });

  it("names the base and head commits in the report", () => {
    // The report is read out of the base branch's build, so the commit pair is
    // what tells the reader which two trees are being compared.
    const root = mkTmp();
    const content = BODY;
    mkDist(root, { "a.min.js": content });
    const report = join(root, "report.md");
    const args = BundleArgs([
      `--baseline=${writeBaseline(root, { files: { "a.min.js": brotli(content) } })}`,
      `--report=${report}`,
      "--base=239e0a2b1c2d3e4f",
      "--head=3374c53a1b2c3d4e",
    ]);
    expect(check(args, root)).toBe(0);
    const md = readFileSync(report, "utf-8");
    expect(md).toContain("Comparing base (239e0a2) to head (3374c53).");
  });

  it("shortens SHAs longer than seven characters", () => {
    // CI passes full 40-char SHAs; a reader only needs a unique prefix.
    expect(
      rangeLine(
        "98cc41ee67ab7a9ad03d01687db3cf14a54e858f",
        "19f86a90f24f72f4c9b81e4a77ac274087d2e2d5",
      ),
    ).toEqual(["Comparing base (98cc41e) to head (19f86a9)."]);
    expect(shortSha("98cc41e")).toBe("98cc41e");
    expect(shortSha("abcd1234")).toBe("abcd123");
    expect(shortSha("a")).toBe("a");
  });

  it("drops the comparison line when neither commit is given", () => {
    // A bare local run has no base/head pair.
    const root = mkTmp();
    const content = BODY;
    mkDist(root, { "a.min.js": content });
    const report = join(root, "report.md");
    const args = BundleArgs([
      `--baseline=${writeBaseline(root, { files: { "a.min.js": brotli(content) } })}`,
      `--report=${report}`,
    ]);
    expect(check(args, root)).toBe(0);
    expect(readFileSync(report, "utf-8")).not.toContain("Comparing base");
  });

  it("drops the comparison line when only one commit is given", () => {
    // One side empty means a substitution did not resolve — an unresolved ref,
    // or a step that lost its `run:` context. A partial range like
    // "base (?) to head (3374c53)" reads worse than no range, so the line is
    // suppressed rather than padded.
    const root = mkTmp();
    const content = BODY;
    mkDist(root, { "a.min.js": content });
    const report = join(root, "report.md");
    const args = BundleArgs([
      `--baseline=${writeBaseline(root, { files: { "a.min.js": brotli(content) } })}`,
      `--report=${report}`,
      "--base=",
      "--head=3374c53a1b2c3d4e",
    ]);
    expect(check(args, root)).toBe(0);
    const md = readFileSync(report, "utf-8");
    expect(md).not.toContain("Comparing base");
    expect(md).not.toContain("?");
  });

  it("compares against a custom baseline via --baseline", () => {
    const root = mkTmp();
    const content = BODY;
    const size = brotli(content);
    mkDist(root, { "a.min.js": content });
    // custom baseline 20% smaller → 25% growth > 10%.
    const customBaseline = join(root, "base-baseline.json");
    writeFileSync(
      customBaseline,
      JSON.stringify({ files: { "a.min.js": Math.round(size * 0.8) } }),
      "utf-8",
    );
    // Over threshold, so the verdict is recorded — the exit code stays 0.
    expect(check(BundleArgs([`--baseline=${customBaseline}`]), root)).toBe(0);
    expect(check(BundleArgs(["--enforce", `--baseline=${customBaseline}`]), root)).toBe(
      2,
    );
  });

  it("writes a collapsible Markdown report via --report", () => {
    const root = mkTmp();
    const content = BODY;
    const size = brotli(content);
    mkDist(root, { "a.min.js": content });
    const report = join(root, "report.md");
    const args = BundleArgs([
      `--baseline=${writeBaseline(root, { files: { "a.min.js": size } })}`,
      `--report=${report}`,
    ]);
    expect(check(args, root)).toBe(0);
    const md = readFileSync(report, "utf-8");
    expect(md).toContain("Bundle Size Check");
    expect(md).toContain("<details>");
    expect(md).toContain("📦 Per-bundle breakdown");
    expect(md).not.toContain("over threshold"); // nothing exceeds the threshold
  });

  it("publishes the report even when every verdict is over threshold", () => {
    // This is the CI ordering contract: the sticky comment is posted by a step
    // that runs after this one. If the exit code were non-zero, the shell would
    // abort before the comment was written and the table would stay on the
    // verdict from the last green run. The report file must exist either way.
    const root = mkTmp();
    const content = BODY;
    const size = brotli(content);
    mkDist(root, { "a.min.js": content, "b.min.css": content });
    const report = join(root, "report.md");
    const args = BundleArgs([
      `--baseline=${writeBaseline(root, {
        files: {
          "a.min.js": Math.round(size * 0.8),
          "b.min.css": Math.round(size * 0.8),
        },
      })}`,
      `--report=${report}`,
    ]);
    expect(check(args, root)).toBe(0);
    const md = readFileSync(report, "utf-8");
    expect(md).toContain("<b>2 over threshold</b>");
    // --enforce turns the same verdict into a non-zero exit, without losing
    // the already-written report.
    const enforced = check(
      BundleArgs(["--enforce", `--baseline=${args.baseline}`, `--report=${report}`]),
      root,
    );
    expect(enforced).toBe(2);
    expect(readFileSync(report, "utf-8")).toContain("<b>2 over threshold</b>");
  });

  it("flags over-threshold bundles in the report summary", () => {
    const root = mkTmp();
    const content = BODY;
    const size = brotli(content);
    mkDist(root, { "a.min.js": content });
    // baseline 20% smaller → 25% growth > 10%
    const report = join(root, "report.md");
    const args = BundleArgs([
      `--baseline=${writeBaseline(root, { files: { "a.min.js": Math.round(size * 0.8) } })}`,
      `--report=${report}`,
    ]);
    expect(check(args, root)).toBe(0);
    expect(readFileSync(report, "utf-8")).toContain("over threshold");
  });

  it("bolds the over-threshold count in the report summary with HTML", () => {
    const root = mkTmp();
    const content = BODY;
    const size = brotli(content);
    mkDist(root, { "a.min.js": content });
    const report = join(root, "report.md");
    const args = BundleArgs([
      `--baseline=${writeBaseline(root, { files: { "a.min.js": Math.round(size * 0.8) } })}`,
      `--report=${report}`,
    ]);
    expect(check(args, root)).toBe(0);
    expect(readFileSync(report, "utf-8")).toContain("<b>1 over threshold</b>");
  });

  it("reports the same size for banners that differ", () => {
    // The banner carries `git describe`, which is different in every checkout,
    // so two builds of identical code must not differ in size.
    const root = mkTmp();
    const body = "const x = 1;".repeat(200);
    const bannered = (v: string) => `/*! foliplus@${v} · a */

${body}`;
    const a = bannered("v0.3.1-127-g1a1bd10");
    const b = bannered("v0.3.1-128-g9b32ca3");
    const args = argsWithBaseline(root, { files: { "a.min.js": brotli(a) } });
    mkDist(root, { "a.min.js": b });
    expect(check(args, root)).toBe(0);
  });

  it("reports the same size for banners of different lengths", () => {
    const root = mkTmp();
    const body = "const x = 1;".repeat(200);
    const a = `/*! short */

${body}`;
    const b = `/*! a much longer version string */

${body}`;
    const args = argsWithBaseline(root, { files: { "a.min.js": brotli(a) } });
    mkDist(root, { "a.min.js": b });
    expect(check(args, root)).toBe(0);
  });

  it("reports an unwritable --report path without failing the run", () => {
    // A `--report` that resolves to an existing directory cannot be written.
    // The comparison itself already succeeded, so this must not change the
    // exit code or abort the check.
    const root = mkTmp();
    const content = BODY;
    const size = brotli(content);
    mkDist(root, { "a.min.js": content });
    const dir = join(root, "report-dir");
    mkdirSync(dir);
    const logs: string[] = [];
    const origErr = console.error;
    console.error = (...a) => logs.push(a.join(" "));
    try {
      const code = check(
        BundleArgs([
          `--baseline=${writeBaseline(root, { files: { "a.min.js": size } })}`,
          `--report=${dir}`,
        ]),
        root,
      );
      expect(code).toBe(0);
    } finally {
      console.error = origErr;
    }
    expect(logs.join(" ")).toContain("Cannot write");
    expect(logs.join(" ")).toContain(dir);
  });

  it("renders a baseline bundle that is missing from dist without failing", () => {
    const root = mkTmp();
    const content = BODY;
    const size = brotli(content);
    mkDist(root, { "a.min.js": content });
    // "gone.min.js" is in the baseline but no longer built.
    expect(
      check(
        argsWithBaseline(root, { files: { "a.min.js": size, "gone.min.js": 10 } }),
        root,
      ),
    ).toBe(0);
  });
});

describe("emit", () => {
  it("writes the current dist sizes to a file", () => {
    const root = mkTmp();
    const content = "export const a = 1;".repeat(50);
    mkDist(root, { "a.min.js": content });
    const path = join(root, "sizes.json");
    expect(emit(BundleArgs([`--emit=${path}`]), root)).toBe(0);
    expect(JSON.parse(readFileSync(path, "utf-8")).files["a.min.js"]).toBe(
      brotli(content),
    );
  });

  it("records the build tool versions alongside the sizes", () => {
    const root = mkTmp();
    const content = "export const a = 1;".repeat(50);
    mkDist(root, { "a.min.js": content });
    const path = join(root, "sizes.json");
    expect(emit(BundleArgs([`--emit=${path}`]), root)).toBe(0);
    const tools = JSON.parse(readFileSync(path, "utf-8")).tools;
    // Every build tool is recorded, and `esbuild` is resolvable at ROOT.
    expect(typeof tools.esbuild).toBe("string");
    for (const pkg of [
      "esbuild",
      "svgo",
      "postcss",
      "postcss-nesting",
      "autoprefixer",
      "browserslist",
    ]) {
      expect(tools).toHaveProperty(pkg);
    }
  });

  it("returns 1 when the dist directory has no bundles", () => {
    const root = mkTmp();
    mkdirSync(join(root, "foliplus", "dist"), { recursive: true });
    expect(emit(BundleArgs([`--emit=${join(root, "sizes.json")}`]), root)).toBe(1);
  });

  it("creates the parent directory when missing", () => {
    const root = mkTmp();
    const content = "export const a = 1;".repeat(50);
    mkDist(root, { "a.min.js": content });
    const path = join(root, "deep", "nested", "sizes.json");
    expect(emit(BundleArgs([`--emit=${path}`]), root)).toBe(0);
    expect(JSON.parse(readFileSync(path, "utf-8")).files["a.min.js"]).toBe(
      brotli(content),
    );
  });

  it("returns 1 and reports the error when the emit target is unwritable", () => {
    // Pointing `--emit` at a path that is a directory makes `writeFileSync`
    // throw. The CLI must exit non-zero instead of dumping a stack trace.
    const root = mkTmp();
    const content = "export const a = 1;".repeat(50);
    mkDist(root, { "a.min.js": content });
    const dir = join(root, "outdir");
    mkdirSync(dir);
    const logs: string[] = [];
    const origErr = console.error;
    console.error = (...a) => logs.push(a.join(" "));
    try {
      expect(emit(BundleArgs([`--emit=${dir}`]), root)).toBe(1);
    } finally {
      console.error = origErr;
    }
    expect(logs.join(" ")).toContain("Cannot write");
    expect(logs.join(" ")).toContain(dir);
  });
});

describe("toolVersion", () => {
  it("returns null for a package that is not installed at the root", () => {
    // `emit` records null for a tool the build no longer needs; the drift
    // warning reads "absent" for the same case.
    expect(toolVersion(mkTmp(), "esbuild")).toBeNull();
  });

  it("returns null when the manifest has no version field", () => {
    const root = mkTmp();
    mkdirSync(join(root, "node_modules", "esbuild"), { recursive: true });
    writeFileSync(join(root, "node_modules", "esbuild", "package.json"), "{}", "utf-8");
    expect(toolVersion(root, "esbuild")).toBeNull();
  });

  it("reads the version from the manifest", () => {
    const root = mkTmp();
    mkdirSync(join(root, "node_modules", "esbuild"), { recursive: true });
    writeFileSync(
      join(root, "node_modules", "esbuild", "package.json"),
      JSON.stringify({ name: "esbuild", version: "0.24.2" }),
      "utf-8",
    );
    expect(toolVersion(root, "esbuild")).toBe("0.24.2");
  });
});

describe("toolchain drift", () => {
  // The guard reads versions from ROOT (the real checkout), so a mismatch means
  // the baseline capture was built with a different toolchain.
  const liveVersion = (pkg: string) => {
    const v = join("node_modules", pkg, "package.json");
    return JSON.parse(readFileSync(v, "utf-8")).version;
  };

  // Runs check against a baseline and returns "[exit code]\n[console output]".
  const dist = (root: string, body = "const x = 1;".repeat(100)) => {
    const size = brotli(body);
    mkDist(root, { "a.min.js": body });
    return size;
  };

  it("compares an explicit null against the current version", () => {
    // `emit` records `null` for a tool the build no longer needs. Presence of the
    // key is what marks a tool as recorded, so `null → version` (the tool came
    // back into the build) must be flagged as well as a version bump.
    const root = mkTmp();
    const size = dist(root);
    const out = runCheck(root, {
      files: { "a.min.js": size },
      tools: { postcss: null },
    });
    expect(out).toContain("Build tools differ");
    expect(out).toContain("postcss null");
    expect(out).toContain(liveVersion("postcss"));
  });

  it("stays silent when the baseline records the same tool versions", () => {
    const root = mkTmp();
    const size = dist(root);
    const out = runCheck(root, {
      files: { "a.min.js": size },
      tools: { esbuild: liveVersion("esbuild") },
    });
    expect(out).not.toContain("Build tools differ");
  });

  it("flags a tool version the baseline captured differently", () => {
    const root = mkTmp();
    const size = dist(root);
    // A version the install cannot have resolved — drift must not depend on the
    // registry being live at the right minute.
    const out = runCheck(root, {
      files: { "a.min.js": size },
      tools: { postcss: "0.0.0-pre-drift" },
    });
    expect(out.split("\n")[0]).toBe("0");
    expect(out).toContain("Build tools differ");
    expect(out).toContain("postcss 0.0.0-pre-drift");
    expect(out).toContain(liveVersion("postcss"));
    expect(out).toContain("re-run the capture step");
  });

  it("counts a build tool that went missing as drift", () => {
    const root = mkTmp();
    const size = dist(root);
    const out = runCheck(root, {
      files: { "a.min.js": size },
      tools: { esbuild: "0.0.0-missing" },
    });
    expect(out).toContain("Build tools differ");
    expect(out).toContain("esbuild 0.0.0-missing");
  });

  it("lists every drifting tool in the warning", () => {
    const root = mkTmp();
    const size = dist(root);
    const out = runCheck(root, {
      files: { "a.min.js": size },
      tools: { postcss: "0.0.0-drift", autoprefixer: "0.0.0-drift" },
    });
    expect(out).toContain("postcss 0.0.0-drift");
    expect(out).toContain("autoprefixer 0.0.0-drift");
  });

  it("reads the build tools from a capture without a tools field", () => {
    const root = mkTmp();
    const size = dist(root);
    // A capture taken before the guard existed has no `tools` key at all.
    const out = runCheck(root, { files: { "a.min.js": size } });
    expect(out).not.toContain("Build tools differ");
  });

  it("does not flag a tool the baseline never recorded", () => {
    const root = mkTmp();
    const size = dist(root);
    // An empty tools map is a pre-guard capture; there is nothing to compare.
    const out = runCheck(root, { files: { "a.min.js": size }, tools: {} });
    expect(out).not.toContain("Build tools differ");
  });

  it("prints absent for a tool missing from the checkout", () => {
    // The drift line names the tool's current version — or "absent" when the
    // checkout no longer has it installed. toolVersion reads ROOT's
    // node_modules, so the failure is injected through JSON.parse: an esbuild
    // manifest that cannot be read resolves to null, which the drift line
    // renders as "absent" instead of → a version. The baseline file does not
    // carry the esbuild manifest marker, so it still parses normally.
    const root = mkTmp();
    const size = dist(root);
    const parse = JSON.parse;
    JSON.parse = ((text: string, ...rest: unknown[]) => {
      if (typeof text === "string" && /"name"\s*:\s*"esbuild"/.test(text)) {
        throw new Error("bad json");
      }
      return parse(text, ...(rest as any[]));
    }) as typeof JSON.parse;
    try {
      const out = runCheck(root, {
        files: { "a.min.js": size },
        tools: { esbuild: "0.0.0-absent" },
      });
      expect(out).toContain("esbuild 0.0.0-absent absent");
    } finally {
      JSON.parse = parse;
    }
  });
});

describe("failure listing", () => {
  // `check` prints the over-threshold rows as the reader's to-do list, so the
  // line must name the bundle and show the growth it measured.
  it("lists every over-threshold bundle with its growth", () => {
    const root = mkTmp();
    const body = BODY;
    const size = brotli(body);
    mkDist(root, { "a.min.js": body, "b.min.js": body });
    const out = runCheck(
      root,
      {
        files: {
          "a.min.js": Math.round(size * 0.8),
          "b.min.js": Math.round(size * 0.8),
        },
      },
      true,
    );
    // Without --enforce the breach is a verdict, not a failure.
    expect(out.split("\n")[0]).toBe("0");
    expect(out).toContain("bundle(s) exceeded threshold");
    expect(out).toContain("a.min.js");
    expect(out).toContain("b.min.js");
  });

  it("points the reader at --enforce rather than exiting", () => {
    // The non-enforce message must name the opt-in, or the reader cannot tell
    // that this run chose not to gate.
    const root = mkTmp();
    const body = BODY;
    const size = brotli(body);
    mkDist(root, { "a.min.js": body });
    const out = runCheck(root, { files: { "a.min.js": Math.round(size * 0.5) } }, true);
    expect(out.split("\n")[0]).toBe("0");
    expect(out).toContain("Use --enforce to fail the build.");
  });
});

// `--enforce` turns the same verdict into a gate. `runCheck` is the default
// (no gate); this is the same call with the flag on, so the two together pin
// the separation between the verdict and whether it fails the process.
const runEnforce = (root: string, data: unknown, ...extra: string[]): string => {
  const baseline = writeBaseline(root, data);
  const logs: string[] = [];
  const warn = console.warn;
  const log = console.log;
  const err = console.error;
  console.warn = (...a) => logs.push(a.join(" "));
  console.log = (...a) => logs.push(a.join(" "));
  console.error = (...a) => logs.push(a.join(" "));
  try {
    const code = check(
      BundleArgs([`--baseline=${baseline}`, "--enforce", ...extra]),
      root,
    );
    return `${String(code)}\n${logs.join("\n")}`;
  } finally {
    console.warn = warn;
    console.log = log;
    console.error = err;
  }
};

// A growth pair built from the real brotli size, not a guessed byte count: a
// baseline a tenth of the real output reads as a bundle that vanished rather
// than as growth, so the percentage the threshold is applied to would be wrong.
const growDist = (root: string, factor: number) => {
  const curr = brotli(BODY);
  mkDist(root, { "a.min.js": BODY });
  return { files: { "a.min.js": Math.max(1, Math.round(curr * (1 - factor))) } };
};

// These tests spawn a node process or compress a megabyte of data, so they are
// far slower than the in-process cases. Under the full suite's parallel load
// the default 5 s budget was not enough, and the failure said nothing about the
// script. The assertions are unchanged; only the budget is wider.
const SLOW = 60000;

// Runs the checked-in script as CI does. Hoisted so the exit-code tests can
// compare the real process status, not the value `check` returns.
const runProcess = (root: string, ...argv: string[]) =>
  spawnSync(
    process.execPath,
    ["script/build/bundle-size-check.mjs", `--root=${root}`, ...argv],
    { cwd: process.cwd(), encoding: "utf-8" },
  );

describe("threshold and enforce", () => {
  // The two switches are independent: `--threshold` picks the verdict,
  // `--enforce` picks whether it gates. Cover both directions of each so the
  // flags cannot silently ignore each other.
  it("admits growth inside an explicit threshold even under --enforce", () => {
    // If `--enforce` were ignored the run would still exit 0, and if
    // `--threshold` were ignored it would exit 2 — the growth below sits between
    // the default 10% and the explicit 20%, so only the explicit bar admits it.
    // Either flag silently dropped and this would catch it. The cut is large
    // enough in bytes that the absolute floor is not what admits it.
    const root = mkTmp();
    const data = growDist(root, 0.12);
    const a = runEnforce(root, data, "--threshold=20");
    expect(a.split("\n")[0]).toBe("0");
    expect(a).toContain("All bundles within threshold.");
  });

  it("fails under --enforce when an explicit threshold is exceeded", () => {
    // A 25% cut grows the bundle by ~33%: past the raised 20% bar. Paired with
    // the test above — which admits a growth the default 10% would reject — it
    // is what pins the explicit threshold as the bar that is applied.
    const root = mkTmp();
    const data = growDist(root, 0.25);
    const a = runEnforce(root, data, "--threshold=20");
    expect(a.split("\n")[0]).toBe("2");
    expect(a).toContain("exceeded threshold");
  });

  it("does not gate the same breach without --enforce", () => {
    // Same growth as above with the flag off: the verdict is unchanged, only
    // the exit code differs. Together with the test above it pins the
    // separation between a verdict and a gate.
    const root = mkTmp();
    const data = growDist(root, 0.25);
    const a = runCheck(root, data, true);
    expect(a.split("\n")[0]).toBe("0");
    expect(a).toContain("exceeded threshold");
  });

  it(
    "distinguishes the three exit codes end to end",
    () => {
      // 0 = a verdict, 2 = the build chose to gate on it, 1 = the tool cannot
      // run. One shared code would make a malformed flag and a real breach read
      // alike, so all three are exercised from the same dist tree. The baseline
      // must hold a size close to the real brotli output: a tiny baseline turns
      // the same breach into a thousands-percent growth, which would make the
      // assertion measure arithmetic instead of the gate.
      const root = mkTmp();
      mkDist(root, { "a.min.js": BODY });
      const baseline = writeBaseline(root, {
        files: { "a.min.js": Math.round(brotli(BODY) * 0.75) },
      });
      const verdict = runProcess(root, `--baseline=${baseline}`);
      const gated = runProcess(root, `--baseline=${baseline}`, "--enforce");
      const broken = runProcess(root, "--threshold=abc");
      expect(verdict.status).toBe(0); // no --enforce: the verdict does not gate
      expect(gated.status).toBe(2); // --enforce: the same verdict does
      expect(broken.status).toBe(1); // malformed flag: the run never started
      expect(verdict.status).not.toBe(gated.status);
      expect(broken.status).not.toBe(gated.status);
    },
    SLOW,
  );
});

describe("absolute floor", () => {
  // The gate needs both bars crossed. The buildRows cases pin the rule on exact
  // numbers; the `check` cases pin it through the exit code `--enforce`
  // produces, which is what the CI gate step actually reads.
  //
  // TINY_BASE is what the smallest JS bundle (foliplus-ScaleControl.min.js)
  // measured before #389: the base side of the +33 B / +8.9% growth that put a
  // percentage-only bar in play. main carries the golfed 404 B.
  const TINY_BASE = 371;

  it("does not flag a small bundle that breaches the percent but not the bytes", () => {
    // +33 B on 371 B is +8.9%: a sub-threshold percentage that the old rule
    // reported as "8.9% growth (1.1% margin left)" and pushed into renaming
    // identifiers. It is neither over nor in the low-margin band now.
    const rows = buildRows(
      { "a.min.js": TINY_BASE + 33 },
      { files: { "a.min.js": TINY_BASE } },
      10,
    );
    const r = rows[0];
    expect(r.pct!.toFixed(1)).toBe("8.9");
    expect(r.status).toBe("trivial");
    expect(r.over).toBe(false);
    expect(r.material).toBe(false);
  });

  it("keeps a small bundle red once the byte growth clears the floor", () => {
    const rows = buildRows(
      { "a.min.js": TINY_BASE + MIN_GROWTH_BYTES + 1 },
      { files: { "a.min.js": TINY_BASE } },
      10,
    );
    expect(rows[0].status).toBe("over");
  });

  it("gates on the byte strictly above the floor, not at it", () => {
    // A 1.28 KB bundle: 10% growth is exactly the floor, so here the two bars
    // move together and the boundary is readable as one number.
    const base = MIN_GROWTH_BYTES * 10;
    const over = (delta: number) =>
      buildRows({ "a.min.js": base + delta }, { files: { "a.min.js": base } }, 10)[0]
        .over;
    expect(over(MIN_GROWTH_BYTES)).toBe(false);
    expect(over(MIN_GROWTH_BYTES + 1)).toBe(true);
  });

  it("does not gate a shrink however large it is", () => {
    // Shrinking is never a breach, and the floor must not turn a large
    // decrease into one.
    const rows = buildRows({ "a.min.js": 0 }, { files: { "a.min.js": 400000 } }, 10);
    expect(rows[0].over).toBe(false);
    expect(rows[0].status).toBe("down");
  });

  it("keeps a large bundle red on a large growth", () => {
    // The other direction of the rule: the floor must not read as "anything
    // under 128 B is fine", i.e. it must not disable the gate for big bundles.
    // The baseline is the largest bundle main carries (foliplus-common.min.js).
    const prev = 21422;
    const rows = buildRows(
      { "a.min.js": prev + 300000 },
      { files: { "a.min.js": prev } },
      10,
    );
    const r = rows[0];
    expect(r.status).toBe("over");
    expect(r.delta).toBe(300000);
    expect(r.pct).toBeGreaterThan(10);
  });

  it("exits 0 under --enforce for a sub-floor growth, and says why", () => {
    // The green half of the gate. The same input exits 2 before the floor
    // existed, because the growth below breaches the percentage alone — the
    // assertion pins that it really does, so only the new absolute bar keeps
    // the exit code at 0.
    const root = mkTmp();
    const body = payload(460);
    const size = brotli(body);
    const delta = Math.round(MIN_GROWTH_BYTES / 2);
    const base = Math.max(1, size - delta);
    mkDist(root, { "a.min.js": body });
    expect(
      (delta / base) * 100,
      "the fixture must actually breach the percent",
    ).toBeGreaterThan(10);

    const out = runEnforce(root, { files: { "a.min.js": base } });
    expect(out.split("\n")[0]).toBe("0");
    expect(out).toContain("below the absolute bar");
    expect(out).toContain("a.min.js");
    // The bar is stated in bytes, so the growth it was held against is too.
    expect(out).toMatch(/a\.min\.js: \+\d+ B \(/);
    // Neither the breach listing nor the "almost there" warning may fire — that
    // pair is what reads as "fix this" to the next person.
    expect(out).not.toContain("exceeded threshold");
    expect(out).not.toContain("margin left");
    expect(out).toContain("All bundles within threshold.");
  });

  it(
    "still exits 2 under --enforce when a bundle grows by hundreds of kilobytes",
    () => {
      // The red half of the gate: the floor must not have turned the check into
      // a rubber stamp. `payload` is incompressible, so a 1 MB source is a ~800
      // KB bundle and the baseline cut below is a ~240 KB growth. Two brotli
      // passes over that data make this the slowest test in the file.
      const root = mkTmp();
      const big = payload(1_000_000);
      const size = brotli(big);
      const base = Math.round(size * 0.7);
      expect(size - base, "the fixture must really be a large growth").toBeGreaterThan(
        100000,
      );
      mkDist(root, { "big.min.js": big });

      const out = runEnforce(root, { files: { "big.min.js": base } });
      expect(out.split("\n")[0]).toBe("2");
      expect(out).toContain("exceeded threshold");
      expect(out).toContain("big.min.js");
    },
    SLOW,
  );

  it("exits 2 under --enforce when a small bundle clears both bars", () => {
    // The floor must not read as "small bundles are exempt". A ~400 B bundle
    // growing by half its size is +200 B and +100% — both bars cross and the
    // gate fires exactly as it would for a large bundle.
    const root = mkTmp();
    const body = payload(400);
    mkDist(root, { "a.min.js": body });
    const size = brotli(body);
    const base = Math.max(1, Math.round(size * 0.5));
    const delta = size - base;
    expect(delta, "the fixture must really clear the byte floor").toBeGreaterThan(
      MIN_GROWTH_BYTES,
    );
    expect(
      (delta / base) * 100,
      "the fixture must really breach the percent",
    ).toBeGreaterThan(10);

    const out = runEnforce(root, { files: { "a.min.js": base } });
    expect(out.split("\n")[0]).toBe("2");
    expect(out).toContain("exceeded threshold");
    expect(out).toContain("a.min.js");
  });

  it("states both bars in the report so a reader sees why nothing was gated", () => {
    const root = mkTmp();
    const body = payload(460);
    mkDist(root, { "a.min.js": body });
    const report = join(root, "report.md");
    const args = BundleArgs([
      `--baseline=${writeBaseline(root, {
        files: { "a.min.js": brotli(body) - Math.round(MIN_GROWTH_BYTES / 2) },
      })}`,
      `--report=${report}`,
    ]);
    expect(check(args, root)).toBe(0);
    const md = readFileSync(report, "utf-8");
    expect(md).toContain(`threshold: 10%, floor: ${MIN_GROWTH_BYTES} B`);
    expect(md).toContain("crosses **both** bars");
    expect(md).toContain("trivial");
  });
});

describe("cli entry point", () => {
  // Runs the checked-in script as the CI does. These cover the part of the file
  // the unit tests cannot reach: the `if (isMain)` guard, the real dist scan, and
  // the missing-baseline path. `--root` is the only thing varied — it points at
  // a scratch tree that is a git checkout for the script but has no node_modules,
  // so an unresolvable tool exercises the catch in `toolVersion`.
  const run = (root: string, ...argv: string[]) =>
    runProcess(root, ...(argv.length ? argv : ["--baseline=absent.json"]));

  const SCRIPT = resolve(process.cwd(), "script", "build", "bundle-size-check.mjs");

  it("runs main() when launched directly as a script", async () => {
    const exit = trapExit();
    await expect(
      runCli("#script/build/bundle-size-check.mjs", ["node", SCRIPT, "--help"]),
    ).rejects.toThrow("exit:0");
    expect(exit).toHaveBeenCalledWith(0);
  });

  it(
    "exits 0 and renders the sizes when no baseline exists",
    () => {
      const root = mkTmp();
      mkDist(root, { "a.min.js": "const x = 1;" });
      const res = run(root);
      expect(res.status).toBe(0);
      expect(res.stdout).toContain("Bundle Sizes");
      expect(res.stdout).toContain("a.min.js");
      expect(res.stderr).toContain("No baseline provided");
    },
    SLOW,
  );

  it(
    "exits 4 when --enforce is passed without a baseline",
    () => {
      // --enforce is an explicit opt-in to a hard gate; skipping the gate
      // because the base wasn't captured is not "passing", and letting it
      // through silently would hide the gap from the PR. EXIT_NO_BASELINE
      // is its own code — distinct from the 1 (build error) that a
      // malformed flag produces — so the CI log can tell "no evidence"
      // from "evidence says over threshold".
      const root = mkTmp();
      mkDist(root, { "a.min.js": "const x = 1;" });
      const res = runProcess(root, "--enforce");
      expect(res.status).toBe(4);
      expect(res.stderr).toContain("no --baseline passed under --enforce");
    },
    SLOW,
  );

  it(
    "reports the breach and exits 0 without --enforce",
    () => {
      const root = mkTmp();
      mkDist(root, { "a.min.js": BODY });
      // A 20% baseline cut is a real breach on both bars; what varies is whether
      // it gates the process. The verdict is printed to stderr either way, which
      // is what the CI reads.
      const baseline = join(root, "base.json");
      writeFileSync(
        baseline,
        JSON.stringify({ files: { "a.min.js": Math.round(brotli(BODY) * 0.8) } }),
        "utf-8",
      );
      const res = run(root, `--baseline=${baseline}`);
      expect(res.status).toBe(0);
      expect(res.stderr).toContain("exceeded threshold");
      expect(res.stderr).toContain("--enforce");
    },
    SLOW,
  );

  it(
    "exits non-zero on a breach when --enforce is passed",
    () => {
      // `--enforce` is the explicit opt-in the workflow gate step uses. A breach
      // without it must not abort a job, because the sticky comment is a later
      // step in that same job and would never be written.
      const root = mkTmp();
      mkDist(root, { "a.min.js": BODY });
      const baseline = join(root, "base.json");
      writeFileSync(
        baseline,
        JSON.stringify({ files: { "a.min.js": Math.round(brotli(BODY) * 0.8) } }),
        "utf-8",
      );
      const res = run(root, `--baseline=${baseline}`, "--enforce");
      expect(res.status).toBe(2);
      expect(res.stderr).toContain("the build fails here");
    },
    SLOW,
  );

  it(
    "exits 1 without running when an argument is malformed",
    () => {
      // The comparison must not happen at all: running with a coerced default
      // would report a verdict at the wrong threshold. The usage block is
      // printed so the reader can fix the invocation.
      const root = mkTmp();
      mkDist(root, { "a.min.js": "const x = 1;" });
      const res = run(root, "--threshold=abc");
      expect(res.status).toBe(1);
      expect(res.stderr).toContain("must be a number");
      expect(res.stderr).toContain("Usage:");
      expect(res.stderr).not.toContain("Bundle Size Check");
    },
    SLOW,
  );

  it("treats an unreadable tool manifest as absent, not fatal", () => {
    // `toolVersion` guards `JSON.parse`; the guard must not take the run down.
    // A real malformed manifest cannot be produced here — `toolVersion` reads
    // from the checkout's own node_modules — so the throw is injected.
    const parse = JSON.parse;
    JSON.parse = () => {
      throw new Error("bad json");
    };
    try {
      expect(toolVersion(process.cwd(), "esbuild")).toBeNull();
    } finally {
      JSON.parse = parse;
    }
  });

  it("--help exits 0 via main() without spawning a process", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const exit = vi
      .spyOn(process, "exit")
      .mockImplementation((code?: string | number | null | undefined) => {
        throw new Error(`exit:${code}`);
      });
    expect(() => main(["--help"])).toThrow("exit:0");
    expect(exit).toHaveBeenCalledWith(0);
    expect(log.mock.calls.join("\n")).toContain("Usage:");
  });

  it("malformed flags exit 1 via main() before any comparison", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const exit = vi
      .spyOn(process, "exit")
      .mockImplementation((code?: string | number | null | undefined) => {
        throw new Error(`exit:${code}`);
      });
    const root = mkTmp();
    mkDist(root, { "a.min.js": "const x = 1;" });
    expect(() => main([`--root=${root}`, "--threshold=abc"])).toThrow("exit:1");
    expect(exit).toHaveBeenCalledWith(1);
    expect(error.mock.calls.join("\n")).toContain("must be a number");
  });

  it("defaults --root to the checkout and lists sizes when nothing to diff", ({
    skip,
  }) => {
    if (!distReady) {
      skip("no foliplus/dist build present");
    }
    // `node script/bundle-size-check.mjs` without --root reads the checkout's
    // own dist; without a --baseline that is a bare size listing, which exits
    // 0 regardless of what the dist holds. Same shape as the Makefile target.
    const exit = vi
      .spyOn(process, "exit")
      .mockImplementation((code?: string | number | null | undefined) => {
        throw new Error(`exit:${code}`);
      });
    // devDist:false — the real dist may carry a dev marker; this case is the
    // bare-listing verdict, not the guard (which has its own cases below).
    expect(() => main([], { devDist: false })).toThrow("exit:0");
    expect(exit).toHaveBeenCalledWith(0);
    // The checkout's real dist (1.7 MB) is brotli-compressed at quality 11 by
    // the scan: 4.7 s single-file under coverage, 38.1 s in a loaded full-suite
    // run (junit) — it exceeded the previous 30 s budget there. That is
    // measurement cost, not a hang, so the budget carries the measured ceiling.
  }, 120_000);

  it("--emit captures sizes to the target file via main()", () => {
    const root = mkTmp();
    mkDist(root, { "a.min.js": "const x = 1;" });
    const out = join(root, "base.json");
    const exit = vi
      .spyOn(process, "exit")
      .mockImplementation((code?: string | number | null | undefined) => {
        throw new Error(`exit:${code}`);
      });
    expect(() => main([`--root=${root}`, `--emit=${out}`])).toThrow("exit:0");
    expect(exit).toHaveBeenCalledWith(0);
    expect(existsSync(out)).toBe(true);
  });

  it("a threshold breach exits 2 via main() under --enforce", () => {
    const root = mkTmp();
    mkDist(root, { "a.min.js": BODY });
    const baseline = writeBaseline(root, {
      files: { "a.min.js": Math.round(brotli(BODY) * 0.8) },
    });
    const exit = vi
      .spyOn(process, "exit")
      .mockImplementation((code?: string | number | null | undefined) => {
        throw new Error(`exit:${code}`);
      });
    expect(() =>
      main([`--root=${root}`, `--baseline=${baseline}`, "--enforce"]),
    ).toThrow("exit:2");
    expect(exit).toHaveBeenCalledWith(2);
  });
});

describe("baselineStaleProblems", () => {
  // The diff only means something when the baseline was captured from the same
  // dist the check reads and the dist was built from the sources under review.
  // These cases drive the detector directly (deps.manifest seam) so they do not
  // depend on the real checkout's build state. sourceHash and buildVersion are
  // read from the live helpers so the tests are honest about what "fresh" means.
  const LIVE_VERSION = resolveVersion();

  it("is silent when the baseline names every bundle and the manifest is fresh", () => {
    const root = mkTmp();
    expect(
      baselineStaleProblems(
        { files: { "a.min.js": 10 } },
        { "a.min.js": 10 },
        {
          root,
          manifest: { sourceHash: computeSourceHash(root), buildVersion: LIVE_VERSION },
        },
      ),
    ).toEqual([]);
  });

  it("names a bundle the baseline never captured", () => {
    // A "new" row never gates (no baseline byte count to grow past), so a real
    // component addition would skip the gate unless the staleness detector
    // names it. The message lists the offending bundle so the reader can
    // re-capture rather than re-derive which one drifted.
    const root = mkTmp();
    const problems = baselineStaleProblems(
      { files: { "a.min.js": 10 } },
      { "a.min.js": 10, "foliplus-LocateControl.min.js": 20 },
      {
        root,
        manifest: { sourceHash: computeSourceHash(root), buildVersion: LIVE_VERSION },
      },
    );
    expect(problems.length).toBe(1);
    expect(problems[0]).toContain("baseline is missing 1 bundle");
    expect(problems[0]).toContain("foliplus-LocateControl.min.js");
    expect(problems[0]).toContain("--emit=");
  });

  it("names every missing bundle, not just the first", () => {
    const root = mkTmp();
    const problems = baselineStaleProblems(
      { files: { "a.min.js": 10 } },
      { "a.min.js": 10, "b.min.js": 20, "c.min.css": 30 },
      {
        root,
        manifest: { sourceHash: computeSourceHash(root), buildVersion: LIVE_VERSION },
      },
    );
    expect(problems.length).toBe(1);
    expect(problems[0]).toContain("b.min.js");
    expect(problems[0]).toContain("c.min.css");
  });

  it("treats a bundle the baseline has but the dist lost as a missing row, not staleness", () => {
    // The reverse direction is the honest "missing" row the table already
    // shows; flagging it here would be redundant with the table's own verdict.
    const root = mkTmp();
    expect(
      baselineStaleProblems(
        { files: { "a.min.js": 10, "b.min.js": 20 } },
        { "a.min.js": 10 },
        {
          root,
          manifest: { sourceHash: computeSourceHash(root), buildVersion: LIVE_VERSION },
        },
      ),
    ).toEqual([]);
  });

  it("flags a manifest whose sourceHash does not match the current tree", () => {
    // The bytes being measured are not the bytes of the tree under review —
    // the diff would compare a stale build against a fresh baseline.
    const root = mkTmp();
    const problems = baselineStaleProblems(
      { files: { "a.min.js": 10 } },
      { "a.min.js": 10 },
      {
        root,
        manifest: { sourceHash: "b".repeat(64), buildVersion: LIVE_VERSION },
      },
    );
    expect(problems.length).toBe(1);
    expect(problems[0]).toContain("different source tree");
    expect(problems[0]).toContain("sourceHash");
    expect(problems[0]).toContain("npm run build");
  });

  it("skips the sourceHash check when the manifest has no sourceHash (older build)", () => {
    // An older build script wrote no sourceHash — that is a tooling-gap
    // signal, not a staleness signal, and the size read below is still the
    // measurement of record.
    const root = mkTmp();
    expect(
      baselineStaleProblems(
        { files: { "a.min.js": 10 } },
        { "a.min.js": 10 },
        { root, manifest: { buildVersion: LIVE_VERSION } },
      ),
    ).toEqual([]);
  });

  it("flags a manifest whose buildVersion does not match this checkout", () => {
    const root = mkTmp();
    const problems = baselineStaleProblems(
      { files: { "a.min.js": 10 } },
      { "a.min.js": 10 },
      {
        root,
        manifest: { sourceHash: computeSourceHash(root), buildVersion: "0.0.0-other" },
      },
    );
    expect(problems.length).toBe(1);
    expect(problems[0]).toContain("built as 0.0.0-other");
    expect(problems[0]).toContain("npm run build");
  });

  it("skips both source-drift checks when there is no manifest (bare baseline capture)", () => {
    // CI captures the base branch in a detached worktree that has no
    // manifest at all — that is not stale, it is the expected shape.
    const root = mkTmp();
    expect(
      baselineStaleProblems(
        { files: { "a.min.js": 10 } },
        { "a.min.js": 10 },
        { root, manifest: null },
      ),
    ).toEqual([]);
  });

  it("reports both drift classes together when both apply", () => {
    const root = mkTmp();
    const problems = baselineStaleProblems(
      { files: { "a.min.js": 10 } },
      { "a.min.js": 10, "b.min.js": 20 },
      {
        root,
        manifest: { sourceHash: computeSourceHash(root), buildVersion: "0.0.0-other" },
      },
    );
    expect(problems.length).toBe(2);
    expect(problems[0]).toContain("baseline is missing");
    expect(problems[1]).toContain("built as");
  });

  it("tolerates a baseline without a files field (pre-emit capture)", () => {
    // A baseline capture predating the files schema has no recorded bundles, so
    // every bundle in the dist reads as missing — the check must not crash, and
    // the honest answer is the drift warning (the reader re-captures).
    const root = mkTmp();
    const problems = baselineStaleProblems(
      {},
      { "a.min.js": 10 },
      {
        root,
        manifest: { sourceHash: computeSourceHash(root), buildVersion: LIVE_VERSION },
      },
    );
    expect(problems.length).toBe(1);
    expect(problems[0]).toContain("baseline is missing 1 bundle");
  });
});

describe("check() baseline-staleness integration", () => {
  // The detector runs inside check() so a stale baseline is named at the same
  // moment the verdict is published, not in a separate step the author might
  // not read. --enforce decides whether it gates.
  it("warns on a baseline missing a bundle the dist has, but does not gate without --enforce", () => {
    const root = mkTmp();
    const body = BODY;
    const size = brotli(body);
    mkDist(root, { "a.min.js": body, "foliplus-LocateControl.min.js": body });
    const out = runCheck(root, { files: { "a.min.js": size } }, true);
    expect(out.split("\n")[0]).toBe("0");
    expect(out).toContain("baseline is missing");
    expect(out).toContain("foliplus-LocateControl.min.js");
  });

  it("fails under --enforce when the baseline is missing a bundle", () => {
    // A silent skip under --enforce would be a gate that does not gate, so the
    // same drift that warns in report mode must fail here. EXIT_NO_BASELINE (4)
    // rather than EXIT_THRESHOLD (2): the evidence is missing, not "over".
    const root = mkTmp();
    const body = BODY;
    const size = brotli(body);
    mkDist(root, { "a.min.js": body, "foliplus-LocateControl.min.js": body });
    const out = runEnforce(root, { files: { "a.min.js": size } });
    expect(out.split("\n")[0]).toBe("4");
    expect(out).toContain("baseline is missing");
    expect(out).toContain("foliplus-LocateControl.min.js");
  });

  it("stays silent when the baseline names every bundle and there is no manifest", () => {
    // Happy path: no drift, no manifest (bare baseline capture) -> no warnings,
    // exit 0, and the size verdict is the only thing printed.
    const root = mkTmp();
    const body = BODY;
    const size = brotli(body);
    mkDist(root, { "a.min.js": body });
    const out = runCheck(root, { files: { "a.min.js": size } }, true);
    expect(out.split("\n")[0]).toBe("0");
    expect(out).not.toContain("baseline is missing");
    expect(out).not.toContain("different source tree");
  });
});

describe("readManifest (no deps.manifest seam)", () => {
  // Covers the real filesystem read path: when deps.manifest is not injected,
  // the detector reads <root>/foliplus/dist/manifest.json directly.
  it("returns the parsed manifest when the file exists and is valid JSON", () => {
    const root = mkTmp();
    const dir = join(root, "foliplus", "dist");
    mkdirSync(dir, { recursive: true });
    const manifest = { sourceHash: "a".repeat(64), buildVersion: "1.0.0" };
    writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest), "utf-8");
    // Driven through baselineStaleProblems without deps.manifest override, so
    // readManifest reads the real file we just wrote.
    const problems = baselineStaleProblems(
      { files: { "a.min.js": 10 } },
      { "a.min.js": 10 },
      { root },
    );
    // The manifest's sourceHash and buildVersion both mismatch the real tree,
    // so the detector names both.
    expect(problems.length).toBe(2);
    expect(problems[0]).toContain("different source tree");
    expect(problems[1]).toContain("built as 1.0.0");
  });

  it("returns null (and is silent) when the manifest does not exist", () => {
    const root = mkTmp();
    mkdirSync(join(root, "foliplus", "dist"), { recursive: true });
    expect(
      baselineStaleProblems(
        { files: { "a.min.js": 10 } },
        { "a.min.js": 10 },
        { root },
      ),
    ).toEqual([]);
  });

  it("returns null (and is silent) when the manifest is malformed JSON", () => {
    // A partial/interrupted build can leave a truncated manifest — readManifest
    // catches the JSON.parse throw and returns null, which the detector treats
    // as "no manifest" rather than as a hard failure.
    const root = mkTmp();
    const dir = join(root, "foliplus", "dist");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "manifest.json"), "{ sourceHash: truncated", "utf-8");
    expect(
      baselineStaleProblems(
        { files: { "a.min.js": 10 } },
        { "a.min.js": 10 },
        { root },
      ),
    ).toEqual([]);
  });
});
