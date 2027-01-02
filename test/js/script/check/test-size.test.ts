// test/js/script/check/test-size — the JS test-file size guard.
//
// The rule: every test/js/**/*.test.ts stays at or under the 1200-line
// threshold. Oversized files must be on the guard's burn-down allowlist, each
// entry naming the split card that removes it. checkSize() is pure over an
// injected (file, lines) tree, so these feed a synthetic tree without touching
// disk and pin the three verdicts: an unlisted oversized file is red, an
// allowlisted oversized file is quiet, and the guard's path normalisation maps
// an absolute path back to its test/js/ key.
import { describe, expect, it, vi } from "vitest";
import {
  SUPPORT_LIMIT,
  TEST_LIMIT,
  checkSize,
  checkSupportSize,
  entriesWithoutCard,
  listTestFiles,
  main,
  remainingAllowlist,
  staleAllowlist,
  staleSupportAllowlist,
  supportEntriesWithoutCard,
} from "#script/check/test-size.mjs";

describe("checkSize", () => {
  it("reports an unlisted oversized file as red", () => {
    const bad = checkSize(
      [{ file: "test/js/ui/listbox.test.ts", lines: TEST_LIMIT + 1 }],
      {},
    );
    expect(bad).toHaveLength(1);
    expect(bad[0].file).toBe("ui/listbox.test.ts");
    expect(bad[0].lines).toBe(TEST_LIMIT + 1);
  });

  it("keeps an allowlisted oversized file quiet", () => {
    // The file is over the cap, but the allowlist carries its split card, so
    // the guard stays green until the split lands and the entry is deleted.
    const bad = checkSize(
      [{ file: "test/js/ui/listbox.test.ts", lines: TEST_LIMIT + 500 }],
      { "ui/listbox.test.ts": "split pending" },
    );
    expect(bad).toEqual([]);
  });

  it("keeps a file at or under the cap quiet", () => {
    expect(
      checkSize([{ file: "test/js/ui/listbox.test.ts", lines: TEST_LIMIT }], {}),
    ).toEqual([]);
  });

  it("normalises an absolute path back to its test/js/ key", () => {
    // A real caller walks the tree and yields absolute paths; the guard keys
    // its allowlist on the repo-relative test/js/ form, so an absolute path
    // must not escape the allowlist and trip a false red.
    const bad = checkSize(
      [
        {
          file: "/abs/repo/test/js/core/layer/folderView.test.ts",
          lines: TEST_LIMIT + 1,
        },
      ],
      { "core/layer/folderView.test.ts": "split pending" },
    );
    expect(bad).toEqual([]);
  });

  it("collapses dot segments before matching the entry", () => {
    // The walk can hand a path with ".." in it and the injection helper can
    // hand a relative one; both must resolve to the same allowlist key.
    const bad = checkSize(
      [
        {
          file: "/abs/repo/test/js/ui/../ui/listbox.test.ts",
          lines: TEST_LIMIT + 1,
        },
      ],
      { "ui/listbox.test.ts": "split pending" },
    );
    expect(bad).toEqual([]);
  });

  it("still cuts at the marker for an outside path that contains it", () => {
    // Historical behavior: the fallback is marker-based, so an out-of-tree
    // path that happens to contain `test/js/` loses its prefix. Pinned so the
    // comment and the code cannot drift apart.
    const bad = checkSize(
      [{ file: "/elsewhere/test/js/ui/listbox.test.ts", lines: TEST_LIMIT + 1 }],
      {},
    );
    expect(bad.map(b => b.file)).toEqual(["ui/listbox.test.ts"]);
  });

  it("keeps a path with no test/js/ marker as-is", () => {
    // Defensive: a caller may hand a path outside the mirror root; the key then
    // stays the slash-normalized path instead of collapsing to an empty suffix.
    const bad = checkSize(
      [{ file: "/abs/elsewhere.test.ts", lines: TEST_LIMIT + 1 }],
      {},
    );
    expect(bad.map(b => b.file)).toEqual(["/abs/elsewhere.test.ts"]);
  });

  it("splits several oversized files, listing each unlisted one", () => {
    const bad = checkSize(
      [
        { file: "test/js/a.test.ts", lines: TEST_LIMIT + 1 },
        { file: "test/js/b.test.ts", lines: TEST_LIMIT },
        { file: "test/js/c.test.ts", lines: TEST_LIMIT + 99 },
      ],
      {},
    );
    expect(bad.map(b => b.file)).toEqual(["a.test.ts", "c.test.ts"]);
  });
});

