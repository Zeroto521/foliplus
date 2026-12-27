import { stripComments, walkFiles } from "./kit/sourceScan.js";
// test/js/guard/hidden-filter-read-source — the hidden mask has one read facade and the visibility verdict one assembly point.
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const JS_ROOT = join(ROOT, "foliplus", "js");
const SKIP = new Set(["node_modules", "dist", "coverage", ".agents"]);
const READ_FACADE = "core/layer/query/hidden.ts";
const INDEX_OWNER = "core/layer/runtime/leafHiddenState.ts";

/** The one factory that creates a leaf-hidden index. Receivers are derived from
 *  it, so a renamed field or a second owner is still scanned. */
const INDEX_FACTORY = "createLeafHiddenIndex";
/** The methods that make up the hidden-index read surface. */
const READ_METHODS = ["asSets", "filterSetOf", "has", "size", "hasBit"] as const;

type ReceiverMap = ReadonlyMap<string, ReadonlySet<string>>;

/** Per file: every name that holds or receives a leaf-hidden index. Deriving by
 *  file keeps a common name like index from matching in unrelated files. */
const receiversByFile = (files: Record<string, string>): ReceiverMap => {
  const out = new Map<string, ReadonlySet<string>>();
  for (const [file, text] of Object.entries(files)) {
    const aliases = new Set(
      [
        ...text.matchAll(
          new RegExp(
            `type\\s+(\\w+)\\s*=\\s*ReturnType<typeof\\s+${INDEX_FACTORY}`,
            "g",
          ),
        ),
      ].map(match => match[1]),
    );
    const typeAlt = [`ReturnType<typeof\\s*${INDEX_FACTORY}>`, ...aliases].join("|");
    const names = new Set<string>();
    for (const match of text.matchAll(
      new RegExp(
        `(?:const|let|var|private|public|protected|readonly)\\s+(?:readonly\\s+)?(\\w+)\\s*(?::[^=;\\n]+)?=\\s*${
          INDEX_FACTORY
        }\\s*\\(`,
        "g",
      ),
    )) {
      names.add(match[1]);
    }
    for (const match of text.matchAll(
      new RegExp(`(\\w+)\\s*:\\s*(?:${typeAlt})\\b`, "g"),
    )) {
      names.add(match[1]);
    }
    if (names.size > 0) out.set(file, names);
  }
  return out;
};

/** Reads of a hidden index in one file, by that file's own receiver names. */
const directReads = (file: string, text: string, receivers: ReceiverMap): string[] => {
  const names = receivers.get(file);
  if (!names?.size) return [];
  const read = new RegExp(
    `\\b(?:${[...names].join("|")})\\s*\\.\\s*(?:${READ_METHODS.join("|")})\\s*\\(`,
    "g",
  );
  return [...text.matchAll(read)].map(match => match[0]);
};

/** Each exemption is a contract, not a permanent pass: the file must exist, its
 *  anchor must still describe the exempted shape, and a file that reads the
 *  index must still have a real read. A renamed, deleted or emptied exemption
 *  fails here instead of silently widening the guard. */
/** The read forwards the query facade must keep one-for-one: a single
 *  surviving read is not enough, because dropping one forward silently widens
 *  every consumer that reads that method directly. */
/** The facade forwards every read except the raw set accessor, derived from
 *  the one read vocabulary so a new method cannot be forgotten here. */
const FACADE_FORWARDS = READ_METHODS.filter(method => method !== "asSets");

