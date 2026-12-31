// test/js/guard/layerapi-privileged-face - the public face is classified and every read slot is pure data.
//
// The LayerApi is the one public contract. This guard checks three things on the
// interface AST, never on a text regex:
//   1. every member is classified (read / write / register / factory / action),
//      with the table matching the interface both ways, and no member optional;
//   2. a read slot's declared type, followed recursively through interfaces,
//      aliases and imports, contains no Leaflet/DOM object, registry record,
//      internal object or function (callback parameters included);
//   3. the public type module exports only the declared contract types.
// The old `privileged` exception section is gone: a leak is a failure, not a
// declared privilege.
import { asInvalidInput } from "../fixture.js";
import { CURRENT_MILESTONE, MILESTONES } from "./kit/invariantRegistry.js";
import { namedTypeViolations } from "./kit/layerTypeGraph.js";
import {
  BARREL_TYPE_EXPORTS,
  LAYER_CONTROL_CALLS,
  SLOT_CLASS,
  type SlotClass,
  type SourceReader,
  barrelTypeProblems,
  implementationProblems,
  layerApiMembers,
  layerControlCallProblems,
  mountedApiKeys,
  optionalMemberProblems,
  publicTypeExportProblems,
  readFaceViolations,
  slotClassProblems,
} from "./kit/privilegedFace.js";
import { walkFiles, walkProductionTs } from "./kit/sourceScan.js";
import { codeOnly } from "./kit/vocabularyScan.js";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const QTYPE = "foliplus/js/core/layer/query/type.ts";
const API = "foliplus/js/core/layer/api.ts";
const CONTROLLER = "foliplus/js/control/LayerControl/controller.ts";
const BARREL = "foliplus/js/core/layer/index.ts";
const read = (rel: string): string => readFileSync(resolve(ROOT, rel), "utf8");
const fsReader: SourceReader = file => {
  try {
    return readFileSync(resolve(ROOT, file), "utf8");
  } catch {
    return null;
  }
};

const readerOf =
  (files: Readonly<Record<string, string>>): SourceReader =>
  file =>
    files[file] ?? null;

const apiOf = (members: string): string => `interface LayerApi {\n${members}\n}\n`;

describe("LayerApi slot classification", () => {
  it("classifies every interface member exactly once", () => {
    expect(slotClassProblems(layerApiMembers(read(QTYPE)), SLOT_CLASS)).toEqual([]);
  });

  it("turns RED on an unclassified slot", () => {
    expect(slotClassProblems(["view", "reveal"], { view: "read" })).toContain(
      "reveal: unclassified LayerApi slot",
    );
  });

  it("turns RED on a stale classification row", () => {
    expect(
      slotClassProblems(["view"], { view: "read", ghost: "read" } as Record<
        string,
        SlotClass
      >),
    ).toContain("ghost: classified but not a LayerApi slot");
  });

  it("turns RED on an invalid class value", () => {
    expect(
      slotClassProblems(["view"], { view: asInvalidInput<SlotClass>("readable") }),
    ).toContain("view: invalid class readable");
  });

  it("does not pass vacuously on an empty interface", () => {
    expect(slotClassProblems([], {})).toContain(
      "anti-vacuous: no LayerApi member found",
    );
    expect(slotClassProblems(["setVisible"], { setVisible: "write" })).toContain(
      "anti-vacuous: no read slot classified",
    );
  });
});

describe("LayerApi has no optional slot", () => {
  // EXPECTED RED at this head: the v6 all-required surface is being
  // implemented on refactor/layerapi-v6-surface; this branch predates it.
  it("keeps every member required (expected RED until the v6 surface lands)", () => {
    expect(optionalMemberProblems(read(QTYPE))).toEqual([]);
  });

  it("turns RED on an injected `?` member", () => {
    const injected = read(QTYPE).replace(
      "  view(): LayerView;",
      "  view?(): LayerView;",
    );
    expect(injected).not.toBe(read(QTYPE));
    expect(optionalMemberProblems(injected)).toContain(
      "view: optional LayerApi slot (the contract is all-required)",
    );
  });
});