describe("entriesWithoutCard", () => {
  it("flags a burn-down reason with no split card", () => {
    expect(entriesWithoutCard({ "a.test.ts": "split pending" })).toEqual(["a.test.ts"]);
  });

  it("accepts a reason naming a real card", () => {
    expect(
      entriesWithoutCard({ "a.test.ts": "split pending - blocked by #1284" }),
    ).toEqual([]);
  });

  it("checks the card FORMAT only: existence is an owner-review boundary", () => {
    // The guard is offline, so it cannot resolve a GitHub id. #0 and a huge
    // number pass by design; prose without a number still fails.
    expect(entriesWithoutCard({ "a.test.ts": "split - #0" })).toEqual([]);
    expect(entriesWithoutCard({ "a.test.ts": "split - #999999" })).toEqual([]);
    expect(entriesWithoutCard({ "a.test.ts": "split - alias matrix" })).toEqual([
      "a.test.ts",
    ]);
  });

  it("names every cardless entry in allowlist order", () => {
    expect(
      entriesWithoutCard({
        "a.test.ts": "split pending",
        "b.test.ts": "split pending - #2325",
        "c.test.ts": "why",
      }),
    ).toEqual(["a.test.ts", "c.test.ts"]);
  });
});

describe("supportEntriesWithoutCard", () => {
  it("reports a support reason without a split card", () => {
    expect(supportEntriesWithoutCard({ "a.fixture.ts": "split pending" })).toEqual([
      "a.fixture.ts",
    ]);
  });

  it("accepts a reason naming a card, whatever prose follows", () => {
    expect(
      supportEntriesWithoutCard({
        "a.fixture.ts": "fixture-heavy support; split pending — #2701",
      }),
    ).toEqual([]);
  });

  it("checks the card FORMAT only, like the test-file allowlist", () => {
    expect(supportEntriesWithoutCard({ "a.fixture.ts": "split - #0" })).toEqual([]);
    expect(supportEntriesWithoutCard({ "a.fixture.ts": "split - #999999" })).toEqual(
      [],
    );
    expect(
      supportEntriesWithoutCard({ "a.fixture.ts": "split - alias matrix" }),
    ).toEqual(["a.fixture.ts"]);
  });

  it("names every cardless support entry in allowlist order", () => {
    expect(
      supportEntriesWithoutCard({
        "a.fixture.ts": "split pending",
        "b.fixture.ts": "split pending - #2701",
        "c.fixture.ts": "why",
      }),
    ).toEqual(["a.fixture.ts", "c.fixture.ts"]);
  });
});

describe("staleAllowlist", () => {
  it("flags an entry whose file fell to or under the cap", () => {
    // The split landed but the entry stayed: the burn-down list owes nothing
    // here, so the gate must say "delete this entry" instead of staying quiet.
    const stale = staleAllowlist(
      [{ file: "test/js/ui/listbox.test.ts", lines: TEST_LIMIT }],
      { "ui/listbox.test.ts": "split pending" },
    );
    expect(stale.map(entry => entry.stem)).toEqual(["ui/listbox.test.ts"]);
    expect(stale[0].lines).toBe(TEST_LIMIT);
    expect(stale[0].reason).toContain("delete");
  });

  it("flags an entry whose file is gone", () => {
    const stale = staleAllowlist([], { "ui/gone.test.ts": "split pending" });
    expect(stale.map(entry => entry.stem)).toEqual(["ui/gone.test.ts"]);
    expect(stale[0].lines).toBeNull();
    expect(stale[0].reason).toContain("delete");
  });

  it("keeps an entry for a file still over the cap", () => {
    expect(
      staleAllowlist([{ file: "test/js/ui/listbox.test.ts", lines: TEST_LIMIT + 1 }], {
        "ui/listbox.test.ts": "split pending",
      }),
    ).toEqual([]);
  });

  it("normalises an absolute path before matching the entry", () => {
    // The caller walks with absolute paths; a stale check keyed on the raw path
    // would call every real entry missing.
    expect(
      staleAllowlist(
        [
          {
            file: "/abs/repo/test/js/core/layer/folderLayout.test.ts",
            lines: TEST_LIMIT + 1,
          },
        ],
        { "core/layer/folderLayout.test.ts": "split pending" },
      ),
    ).toEqual([]);
  });
});

