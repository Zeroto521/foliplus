// test/js/guard/multi-write-storage.test.ts - every persistent storage the AST
// finds written by two functions is declared with a funnel, a revision gate or
// a precise exemption; a new second writer has to be audited instead of
// silently becoming a second source of truth.
import { asDouble } from "../fixture.js";
import { storageDeclarationProblems } from "./kit/multiWriteAudit.js";
import {
  STORAGE_DECLARATIONS,
  type StorageDeclaration,
} from "./kit/multiWriteDeclarations.js";
import {
  multiWriteHits,
  scanStorages,
  scannedSources,
  storageKey,
} from "./kit/multiWriteStorage.js";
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

const TWO_WRITERS = [
  "class Cache {",
  "  private store = new Map<string, number>();",
  "  fill(key: string): void { this.store.set(key, 1); }",
  "  refill(key: string): void { this.store.set(key, 2); }",
  "}",
].join("\n");

const ONE_WRITER = [
  "class Cache {",
  "  private store = new Map<string, number>();",
  "  fill(key: string): void { this.store.set(key, 1); }",
  "}",
].join("\n");

const cacheDeclaration = (
  patch: Partial<StorageDeclaration> = {},
): StorageDeclaration => ({
  file: FIXTURE,
  storage: "this.store",
  producers: ["fill"],
  disposition: {
    kind: "funnel",
    funnels: ["fill"],
    reason: "fill is the one write path of the store in this fixture",
  },
  ...patch,
});