describe("implementations match the contract", () => {
  it("exposes the same member set from the interface, the stub and the controller (expected RED until the v6 surface lands)", () => {
    expect(
      implementationProblems(
        layerApiMembers(read(QTYPE)),
        mountedApiKeys(read(API), "stub"),
        mountedApiKeys(read(CONTROLLER), "controller"),
      ),
    ).toEqual([]);
  });

  it("turns RED on a stub member the contract does not declare", () => {
    const stub = 'mountMapApi(map, "layerApi", { capabilities, ghost });';
    expect(
      implementationProblems(["capabilities"], mountedApiKeys(stub, "stub"), [
        "capabilities",
      ]),
    ).toContain("stub: extra ghost");
  });

  it("turns RED on a contract member the controller forgot", () => {
    const controller =
      "const narrowLayerApi = (c) => ({ capabilities: c.capabilities });";
    expect(
      implementationProblems(
        ["capabilities", "view"],
        ["capabilities", "view"],
        mountedApiKeys(controller, "controller"),
      ),
    ).toContain("controller: missing view");
  });

  it("does not pass vacuously on an unreadable mount", () => {
    expect(implementationProblems(["capabilities"], [], [])).toContain(
      "anti-vacuous: no stub member found",
    );
    expect(mountedApiKeys("const unrelated = 1;", "controller")).toEqual([]);
  });
});

describe("public type exports", () => {
  it("exports only the declared contract types", () => {
    expect(publicTypeExportProblems(read(QTYPE))).toEqual([]);
  });

  it("keeps the public LayerDetail off the internal row type", () => {
    expect(namedTypeViolations(QTYPE, "LayerDetail", fsReader)).toEqual([]);
    // Teeth: the same closure check reports a declaration that names the
    // internal registry row, so the pin above cannot pass vacuously.
    const injected = read(QTYPE).replace(
      "interface LayerDetail {",
      'import type { LayerRecord } from "../model/layer.js";\ninterface LayerDetail { readonly leaked: LayerRecord;',
    );
    expect(injected).not.toBe(read(QTYPE));
    expect(
      namedTypeViolations(QTYPE, "LayerDetail", file =>
        file === QTYPE ? injected : fsReader(file),
      ),
    ).toContainEqual(expect.stringContaining("registry record LayerRecord"));
  });

  it("turns RED on an internal snapshot type export", () => {
    const injected = `${read(QTYPE)}\nexport type { SnapshotPoint };\n`;
    expect(publicTypeExportProblems(injected)).toContain(
      "SnapshotPoint: exported but not a declared public type",
    );
  });

  it("turns RED on a declared type that is not exported", () => {
    expect(publicTypeExportProblems("export type { LayerApi };")).toContain(
      "LayerView: declared public type is not exported",
    );
  });

  it("turns RED on an empty export list", () => {
    expect(publicTypeExportProblems("interface LayerApi {}")).toContain(
      "anti-vacuous: no public type export found",
    );
  });
});

describe("the barrel exports no internal type", () => {
  const barrelProblems = (
    src: string = read(BARREL),
    current: string = CURRENT_MILESTONE,
  ): string[] => barrelTypeProblems(BARREL, src, fsReader, MILESTONES, current);

  it("keeps the runtime type table honest", () => {
    expect(barrelProblems()).toEqual([]);
    // The blocked row stays explicit: deleting it fails this exact assertion.
    expect(
      Object.entries(BARREL_TYPE_EXPORTS)
        .filter(([, row]) => row.kind === "blocked")
        .map(([name]) => name),
    ).toEqual(["LayerRecord"]);
  });

  it("turns RED when the barrel exports a forbidden type", () => {
    const injected = `${read(BARREL)}\nexport type { LayerSnapshot } from "./snapshot.js";\n`;
    expect(barrelProblems(injected)).toContain(
      `${BARREL}: internal type LayerSnapshot is exported`,
    );
  });

  it("turns RED on a blocked type that outlived its milestone", () => {
    expect(barrelProblems(read(BARREL), "v1.1")).toContain(
      "LayerRecord: blocked type export expired at v1.1",
    );
  });

  it("turns RED on a stale blocker, a pure blocker and a star export", () => {
    const table = {
      Ghost: {
        kind: "blocked" as const,
        reason: "0123456789012345678901234",
        card: "#1776",
        expiresAt: "v2.0",
      },
    };
    expect(
      barrelTypeProblems(
        BARREL,
        read(BARREL),
        fsReader,
        MILESTONES,
        CURRENT_MILESTONE,
        table,
      ),
    ).toContain("Ghost: blocked type is not exported (stale row)");
    expect(
      barrelTypeProblems(
        BARREL,
        read(BARREL),
        fsReader,
        MILESTONES,
        CURRENT_MILESTONE,
        {
          LayerView: {
            kind: "blocked",
            reason: "0123456789012345678901234",
            card: "#1776",
            expiresAt: "v2.0",
          },
        },
      ),
    ).toContain("LayerView: blocked but pure; delete the row");
    expect(
      barrelProblems(`${read(BARREL)}\nexport * from "./snapshot.js";\n`),
    ).toContain(`${BARREL}: export * is not classified; name the exports`);
  });

  it("does not pass vacuously on an unreadable barrel", () => {
    expect(barrelProblems("const x = 1;")).toContain(
      `${BARREL}: anti-vacuous - only 0 named type exports found`,
    );
  });
});