describe("checkSupportSize", () => {
  it("reports an unlisted oversized support file as red", () => {
    const hits = checkSupportSize(
      [{ file: "test/js/fixture.ts", lines: SUPPORT_LIMIT + 1 }],
      {},
    );
    expect(hits).toEqual([{ file: "fixture.ts", lines: SUPPORT_LIMIT + 1 }]);
  });

  it("keeps an allowlisted support file quiet", () => {
    expect(
      checkSupportSize([{ file: "test/js/fixture.ts", lines: SUPPORT_LIMIT + 1 }], {
        "fixture.ts": "why",
      }),
    ).toEqual([]);
  });

  it("keeps a support file at or under the cap quiet", () => {
    expect(
      checkSupportSize([{ file: "test/js/fixture.ts", lines: SUPPORT_LIMIT }], {}),
    ).toEqual([]);
  });
});

describe("staleSupportAllowlist", () => {
  it("flags an entry whose file fell to or under the cap", () => {
    expect(
      staleSupportAllowlist([{ file: "test/js/fixture.ts", lines: SUPPORT_LIMIT }], {
        "fixture.ts": "why",
      }),
    ).toHaveLength(1);
  });

  it("flags an entry whose file is gone", () => {
    expect(staleSupportAllowlist([], { "fixture.ts": "why" })).toHaveLength(1);
  });

  it("keeps an entry for a file still over the cap", () => {
    expect(
      staleSupportAllowlist(
        [{ file: "test/js/fixture.ts", lines: SUPPORT_LIMIT + 1 }],
        { "fixture.ts": "why" },
      ),
    ).toEqual([]);
  });
});

