// test/js/guard/layerapi-privileged-face - the public face is classified and every read slot is pure data.
//
// The LayerAPI is the one public contract. This guard checks three things on the
// interface AST, never on a text regex:
//   1. every member is classified (read / write / register / factory / action),
//      with the table matching the interface both ways, and no member optional;
//   2. a read slot's declared type, followed recursively through interfaces,
//      aliases and imports, contains no Leaflet/DOM object, registry record,
//      internal object or function (callback parameters included);
//   3. the public type module exports only the declared contract types.
// The old `privileged` exception section is gone: a leak is a failure, not a
// declared privilege.
import { CURRENT_MILESTONE, MILESTONES } from "./shared/invariantRegistry.js";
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
} from "./shared/privilegedFace.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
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

const apiOf = (members: string): string => `interface LayerAPI {\n${members}\n}\n`;

describe("LayerAPI slot classification", () => {
  it("classifies every interface member exactly once", () => {
    expect(slotClassProblems(layerApiMembers(read(QTYPE)), SLOT_CLASS)).toEqual([]);
  });

  it("turns RED on an unclassified slot", () => {
    expect(slotClassProblems(["view", "reveal"], { view: "read" })).toContain(
      "reveal: unclassified LayerAPI slot",
    );
  });

  it("turns RED on a stale classification row", () => {
    expect(
      slotClassProblems(["view"], { view: "read", ghost: "read" } as Record<
        string,
        SlotClass
      >),
    ).toContain("ghost: classified but not a LayerAPI slot");
  });

  it("turns RED on an invalid class value", () => {
    expect(
      slotClassProblems(["view"], { view: "readable" as unknown as SlotClass }),
    ).toContain("view: invalid class readable");
  });

  it("does not pass vacuously on an empty interface", () => {
    expect(slotClassProblems([], {})).toContain(
      "anti-vacuous: no LayerAPI member found",
    );
    expect(slotClassProblems(["setVisible"], { setVisible: "write" })).toContain(
      "anti-vacuous: no read slot classified",
    );
  });
});

describe("LayerAPI has no optional slot", () => {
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
      "view: optional LayerAPI slot (the contract is all-required)",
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
    const stub = 'mountMapApi(map, "LayerAPI", { capabilities, ghost });';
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

  it("turns RED on an internal snapshot type export", () => {
    const injected = `${read(QTYPE)}\nexport type { SnapshotPoint };\n`;
    expect(publicTypeExportProblems(injected)).toContain(
      "SnapshotPoint: exported but not a declared public type",
    );
  });

  it("turns RED on a declared type that is not exported", () => {
    expect(publicTypeExportProblems("export type { LayerAPI };")).toContain(
      "LayerView: declared public type is not exported",
    );
  });

  it("turns RED on an empty export list", () => {
    expect(publicTypeExportProblems("interface LayerAPI {}")).toContain(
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
  const CALLERS = [
    "core/layer/api.ts",
    "control/LayerControl/ui/lifecycle.ts",
  ] as const;
  const readCallers = (): Map<string, string> =>
    new Map(CALLERS.map(file => [file, read(`foliplus/js/${file}`)]));

  it("keeps the exact first-party caller set", () => {
    expect(LAYER_CONTROL_CALLS).toHaveLength(2);
    expect(
      read("foliplus/js/core/layer/api.ts").match(/const hasLayerControl = /g) ?? [],
    ).toHaveLength(1);
    expect(layerControlCallProblems(readCallers())).toEqual([]);
  });

  it("turns RED when a pinned caller is renamed away", () => {
    const sources = readCallers();
    sources.delete("control/LayerControl/ui/lifecycle.ts");
    expect(layerControlCallProblems(sources)).toContain(
      "R15 control/LayerControl/ui/lifecycle.ts: pinned caller no longer calls hasLayerControl",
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