const EXEMPTIONS: ReadonlyArray<{
  file: string;
  /** Read methods the exempt file must forward through its derived receiver;
   *  the owner defines them itself, so its list is empty. */
  forwards: readonly string[];
  anchor: RegExp;
}> = [
  {
    file: READ_FACADE,
    forwards: FACADE_FORWARDS,
    anchor: /filterSetOf:\s*id\s*=>\s*\w+\.filterSetOf\(/,
  },
  {
    file: INDEX_OWNER,
    forwards: [],
    anchor: new RegExp(`const\\s+${INDEX_FACTORY}\\b[\\s\\S]*filterSetOf:`),
  },
];
const staleExemptions = (
  files: Record<string, string>,
  receivers: ReceiverMap,
): string[] =>
  EXEMPTIONS.flatMap(({ file, forwards, anchor }) => {
    const text = files[file];
    if (text === undefined) return [`${file}: missing exempt file`];
    if (!anchor.test(text)) return [`${file}: stale anchor`];
    const reads = directReads(file, text, receivers);
    const missing = forwards.filter(
      method => !reads.some(read => read.includes(`.${method}(`)),
    );
    if (missing.length > 0) {
      return [`${file}: exemption does not forward ${missing.join(", ")}`];
    }
    return [];
  });

const sources = (): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const file of walkFiles(JS_ROOT, { skip: SKIP, extensions: [".ts"] })) {
    out[relative(JS_ROOT, file).replace(/\\/g, "/")] = readFileSync(file, "utf8");
  }
  return out;
};

