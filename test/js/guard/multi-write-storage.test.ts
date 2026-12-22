// test/js/guard/multi-write-storage.test.ts - every persistent storage the AST
// finds written by two functions is declared with a funnel, a revision gate or
// a precise exemption; a new second writer has to be audited instead of
// silently becoming a second source of truth.
import { storageDeclarationProblems } from "./shared/multiWriteAudit.js";
import {
  STORAGE_DECLARATIONS,
  type StorageDeclaration,
} from "./shared/multiWriteDeclarations.js";
import {
  multiWriteHits,
  scanStorages,
  scannedSources,
  storageKey,
} from "./shared/multiWriteStorage.js";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();

// One production scan per test process: parsing ~430 files is the expensive
// part and every assertion below reads the same immutable result.
const SOURCES = scannedSources(ROOT);
const RECORDS = scanStorages(SOURCES);
const HITS = multiWriteHits(RECORDS);
const KEYS = HITS.map(storageKey);

/** Run the declaration audit over an inline fixture tree. */
const problemsFor = (
  sources: Record<string, string>,
  declarations: readonly StorageDeclaration[],
): string[] => storageDeclarationProblems(scanStorages(sources), sources, declarations);

const FIXTURE = "foliplus/js/core/example.ts";

describe("multi-write storage discovery", () => {
  it("scans the production tree, not an empty walk", () => {
    expect(Object.keys(SOURCES).length).toBeGreaterThan(300);
    expect(RECORDS.length).toBeGreaterThan(0);
  }, 60_000);

  it("finds the A-level storages the root-cause audit named", () => {
    expect(KEYS).toEqual(
      expect.arrayContaining([
        "foliplus/js/core/layer/runtime/filterStore.ts|createFilterStore::persistence",
        "foliplus/js/core/layer/runtime/filterStore.ts|createFilterStore::adapterStack",
        "foliplus/js/control/LayerControl/label/index.ts|this.planOrigins",
        "foliplus/js/control/LayerControl/label/index.ts|this.lastPlanned",
      ]),
    );
  }, 60_000);

  it("declares every discovered storage and no stale one", () => {
    expect(storageDeclarationProblems(RECORDS, SOURCES, STORAGE_DECLARATIONS)).toEqual(
      [],
    );
  }, 60_000);

  it("keeps one declaration per storage", () => {
    const keys = STORAGE_DECLARATIONS.map(storageKey);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("injected second writer", () => {
  const twoWriters = [
    "class Cache {",
    "  private store = new Map<string, number>();",
    "  fill(key: string): void { this.store.set(key, 1); }",
    "  refill(key: string): void { this.store.set(key, 2); }",
    "}",
  ].join("\n");

  it("turns RED on a class whose two methods write the same Map", () => {
    const problems = problemsFor({ [FIXTURE]: twoWriters }, []);
    expect(problems).toContainEqual(
      expect.stringContaining("undeclared multi-write storage"),
    );
    expect(problems).toContainEqual(expect.stringContaining("fill, refill"));
  });

  it("turns RED when one of the two writers sits outside the declared funnel", () => {
    const problems = problemsFor({ [FIXTURE]: twoWriters }, [
      {
        file: FIXTURE,
        storage: "this.store",
        disposition: {
          kind: "funnel",
          funnels: ["fill"],
          reason: "fill is the declared commit point for the store",
        },
      },
    ]);
    expect(problems).toContainEqual(
      expect.stringContaining("refill writes outside the declared funnel"),
    );
  });

  it("turns RED when an exemption reason stops naming a new producer", () => {
    const problems = problemsFor({ [FIXTURE]: twoWriters }, [
      {
        file: FIXTURE,
        storage: "this.store",
        disposition: {
          kind: "exempt",
          reason: "fill is the only writer that sets a value in the store",
        },
      },
    ]);
    expect(problems).toContainEqual(
      expect.stringContaining("does not name every producer (missing: refill)"),
    );
  });

  it("accepts a single commit funnel and rejects a reset outside it", () => {
    const committed = [
      "class Cache {",
      "  private store = new Map<string, number>();",
      "  commit(key: string): void { this.store.set(key, 1); }",
      "}",
    ].join("\n");
    const declaration: StorageDeclaration = {
      file: FIXTURE,
      storage: "this.store",
      disposition: {
        kind: "funnel",
        funnels: ["commit"],
        reason: "commit is the one write path of the store",
      },
    };
    expect(problemsFor({ [FIXTURE]: committed }, [declaration])).toEqual([]);
    const withReset = [
      "class Cache {",
      "  private store = new Map<string, number>();",
      "  commit(key: string): void { this.store.set(key, 1); }",
      "  discard(): void { this.store.clear(); }",
      "}",
    ].join("\n");
    expect(problemsFor({ [FIXTURE]: withReset }, [declaration])).toContainEqual(
      expect.stringContaining("discard writes outside the declared funnel"),
    );
  });
});

describe("declaration hygiene", () => {
  const oneWriter = [
    "class Cache {",
    "  private store = new Map<string, number>();",
    "  fill(key: string): void { this.store.set(key, 1); }",
    "}",
  ].join("\n");

  it("turns RED on a stale exemption for a storage that is not multi-write", () => {
    const problems = problemsFor({ [FIXTURE]: oneWriter }, [
      {
        file: FIXTURE,
        storage: "this.store",
        disposition: { kind: "exempt", reason: "fill owns every write of the store" },
      },
    ]);
    expect(problems).toContainEqual(
      expect.stringContaining("stale exemption - the storage is not multi-write"),
    );
  });

  it("turns RED on a declaration whose storage is gone", () => {
    const problems = problemsFor({ [FIXTURE]: oneWriter }, [
      {
        file: FIXTURE,
        storage: "this.retired",
        disposition: {
          kind: "funnel",
          funnels: ["fill"],
          reason: "fill is the declared commit point for the store",
        },
      },
    ]);
    expect(problems).toContainEqual(
      expect.stringContaining("stale declaration - no write found"),
    );
  });

  it("turns RED on a classification label instead of a reason", () => {
    const problems = problemsFor({ [FIXTURE]: oneWriter }, [
      {
        file: FIXTURE,
        storage: "this.store",
        disposition: {
          kind: "funnel",
          funnels: ["fill"],
          reason: "layer-scope mutable state owned by its module; not a derived cache",
        },
      },
    ]);
    expect(problems).toContainEqual(
      expect.stringContaining("a classification label is not a reason"),
    );
  });

  it("turns RED when a declared funnel stops writing", () => {
    const problems = problemsFor({ [FIXTURE]: oneWriter }, [
      {
        file: FIXTURE,
        storage: "this.store",
        disposition: {
          kind: "funnel",
          funnels: ["commit"],
          reason: "commit is the declared commit point for the store",
        },
      },
    ]);
    expect(problems).toContainEqual(
      expect.stringContaining("declared funnel commit no longer writes it"),
    );
  });
});

describe("revision gate", () => {
  const gated = [
    "class Cache {",
    "  private store = new Map<string, number>();",
    "  private revision = 0;",
    "  private built = -1;",
    "  fill(key: string): void { this.store.set(key, 1); }",
    "  refill(key: string): void { this.store.set(key, 2); }",
    "  getFresh(key: string): number | undefined {",
    "    if (this.built !== this.revision) return undefined;",
    "    return this.store.get(key);",
    "  }",
    "  bump(): void { this.revision += 1; }",
    "}",
  ].join("\n");

  it("accepts a declared reader that checks the revision first", () => {
    expect(
      problemsFor({ [FIXTURE]: gated }, [
        {
          file: FIXTURE,
          storage: "this.store",
          disposition: {
            kind: "revision",
            revision: "this.revision",
            checkedIn: ["getFresh"],
            reason:
              "getFresh answers only when built === revision; fill and refill only set store rows and bump is the only revision write",
          },
        },
      ]),
    ).toEqual([]);
  });

  it("turns RED when the declared reader does not check the revision", () => {
    expect(
      problemsFor({ [FIXTURE]: gated }, [
        {
          file: FIXTURE,
          storage: "this.store",
          disposition: {
            kind: "revision",
            revision: "this.revision",
            checkedIn: ["fill"],
            reason:
              "getFresh answers only when built === revision; bump is the only revision write",
          },
        },
      ]),
    ).toContainEqual(expect.stringContaining("is checked 0 times in fill"));
  });

  it("turns RED when a second reader checks the same revision", () => {
    const second = gated.replace(
      "  fill(key: string): void { this.store.set(key, 1); }",
      "  fill(key: string): void {\n    if (this.revision === 0) this.store.set(key, 1);\n  }",
    );
    expect(
      problemsFor({ [FIXTURE]: second }, [
        {
          file: FIXTURE,
          storage: "this.store",
          disposition: {
            kind: "revision",
            revision: "this.revision",
            checkedIn: ["getFresh"],
            reason:
              "getFresh answers only when built === revision; bump is the only revision write",
          },
        },
      ]),
    ).toContainEqual(expect.stringContaining("is also checked in fill"));
  });
});