describe("the real tree", () => {
  it("carries no stale support allowlist entry", () => {
    expect(staleSupportAllowlist()).toEqual([]);
  });

  it("walks every test/js file with its raw line count", () => {
    const files = listTestFiles();
    expect(files.length).toBeGreaterThan(200);
    expect(files.every(f => f.file.endsWith(".test.ts"))).toBe(true);
    expect(files.every(f => f.lines > 0)).toBe(true);
  });

  it("reports only allowlist entries that still exist on disk", () => {
    // The burn-down view: an entry whose split landed must be deleted, so the
    // list is the set of entries still owed a split.
    const remaining = remainingAllowlist();
    expect(remaining.length).toBeGreaterThan(0);
    expect(remaining.every(stem => stem.endsWith(".test.ts"))).toBe(true);
  });

  it("carries no stale allowlist entry", () => {
    // A shrunk file must delete its entry in the same PR that shrank it: the
    // allowlist is a burn-down list, and a stale row is a lie about the work
    // that is left.
    expect(staleAllowlist()).toEqual([]);
  });

  it("names a real split card on every burn-down entry", () => {
    // A reason without `#<number>` is an exemption nobody can audit: the
    // burn-down row must point at the card that removes it.
    expect(entriesWithoutCard()).toEqual([]);
    expect(supportEntriesWithoutCard()).toEqual([]);
  });

  it("exits 0 on the current tree", () => {
    // The guard must be green on the tree it ships with; a red here means an
    // oversized file landed without an allowlist entry.
    expect(main()).toBe(0);
  });

  it("reports an oversized file and exits 1", () => {
    // The reporting branch: one line per offending file, non-zero exit.
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const code = main([
      { file: "test/js/ui/not-allowlisted.test.ts", lines: TEST_LIMIT + 1 },
    ]);
    expect(code).toBe(1);
    expect(log.mock.calls.flat().join(" ")).toContain("ui/not-allowlisted.test.ts");
    log.mockRestore();
  });

  it("reports a cardless allowlist reason and exits 1", () => {
    // Injected allowlist: the real one is card-clean by the test above, and
    // an entry cannot be added to disk just to prove the branch.
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const code = main(listTestFiles(), ["node", "test-size.mjs"], undefined, {
      "ui/ghost.test.ts": "split pending",
    });
    expect(code).toBe(1);
    expect(log.mock.calls.flat().join(" ")).toContain(
      "ui/ghost.test.ts: allowlist reason names no split card",
    );
    log.mockRestore();
  });

  it("fails --list too when a reason names no card", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const code = main(listTestFiles(), ["node", "test-size.mjs", "--list"], undefined, {
      "ui/ghost.test.ts": "split pending",
    });
    expect(code).toBe(1);
    expect(log.mock.calls.flat().join(" ")).toContain(
      "ui/ghost.test.ts — reason names no split card",
    );
    log.mockRestore();
  });

  it("drives the --list view from the injected allowlist", () => {
    // One injected entry is the whole view: summary, owed row and buckets.
    // Before this the summary and owed rows read the module table and the disk.
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const code = main(
      [{ file: "test/js/ui/injected.test.ts", lines: TEST_LIMIT + 1 }],
      ["node", "test-size.mjs", "--list"],
      undefined,
      { "ui/injected.test.ts": "split pending - #2325" },
    );
    expect(code).toBe(0);
    const lines = log.mock.calls.flat().map(String);
    expect(lines).toContainEqual("allowlist: 1 entries, 1 still owe a split, 0 stale");
    expect(lines).toContain("  ui/injected.test.ts — split pending - #2325");
    // The size check reads the same table: a covered oversized file is quiet.
    expect(lines.join(" ")).not.toContain("lines (limit");
    log.mockRestore();
  });

  it("prints the burn-down view under --list", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    // The real tree, so the view reports the entries still owed a split.
    expect(main(listTestFiles(), ["node", "test-size.mjs", "--list"])).toBe(0);
    expect(log.mock.calls.flat().join(" ")).toContain("allowlist:");
    log.mockRestore();
  });

  it("fails --list too when an entry is stale", () => {
    // --list is a report, not a loophole: a stale row still fails it, and the
    // row is named so the reader deletes that line.
    //
    // The sample is a real allowlisted file, not a name: a split deletes its
    // entry, and a hard-coded name would turn this test red for the wrong
    // reason on every split PR.
    const sample = listTestFiles().find(entry => entry.lines > TEST_LIMIT);
    expect(sample, "no oversized file left to sample").toBeDefined();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const code = main(
      [{ ...sample!, lines: TEST_LIMIT }],
      ["node", "test-size.mjs", "--list"],
    );
    expect(code).toBe(1);
    // The report names entries by their test/js-relative key.
    const sampleKey = sample!.file.replace(/\\/g, "/").split("/test/js/")[1];
    expect(log.mock.calls.flat().join(" ")).toContain(`STALE ${sampleKey}`);
    log.mockRestore();
  });

  it("counts each allowlist entry in exactly one bucket when both kinds exist", () => {
    // Owed > 0 and stale > 0 is the case a wrong filter can still satisfy (all
    // stale makes the identity trivial): shrink one real allowlisted file in
    // the injected tree and keep the rest as the walk found them.
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    // Shrink one real allowlisted file (see the stale case above) instead of
    // naming a file that a split may remove.
    const sample = listTestFiles().find(entry => entry.lines > TEST_LIMIT);
    expect(sample, "no oversized file left to sample").toBeDefined();
    const entries = listTestFiles().map(entry =>
      entry.file === sample!.file ? { ...entry, lines: TEST_LIMIT } : entry,
    );
    expect(main(entries, ["node", "test-size.mjs", "--list"])).toBe(1);
    const lines = log.mock.calls.flat().map(String);
    const summary = lines.find(line => line.startsWith("allowlist: "));
    const match = /allowlist: (\d+) entries, (\d+) still owe a split, (\d+) stale/.exec(
      summary ?? "",
    );
    expect(match).not.toBeNull();
    const entriesCount = Number(match?.[1]);
    const owed = Number(match?.[2]);
    const stale = Number(match?.[3]);
    expect(owed).toBeGreaterThan(0);
    expect(stale).toBeGreaterThan(0);
    expect(entriesCount).toBe(owed + stale);
    // One row per entry: the owed section and the STALE section are disjoint.
    const owedRows = lines.filter(
      line => line.startsWith("  ") && !line.startsWith("  STALE "),
    );
    const staleRows = lines.filter(line => line.startsWith("  STALE "));
    expect(owedRows).toHaveLength(owed);
    expect(staleRows).toHaveLength(stale);
    expect(new Set(owedRows).size).toBe(owedRows.length);
    log.mockRestore();
  });

  it("counts each allowlist entry in exactly one bucket", () => {
    // A file that is on disk but stale is not "still owed a split"; the summary
    // numbers must add up (entries = owed + stale), or the burn-down view
    // overstates the work left.
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    // No entries at all: every allowlist row is stale, none is owed.
    expect(main([], ["node", "test-size.mjs", "--list"])).toBe(1);
    const summary = log.mock.calls
      .flat()
      .map(String)
      .find(line => line.startsWith("allowlist: "));
    const match = /allowlist: (\d+) entries, (\d+) still owe a split, (\d+) stale/.exec(
      summary ?? "",
    );
    expect(match).not.toBeNull();
    const entries = Number(match?.[1]);
    const owed = Number(match?.[2]);
    const stale = Number(match?.[3]);
    expect(owed).toBe(0);
    expect(entries).toBe(owed + stale);
    log.mockRestore();
  });
});