const BANNED_VIEW = /\b(?:hiddenFilterSets|asSets)\s*\(/g;
/** The one module allowed to assemble the five-factor visibility verdict. */
const VISIBILITY_OWNER = "control/LayerControl/domain/visibility.ts";
const VERDICT_ASSEMBLY = /\bresolveVisibility\s*\(/g;

const violations = (files: Record<string, string>): string[] => {
  const receivers = receiversByFile(files);
  const found: string[] = [];
  for (const [file, src] of Object.entries(files)) {
    if (file !== READ_FACADE && file !== INDEX_OWNER) {
      for (const read of directReads(file, src, receivers)) {
        found.push(
          `${file}: direct ${INDEX_FACTORY} read outside the query facade: ${read}`,
        );
      }
    }
    // The compatibility view is banned everywhere, exemptions included.
    for (const match of src.matchAll(BANNED_VIEW)) {
      found.push(`${file}: banned compatibility view ${match[0]}`);
    }
  }
  return found;
};

/** A second visibility chain would assemble the verdict somewhere else (or
 *  twice); the shared resolve primitive is the single source of that AND. */
const visibilityViolations = (files: Record<string, string>): string[] => {
  const found: string[] = [];
  for (const [file, src] of Object.entries(files)) {
    if (!file.startsWith("control/LayerControl/")) continue;
    // Comments are stripped first: a doc comment naming the assembly call must
    // not count as a second chain (a reader greps the call, not the prose).
    const calls = [...stripComments(src).matchAll(VERDICT_ASSEMBLY)].length;
    if (calls === 0) continue;
    if (file !== VISIBILITY_OWNER) {
      found.push(`${file}: visibility verdict assembled outside ${VISIBILITY_OWNER}`);
    } else if (calls > 1) {
      found.push(`${file}: second visibility chain (${calls} resolveVisibility calls)`);
    }
  }
  return found;
};

describe("hidden filter read source", () => {
  it("routes every Filter-bit read through the query facade", () => {
    const files = sources();
    const receivers = receiversByFile(files);
    expect(files[READ_FACADE]).toBeDefined();
    expect(files[READ_FACADE]).toContain("HIDDEN_BIT.Filter");
    // Anti-vacuous: the derivation must actually find receivers.
    expect(
      [...receivers.values()].reduce((count, names) => count + names.size, 0),
    ).toBeGreaterThan(0);
    expect(staleExemptions(files, receivers)).toEqual([]);
    expect(violations(files)).toEqual([]);
  });

  it("a renamed receiver is still scanned", () => {
    const files = sources();
    const owner = "control/LayerControl/controller.ts";
    const broken = {
      ...files,
      [owner]: `${files[owner].replaceAll(
        "hiddenIndex",
        "mysteryMask",
      )}\nvoid (() => mysteryMask.filterSetOf("probe"));\n`,
    };
    expect(violations(broken)).toContain(
      `${owner}: direct ${
        INDEX_FACTORY
      } read outside the query facade: mysteryMask.filterSetOf(`,
    );
  });

  it("a new index owner is scanned", () => {
    const files = sources();
    const owner = "control/LayerControl/controller.ts";
    const broken = {
      ...files,
      [owner]: `${
        files[owner]
      }\nconst probeIndex = createLeafHiddenIndex();\nvoid (() => probeIndex.filterSetOf("x"));\n`,
    };
    expect(violations(broken)).toContain(
      `${owner}: direct ${
        INDEX_FACTORY
      } read outside the query facade: probeIndex.filterSetOf(`,
    );
  });

  it("a revoked filterSetOf forward is stale", () => {
    const files = sources();
    const broken = {
      ...files,
      [READ_FACADE]: files[READ_FACADE].replace(
        "filterSetOf: id => index.filterSetOf(id),",
        "filterSetOf: id => undefined,",
      ),
    };
    expect(broken[READ_FACADE]).not.toBe(files[READ_FACADE]);
    expect(staleExemptions(broken, receiversByFile(broken))).toEqual([
      `${READ_FACADE}: stale anchor`,
    ]);
  });

  it("a facade that drops one forward is stale", () => {
    const files = sources();
    const broken = {
      ...files,
      [READ_FACADE]: files[READ_FACADE].replace(
        "hasBit: (id, leaf) => index.hasBit(id, leaf, HIDDEN_BIT.Filter),",
        "hasBit: () => false,",
      ),
    };
    expect(broken[READ_FACADE]).not.toBe(files[READ_FACADE]);
    expect(staleExemptions(broken, receiversByFile(broken))).toEqual([
      `${READ_FACADE}: exemption does not forward hasBit`,
    ]);
  });

  it("assembles the visibility verdict in exactly one place", () => {
    const files = sources();
    expect(files[VISIBILITY_OWNER]).toBeDefined();
    expect(
      [...stripComments(files[VISIBILITY_OWNER]).matchAll(VERDICT_ASSEMBLY)].length,
    ).toBe(1);
    expect(visibilityViolations(files)).toEqual([]);
  });

  it("a comment naming the assembly call is not a second chain", () => {
    // The guard strips comments before counting, so a doc comment that names
    // resolveVisibility must not read as a second assembly point.
    const prose = `// see resolveVisibility for the verdict\nresolveVisibility({} as never);\n`;
    expect([...stripComments(prose).matchAll(VERDICT_ASSEMBLY)].length).toBe(1);
  });

  it("a second visibility chain is RED", () => {
    const files = sources();
    const owner = "control/LayerControl/controller.ts";
    const broken = {
      ...files,
      [owner]: `${files[owner]}\nvoid (() => resolveVisibility({} as never));\n`,
    };
    expect(visibilityViolations(broken)).toContain(
      `${owner}: visibility verdict assembled outside ${VISIBILITY_OWNER}`,
    );
  });

  it("a revived compatibility set view is RED", () => {
    const files = sources();
    const owner = "control/LayerControl/controller.ts";
    const broken = {
      ...files,
      [owner]: `${files[owner]}\nvoid (() => this.hiddenFilterSets());\n`,
    };
    expect(violations(broken)).toContain(
      `${owner}: banned compatibility view hiddenFilterSets(`,
    );
  });

  it("a compatibility view inside the exempt facade is RED too", () => {
    const files = sources();
    const broken = {
      ...files,
      [READ_FACADE]: `${files[READ_FACADE]}\nvoid (() => index.asSets());\n`,
    };
    expect(violations(broken)).toContain(
      `${READ_FACADE}: banned compatibility view asSets(`,
    );
  });

  it("keeps every scan exemption live, not stale", () => {
    const files = sources();
    expect(staleExemptions(files, receiversByFile(files))).toEqual([]);
    // Teeth: without the owners the check reports them instead of passing.
    expect(staleExemptions({}, new Map())).toEqual([
      `${READ_FACADE}: missing exempt file`,
      `${INDEX_OWNER}: missing exempt file`,
    ]);
  });
});