describe("read slots are a pure-data closure", () => {
  // v6 clean contract: every read slot's recursive type closure is plain data.
  // A leak is a failure, never a declared privilege.
  const violations = readFaceViolations(QTYPE, fsReader);

  it("keeps every read slot pure", () => {
    expect(violations).toEqual([]);
  });

  it("turns RED on a nested alias carrying L.Layer", () => {
    const files = {
      [QTYPE]: `${apiOf("  view(): Carrier;")}
type Carrier = { nested: { deeper: L.Layer } };
`,
    };
    expect(readFaceViolations(QTYPE, readerOf(files), { view: "read" })).toContain(
      "view.nested.deeper: Leaflet type L.Layer",
    );
  });

  it("turns RED on an old LayerExportSnapshot return", () => {
    const files = {
      [QTYPE]: [
        "interface LayerExportSnapshot {",
        "  readonly carrier: L.Layer | null;",
        "  readonly canvas: HTMLCanvasElement | null;",
        "}",
        apiOf("  exportSnapshot(): LayerExportSnapshot;"),
      ].join("\n"),
    };
    const hits = readFaceViolations(QTYPE, readerOf(files), {
      exportSnapshot: "read",
    });
    expect(hits).toContain("exportSnapshot.carrier: Leaflet type L.Layer");
    expect(hits).toContain("exportSnapshot.canvas: DOM type HTMLCanvasElement");
  });

  it("turns RED on a callback parameter carrying L.Marker", () => {
    const files = {
      [QTYPE]: apiOf(
        "  forEachPoint(id: string, fn: (marker: L.Marker) => void): void;",
      ),
    };
    expect(
      readFaceViolations(QTYPE, readerOf(files), { forEachPoint: "read" }),
    ).toContain("forEachPoint: Leaflet type L.Marker");
  });

  it("does not check a factory's handle type", () => {
    const files = { [QTYPE]: apiOf("  createCanvas(): HTMLCanvasElement;") };
    expect(
      readFaceViolations(QTYPE, readerOf(files), { createCanvas: "factory" }),
    ).toEqual([]);
  });

  it("turns RED on an unresolved external type instead of assuming it pure", () => {
    const files = { [QTYPE]: apiOf("  view(): Mystery;") };
    expect(readFaceViolations(QTYPE, readerOf(files), { view: "read" })).toContain(
      "view: unresolved type Mystery",
    );
  });

  it("turns RED on an empty read derivation", () => {
    expect(slotClassProblems(["setVisible"], { setVisible: "write" })).toContain(
      "anti-vacuous: no read slot classified",
    );
  });
});

describe("real-control caller pin", () => {
  const CALLERS = ["core/layer/api.ts"] as const;
  const readCallers = (): Map<string, string> =>
    new Map(CALLERS.map(file => [file, read(`foliplus/js/${file}`)]));

  it("keeps the exact first-party caller set", () => {
    expect(LAYER_CONTROL_CALLS).toHaveLength(1);
    expect(
      read("foliplus/js/core/layer/api.ts").match(/const hasLayerControl = /g) ?? [],
    ).toHaveLength(1);
    expect(layerControlCallProblems(readCallers())).toEqual([]);
  });

  it("turns RED when a pinned caller is renamed away", () => {
    const sources = readCallers();
    sources.set(
      "core/layer/api.ts",
      "const hasLayerControl = (map: L.Map) => layerControls.has(map);",
    );
    expect(layerControlCallProblems(sources)).toContain(
      "R15 core/layer/api.ts: pinned caller no longer calls hasLayerControl",
    );
  });

  it("turns RED when a caller was missed", () => {
    const sources = readCallers();
    sources.set("control/LayerControl/ui/extra.ts", "hasLayerControl(map);");
    expect(layerControlCallProblems(sources)).toContain(
      "R16 control/LayerControl/ui/extra.ts: new caller - add it to LAYER_CONTROL_CALLS",
    );
  });
});