describe("support-size reporting in main", () => {
  it("reports an oversized unlisted support file and exits 1", () => {
    // The non-list branch: the support file is named with its cap and the run
    // fails, exactly like an oversized test file.
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const code = main(
      [],
      ["node", "test-size.mjs"],
      [{ file: "test/js/fixture.ts", lines: SUPPORT_LIMIT + 1 }],
    );
    expect(code).toBe(1);
    expect(log.mock.calls.flat().join(" ")).toContain(
      `support fixture.ts: ${SUPPORT_LIMIT + 1} lines (limit ${SUPPORT_LIMIT})`,
    );
    log.mockRestore();
  });

  it("reports a stale support entry outside --list and exits 1", () => {
    // No support entries: every allowlisted support file is stale, and the
    // non-list branch must name it and fail.
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const code = main(listTestFiles(), ["node", "test-size.mjs"], []);
    expect(code).toBe(1);
    expect(log.mock.calls.flat().join(" ")).toContain("support ");
    log.mockRestore();
  });

  it("fails --list too when a support entry is stale", () => {
    // --list is a report, not a loophole: a stale support row fails it and is
    // printed with the STALE prefix.
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const code = main(listTestFiles(), ["node", "test-size.mjs", "--list"], []);
    expect(code).toBe(1);
    expect(log.mock.calls.flat().join(" ")).toContain("STALE support ");
    log.mockRestore();
  });

  it("reports a cardless support allowlist reason and exits 1", () => {
    // Injected support allowlist: the real one is card-clean by the test above.
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const code = main(
      [],
      ["node", "test-size.mjs"],
      [{ file: "test/js/fixture.ts", lines: SUPPORT_LIMIT + 1 }],
      {},
      { "fixture.ts": "split pending" },
    );
    expect(code).toBe(1);
    expect(log.mock.calls.flat().join(" ")).toContain(
      "support fixture.ts: allowlist reason names no split card",
    );
    log.mockRestore();
  });

  it("fails --list too when a support reason names no card", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const code = main(
      [],
      ["node", "test-size.mjs", "--list"],
      [{ file: "test/js/fixture.ts", lines: SUPPORT_LIMIT + 1 }],
      {},
      { "fixture.ts": "split pending" },
    );
    expect(code).toBe(1);
    expect(log.mock.calls.flat().join(" ")).toContain(
      "support fixture.ts — reason names no split card",
    );
    log.mockRestore();
  });
});