describe("multi-write storage discovery", () => {
  it("scans the production tree, not an empty walk", () => {
    expect(Object.keys(SOURCES).length).toBeGreaterThan(300);
    expect(RECORDS.length).toBeGreaterThan(0);
  }, 60_000);

  it("finds the A-level storages the root-cause audit named", () => {
    expect(KEYS).toEqual(
      expect.arrayContaining([
        // FilterStore is no longer multi-write: the persistence shadow is gone
        // and commitBinding is the binding stack's only writer. Its funnel pin
        // is still enforced by the declaration test below.
        "foliplus/js/core/layer/runtime/layerSurface.ts|this.capabilities",
      ]),
    );
  }, 60_000);

  it("no longer finds the label plan mirrors as multi-write storage", () => {
    // The convergence: both mirrors became one record with one writer, so the
    // scanner must stop finding them. A reintroduced second writer would make
    // this RED again (and the funnel declaration would report it).
    expect(KEYS).not.toContain(
      "foliplus/js/control/LayerControl/label/index.ts|this.lastPlanned",
    );
    expect(KEYS).not.toContain(
      "foliplus/js/control/LayerControl/label/index.ts|this.planOrigins",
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
  it("turns RED on a class whose two methods write the same Map", () => {
    const problems = problemsFor({ [FIXTURE]: TWO_WRITERS }, []);
    expect(problems).toContainEqual(
      expect.stringContaining("undeclared multi-write storage"),
    );
    expect(problems).toContainEqual(expect.stringContaining("fill, refill"));
  });

  it("turns RED when one of the two writers sits outside the declared funnel", () => {
    const problems = problemsFor({ [FIXTURE]: TWO_WRITERS }, [
      cacheDeclaration({
        producers: ["fill", "refill"],
        disposition: {
          kind: "funnel",
          funnels: ["fill"],
          reason: "fill is the declared commit point for the store",
        },
      }),
    ]);
    expect(problems).toContainEqual(
      expect.stringContaining("refill writes outside the declared funnel"),
    );
  });

  it("turns RED when the declared producer set omits a writer", () => {
    const problems = problemsFor({ [FIXTURE]: TWO_WRITERS }, [
      cacheDeclaration({
        disposition: {
          kind: "exempt",
          reason: "fill and the other writer only set values in the store",
        },
      }),
    ]);
    expect(problems).toContainEqual(
      expect.stringContaining("missing producer(s): refill"),
    );
  });

  it("turns RED when the declared producer set invents a writer", () => {
    const problems = problemsFor({ [FIXTURE]: TWO_WRITERS }, [
      cacheDeclaration({ producers: ["fill", "refill", "ghost"] }),
    ]);
    expect(problems).toContainEqual(
      expect.stringContaining("declared producer(s) not found: ghost"),
    );
  });

  it("turns RED when the declared producer set repeats a writer", () => {
    const problems = problemsFor({ [FIXTURE]: TWO_WRITERS }, [
      cacheDeclaration({ producers: ["fill", "fill", "refill"] }),
    ]);
    expect(problems).toContainEqual(
      expect.stringContaining("duplicate declared producer(s): fill"),
    );
  });

  it("accepts an exact producer set", () => {
    expect(
      problemsFor({ [FIXTURE]: TWO_WRITERS }, [
        cacheDeclaration({
          producers: ["fill", "refill"],
          disposition: {
            kind: "exempt",
            reason:
              "fill and refill only set values in one store; no second representation exists",
          },
        }),
      ]),
    ).toEqual([]);
  });

  it("rejects a new writer even when the reason already names it", () => {
    const timers = [
      "class Timers {",
      "  private live = new Map<string, number>();",
      "  schedule(name: string): void { this.live.set(name, 1); }",
      "  timeout(name: string): void { this.live.set(name, 2); }",
      "  names(): string[] { return [...this.live.keys()]; }",
      "}",
    ].join("\n");
    const declaration = cacheDeclaration({
      storage: "this.live",
      producers: ["schedule", "timeout"],
      disposition: {
        kind: "exempt",
        reason:
          "schedule and timeout are the only writers; names() only snapshots the keys of the registry",
      },
    });
    expect(problemsFor({ [FIXTURE]: timers }, [declaration])).toEqual([]);
    const injected = timers.replace(
      "  names(): string[] { return [...this.live.keys()]; }",
      '  names(): string[] {\n    this.live.set("x", 3);\n    return [...this.live.keys()];\n  }',
    );
    expect(problemsFor({ [FIXTURE]: injected }, [declaration])).toContainEqual(
      expect.stringContaining("missing producer(s): names"),
    );
    const cleared = timers.replace(
      "  names(): string[] { return [...this.live.keys()]; }",
      '  clear(): void { this.live.set("x", 4); }\n  names(): string[] { return [...this.live.keys()]; }',
    );
    expect(problemsFor({ [FIXTURE]: cleared }, [declaration])).toContainEqual(
      expect.stringContaining("missing producer(s): clear"),
    );
  });

  it("catches a third writer injected into the real timer registry", () => {
    const file = "foliplus/js/platform/timer.ts";
    const source = SOURCES[file];
    expect(source).toBeDefined();
    const injected = source.replace(
      "return [...live.keys()];",
      'live.set("injected", {} as never);\n      return [...live.keys()];',
    );
    expect(injected).not.toBe(source);
    expect(
      problemsFor({ ...SOURCES, [file]: injected }, STORAGE_DECLARATIONS),
    ).toContainEqual(expect.stringContaining("missing producer(s): names"));
  }, 60_000);

  it("accepts a single commit funnel and rejects a reset outside it", () => {
    const committed = [
      "class Cache {",
      "  private store = new Map<string, number>();",
      "  commit(key: string): void { this.store.set(key, 1); }",
      "}",
    ].join("\n");
    const declaration = cacheDeclaration({
      producers: ["commit"],
      disposition: {
        kind: "funnel",
        funnels: ["commit"],
        reason: "commit is the one write path of the store",
      },
    });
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
  it("turns RED on a stale exemption for a storage that is not multi-write", () => {
    const problems = problemsFor({ [FIXTURE]: ONE_WRITER }, [
      cacheDeclaration({
        disposition: {
          kind: "exempt",
          reason: "fill owns every write of the store in this fixture",
        },
      }),
    ]);
    expect(problems).toContainEqual(
      expect.stringContaining("stale exemption - the storage is not multi-write"),
    );
  });

  it("turns RED on a declaration whose storage is gone", () => {
    const problems = problemsFor({ [FIXTURE]: ONE_WRITER }, [
      cacheDeclaration({ storage: "this.retired" }),
    ]);
    expect(problems).toContainEqual(
      expect.stringContaining("stale declaration - no write found"),
    );
  });

  it("turns RED on a reason that is only a classification label", () => {
    const problems = problemsFor({ [FIXTURE]: ONE_WRITER }, [
      cacheDeclaration({
        disposition: {
          kind: "funnel",
          funnels: ["fill"],
          reason: "not a derived cache",
        },
      }),
    ]);
    expect(problems).toContainEqual(
      expect.stringContaining("reason is shorter than 40 characters"),
    );
  });

  it("turns RED when producers are left to prose", () => {
    // producers left to prose is the defect under test; the stand-in carries
    // only the fields the audit reads on this path.
    const legacy = asDouble<StorageDeclaration>({
      file: FIXTURE,
      storage: "this.store",
      disposition: {
        kind: "funnel",
        funnels: ["fill"],
        reason: "fill is the one write path, as the reason enumerates it",
      },
    });
    expect(problemsFor({ [FIXTURE]: ONE_WRITER }, [legacy])).toContainEqual(
      expect.stringContaining("declare the producer set explicitly"),
    );
  });

  it("turns RED on a duplicate declaration", () => {
    const declaration = cacheDeclaration();
    expect(
      problemsFor({ [FIXTURE]: ONE_WRITER }, [declaration, declaration]),
    ).toContainEqual(expect.stringContaining("duplicate declaration"));
  });

  it("turns RED on an ambiguous storage label", () => {
    const collision = [
      "function outer() {",
      "  function same() {",
      "    const state = new Map<string, number>();",
      '    const write = () => { state.set("a", 1); };',
      "    write();",
      "  }",
      "}",
      "function other() {",
      "  function same() {",
      "    const state = new Map<string, number>();",
      '    const write = () => { state.set("b", 2); };',
      "    write();",
      "  }",
      "}",
    ].join("\n");
    expect(
      problemsFor({ [FIXTURE]: collision }, [
        cacheDeclaration({
          storage: "same::state",
          producers: ["write"],
          disposition: {
            kind: "funnel",
            funnels: ["write"],
            reason: "write is the one mutator of the per-scope state map",
          },
        }),
      ]),
    ).toContainEqual(
      expect.stringContaining("storage label resolves to two declarations"),
    );
  });

  it("turns RED when a declared funnel stops writing", () => {
    const problems = problemsFor({ [FIXTURE]: ONE_WRITER }, [
      cacheDeclaration({
        producers: ["commit"],
        disposition: {
          kind: "funnel",
          funnels: ["commit"],
          reason: "commit is the declared commit point for the store",
        },
      }),
    ]);
    expect(problems).toContainEqual(
      expect.stringContaining("declared funnel commit no longer writes it"),
    );
  });
});

describe("revision gate", () => {
  const GATED = [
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

  const revisionDeclaration = (checkedIn: string[]): StorageDeclaration =>
    cacheDeclaration({
      producers: ["fill", "refill"],
      disposition: {
        kind: "revision",
        revision: "this.revision",
        checkedIn,
        reason:
          "getFresh answers only when built === revision; fill and refill only set store rows and bump is the only revision write",
      },
    });

  it("accepts a declared reader that checks the revision first", () => {
    expect(
      problemsFor({ [FIXTURE]: GATED }, [revisionDeclaration(["getFresh"])]),
    ).toEqual([]);
  });

  it("turns RED when the declared reader does not check the revision", () => {
    expect(
      problemsFor({ [FIXTURE]: GATED }, [revisionDeclaration(["fill"])]),
    ).toContainEqual(expect.stringContaining("is checked 0 times in fill"));
  });

  it("turns RED when a second reader checks the same revision", () => {
    const second = GATED.replace(
      "  fill(key: string): void { this.store.set(key, 1); }",
      "  fill(key: string): void {\n    if (this.revision === 0) this.store.set(key, 1);\n  }",
    );
    expect(
      problemsFor({ [FIXTURE]: second }, [revisionDeclaration(["getFresh"])]),
    ).toContainEqual(expect.stringContaining("is also checked in fill"));
  });
});