// ── the retired internal row name ──────────────────────────────────────────
/** Files that may still spell the retired row type, with the reason. The
 *  public global alias is LayerDetail; `LayerInfo` survives only as the
 *  third-party-facing spelling in `global.d.ts`. Test files use the explicit
 *  `LayerRecord`/`LayerDetail` contract, so the loose test-program alias is
 *  retired and `test/js/globals.d.ts` is no longer exempt. */
const LEGACY_LAYER_INFO_ALLOWED: Readonly<Record<string, string>> = {
  "foliplus/js/type/global.d.ts":
    "the public global alias LayerInfo = LayerDetail (section 3.8); the spelling is the third-party name",
};

/** The rule: no code names the retired row type outside the allowlist, and an
 *  allowlist entry that stops matching is stale. Pure so a synthetic source
 *  drives the same rule. Comments are stripped first: prose may name the old
 *  type, code may not. */
const legacyNameProblems = (
  sources: ReadonlyMap<string, string>,
  allowlist: Readonly<Record<string, string>> = LEGACY_LAYER_INFO_ALLOWED,
): string[] => {
  const problems: string[] = [];
  if (sources.size < 300) problems.push(`scanned only ${sources.size} files`);
  const hit = new Set<string>();
  for (const [file, src] of sources) {
    // A guard cannot police its own spelling: the pattern and the injected
    // fixture below are the only reason this file names the retired type.
    if (file === "test/js/guard/layerapi-privileged-face.test.ts") continue;
    const count = codeOnly(src).match(/\bLayerInfo\b/g)?.length ?? 0;
    if (count === 0) continue;
    hit.add(file);
    if (!(file in allowlist)) problems.push(`${file}: ${count} legacy LayerInfo`);
  }
  for (const file of Object.keys(allowlist)) {
    if (!hit.has(file)) problems.push(`${file}: stale allowlist entry`);
  }
  return problems;
};

describe("the retired internal row name", { timeout: 60_000 }, () => {
  let cached: Map<string, string> | undefined;
  const sources = (): Map<string, string> => {
    if (cached) return new Map(cached);
    const out = new Map<string, string>();
    const add = (file: string): void => {
      out.set(relative(ROOT, file).replace(/\\/g, "/"), readFileSync(file, "utf8"));
    };
    for (const file of walkProductionTs(resolve(ROOT, "foliplus/js"))) add(file);
    // walkProductionTs skips .d.ts; the ambient declaration is exactly where
    // the public alias lives, so it is read explicitly.
    add(resolve(ROOT, "foliplus/js/type/global.d.ts"));
    for (const file of walkFiles(resolve(ROOT, "test/js"), { extensions: [".ts"] })) {
      add(file);
    }
    cached = out;
    return new Map(out);
  };

  it("names the old type nowhere outside its reviewed aliases", () => {
    const all = sources();
    expect(all.size).toBeGreaterThanOrEqual(300);
    expect(legacyNameProblems(all)).toEqual([]);
  });

  it("turns RED on a new bare use, a stale entry and an empty scan", () => {
    const injected = sources();
    injected.set("foliplus/js/probe.ts", "const row: LayerInfo = x;");
    expect(legacyNameProblems(injected)).toContain(
      "foliplus/js/probe.ts: 1 legacy LayerInfo",
    );
    // Caching is internal: mutating one returned map must not leak to the next.
    expect(sources().has("foliplus/js/probe.ts")).toBe(false);
    const stale = sources();
    stale.delete("foliplus/js/type/global.d.ts");
    expect(legacyNameProblems(stale)).toContain(
      "foliplus/js/type/global.d.ts: stale allowlist entry",
    );
    expect(sources().has("foliplus/js/type/global.d.ts")).toBe(true);
    expect(
      legacyNameProblems(new Map([["foliplus/js/probe.ts", "const x = 1;"]])),
    ).toContain("scanned only 1 files");
  });

  it("turns RED when the loose test alias returns without a reviewed allowance", () => {
    const reintroduced = sources();
    reintroduced.set("test/js/globals.d.ts", "type LayerInfo = any;");
    expect(legacyNameProblems(reintroduced)).toContain(
      "test/js/globals.d.ts: 1 legacy LayerInfo",
    );
  });
});
