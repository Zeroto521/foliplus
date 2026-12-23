// test/js/guard/shared/derivedCaches — the declaration table of layer-scope
// derived caches, each with its one invalidation source, plus the pure
// scanners the derived-caches guard asserts against.
//
// Test-side on purpose: the table is a guard specification, not runtime
// behavior, and the dead-export contract treats a production module consumed
// only by tests as dead. A cache that is written from a second place, or that
// grows a second invalidation source, is a silent divergence between a derived
// value and the fact it mirrors; this table is the one place that says who may
// write each cache and what invalidates it.
import { walkProductionTs } from "./source-scan.js";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

const COUNT = "foliplus/js/control/LayerControl/domain/count.ts";
const SURFACE = "foliplus/js/core/layer/runtime/layerSurface.ts";
const PANE = "foliplus/js/core/layer/runtime/pane.ts";
const ALPHA = "foliplus/js/core/layer/paint/canvasAlpha.ts";
const CAPABILITY = "foliplus/js/core/layer/runtime/capabilityProbe.ts";
const REVISION = "foliplus/js/core/layer/runtime/revisionStore.ts";
const CONTENT = "foliplus/js/core/layer/runtime/contentChange.ts";
const EVENT = "foliplus/js/core/event/const.ts";

/** One invalidation expression and the functions allowed to contain it. */
export interface InvalidationSite {
  /** Repo-relative file the expression must appear in. */
  readonly file: string;
  /** Exact source fragment that performs the invalidation. */
  readonly expr: string;
  /** Enclosing functions allowed to contain it: exactly one occurrence each. */
  readonly owners: readonly string[];
}

/** How a cache stops being trusted. */
export type CacheInvalidation =
  /** The cached answer can never go stale for its key; reason is mandatory. */
  | { readonly kind: "immutable"; readonly reason: string }
  /** The writer overwrites the value, so the write is the invalidation. */
  | { readonly kind: "write-through"; readonly fn: string }
  /** Entries are gated on a revision counter owned by another declared cache. */
  | { readonly kind: "version-gated"; readonly versionOf: string }
  /** Invalidation happens through exactly the declared expressions. */
  | { readonly kind: "funnel"; readonly sites: readonly InvalidationSite[] };

/** One storage of a cache and the only functions allowed to write it. */
export interface CacheWrite {
  readonly file: string;
  /** Source expression of the cache container or mirrored field. */
  readonly storage: string;
  /** Enclosing functions allowed to write it; every one must still write. */
  readonly funnels: readonly string[];
}

export interface DerivedCacheDecl {
  readonly name: string;
  readonly writes: readonly CacheWrite[];
  readonly invalidation: CacheInvalidation;
  /** A mirror of the same fact already owned by another guard: this table
   *  does not re-pin it, it only fails when the owning guard disappears. */
  readonly mirror?: {
    readonly file: string;
    readonly storage: string;
    readonly guardedBy: string;
  };
}

/** The six true same-kind derived caches. Every write point must sit inside a
 *  declared funnel and every mutable cache must name its one invalidation. */
export const DERIVED_CACHES: readonly DerivedCacheDecl[] = [
  {
    name: "countCache",
    writes: [
      {
        file: COUNT,
        storage: "countCache",
        funnels: ["getFeatureCount", "forgetCount", "invalidateType"],
      },
    ],
    invalidation: { kind: "version-gated", versionOf: "revisionStore" },
  },
  {
    name: "layerType",
    writes: [
      {
        file: SURFACE,
        storage: "this.cachedGeometryType",
        funnels: ["geometryType"],
      },
      {
        file: SURFACE,
        storage: "this.geometryTypeCached",
        funnels: ["geometryType", "invalidate"],
      },
    ],
    invalidation: {
      kind: "funnel",
      sites: [{ file: COUNT, expr: "surface?.invalidate", owners: ["invalidateType"] }],
    },
    mirror: {
      file: COUNT,
      storage: "layerInfo.type",
      guardedBy: "derived-field-write-points",
    },
  },
  {
    name: "discoveryCache",
    writes: [
      {
        file: PANE,
        storage: "this.discoveryCache",
        funnels: ["discoverChildPanes", "destroy"],
      },
    ],
    invalidation: {
      kind: "funnel",
      sites: [
        { file: PANE, expr: "this.generation++", owners: ["invalidateDiscovery"] },
      ],
    },
  },
  {
    name: "canvasAlpha",
    writes: [{ file: ALPHA, storage: "layerAlphas", funnels: ["setLayerAlpha"] }],
    invalidation: { kind: "write-through", fn: "setLayerAlpha" },
  },
  {
    name: "glyphCapableIcon",
    writes: [
      {
        file: CAPABILITY,
        storage: "glyphCapableIcon",
        funnels: ["canPaintGlyphOnIcon"],
      },
    ],
    invalidation: {
      kind: "immutable",
      reason:
        "keyed by the authored icon instance: its createIcon output is a pure function of the icon type and the instance's options never mutate, so a stored answer cannot go stale",
    },
  },
  {
    name: "revisionStore",
    writes: [
      { file: REVISION, storage: "revisions", funnels: ["rowsOf", "drop", "clear"] },
      { file: REVISION, storage: "rows", funnels: ["rowsOf", "bump", "drop"] },
    ],
    invalidation: {
      kind: "funnel",
      sites: [
        { file: CONTENT, expr: "revisionStore.bump", owners: ["process"] },
        { file: COUNT, expr: "revisionStore.delete", owners: ["forgetCount"] },
      ],
    },
  },
];

/** A terminal event channel and the consumer registration it must keep. */
export interface EventChannelDecl {
  /** Member name in the EVENTS vocabulary (not the wire string). */
  readonly event: string;
  /** Declared when no internal subscriber is intended; reason is mandatory. */
  readonly externalOnly?: { readonly reason: string };
}

/** Terminal events fed by a declared cache invalidation. */
export const DERIVED_EVENT_CHANNELS: readonly EventChannelDecl[] = [
  { event: "LAYER_CONTENT_CHANGED" },
];

export interface CacheWriteSite {
  readonly file: string;
  readonly line: number;
  readonly storage: string;
  readonly enclosing: string;
  readonly kind: "set" | "delete" | "clear" | "assign";
}

/** The named function/method that lexically contains a node. */
const enclosing = (node: ts.Node, sf: ts.SourceFile): string => {
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (ts.isConstructorDeclaration(current)) return "constructor";
    if (
      ts.isFunctionDeclaration(current) ||
      ts.isMethodDeclaration(current) ||
      ts.isGetAccessorDeclaration(current) ||
      ts.isSetAccessorDeclaration(current) ||
      ts.isFunctionExpression(current) ||
      ts.isArrowFunction(current)
    ) {
      if (current.name) return current.name.getText(sf);
      // A const-assigned function has no own name; its binding is the funnel
      // owner the table names (setLayerAlpha, canPaintGlyphOnIcon, ...).
      const parent = current.parent;
      if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) {
        return parent.name.text;
      }
      if (ts.isPropertyAssignment(parent)) return parent.name.getText(sf);
      // An inline callback belongs to the named method that registers it
      // (the content funnel's subscriber lives inside listen()). Keep climbing
      // instead of attributing the write to "(anonymous)".
    }
    current = current.parent;
  }
  return "(top-level)";
};

const WRITE_METHODS = { set: "set", delete: "delete", clear: "clear" } as const;

/** Collect every write to a declared storage in one source text. */
export const cacheWriteSites = (
  file: string,
  src: string,
  storages: readonly string[],
): CacheWriteSite[] => {
  const wanted = new Set(storages);
  const sf = ts.createSourceFile(
    file,
    src,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const hits: CacheWriteSite[] = [];
  const lineOf = (node: ts.Node): number =>
    sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const method = node.expression.name.text;
      const kind = (WRITE_METHODS as Record<string, CacheWriteSite["kind"]>)[method];
      const storage = node.expression.expression.getText(sf);
      if (kind && wanted.has(storage)) {
        hits.push({
          file,
          line: lineOf(node),
          storage,
          enclosing: enclosing(node, sf),
          kind,
        });
      }
    }
    if (
      ts.isBinaryExpression(node) &&
      /^(=|[+\-*/|&^]?=|\*\*=|\?\?=|&&=|\|\|=)$/.test(node.operatorToken.getText(sf)) &&
      wanted.has(node.left.getText(sf))
    ) {
      hits.push({
        file,
        line: lineOf(node),
        storage: node.left.getText(sf),
        enclosing: enclosing(node, sf),
        kind: "assign",
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
};

/** Every production TS source, keyed by repo-relative path. One walk for
 *  every scanner in this file and in the guard. */
export const productionSources = (root: string): Record<string, string> => {
  const sources: Record<string, string> = {};
  for (const abs of walkProductionTs(join(root, "foliplus/js"))) {
    sources[relative(root, abs).replace(/\\/g, "/")] = readFileSync(abs, "utf8");
  }
  return sources;
};

/** Every declared-storage write in the production tree. */
export const collectCacheWrites = (
  root: string,
  decls: readonly DerivedCacheDecl[] = DERIVED_CACHES,
): CacheWriteSite[] => {
  const byFile = new Map<string, string[]>();
  for (const decl of decls) {
    for (const write of decl.writes) {
      const list = byFile.get(write.file) ?? [];
      list.push(write.storage);
      byFile.set(write.file, list);
    }
  }
  const sites: CacheWriteSite[] = [];
  for (const [file, src] of Object.entries(productionSources(root))) {
    const storages = byFile.get(file);
    if (!storages) continue;
    sites.push(...cacheWriteSites(file, src, storages));
  }
  return sites;
};

const formatSites = (sites: readonly CacheWriteSite[]): string =>
  sites.length === 0
    ? "  (none)"
    : sites
        .map(
          s => `  ${s.file}:${s.line} ${s.enclosing} writes ${s.storage} (${s.kind})`,
        )
        .join("\n");

/** R5: every write sits in a declared funnel, and every declared funnel still
 *  writes. Pure, so the injection test runs the same predicate as the real
 *  tree assertion. */
export const cacheWriteProblems = (
  decl: DerivedCacheDecl,
  sites: readonly CacheWriteSite[],
): string[] => {
  const problems: string[] = [];
  const own = sites.filter(s =>
    decl.writes.some(w => w.file === s.file && w.storage === s.storage),
  );
  if (own.length === 0) {
    problems.push(
      `${decl.name}: no write point found - the declaration no longer matches the cache`,
    );
    return problems;
  }
  for (const write of decl.writes) {
    const atStorage = own.filter(
      s => s.file === write.file && s.storage === write.storage,
    );
    for (const site of atStorage) {
      if (!write.funnels.includes(site.enclosing)) {
        problems.push(
          `${decl.name}: unregistered write point\n${formatSites([site])}\n  declared funnels: ${write.funnels.join(", ")}`,
        );
      }
    }
    for (const funnel of write.funnels) {
      if (!atStorage.some(s => s.enclosing === funnel)) {
        problems.push(
          `${decl.name}: declared funnel ${funnel} in ${write.file} no longer writes ${write.storage}`,
        );
      }
    }
  }
  return problems;
};

/** R5/R6 problems for the whole table against one tree. */
export const derivedCacheProblems = (
  root: string,
  decls: readonly DerivedCacheDecl[] = DERIVED_CACHES,
): string[] => {
  const problems: string[] = [];
  const sites = collectCacheWrites(root, decls);
  const sourceOf = (file: string): string => readFileSync(join(root, file), "utf8");
  for (const decl of decls) {
    const own = sites.filter(s =>
      decl.writes.some(w => w.file === s.file && w.storage === s.storage),
    );
    problems.push(...cacheWriteProblems(decl, own));
    if (own.length === 0) continue;
    const invalidation = decl.invalidation;
    if (invalidation.kind === "immutable") {
      if (invalidation.reason.trim().length === 0) {
        problems.push(`${decl.name}: immutable cache needs a reason`);
      }
      if (own.some(s => s.kind === "delete" || s.kind === "clear")) {
        problems.push(`${decl.name}: immutable cache is deleted or cleared`);
      }
      if (own.length !== 1) {
        problems.push(
          `${decl.name}: immutable cache has ${own.length} write points, expected 1`,
        );
      }
    }
    if (invalidation.kind === "write-through") {
      if (own.some(s => s.kind === "delete" || s.kind === "clear")) {
        problems.push(`${decl.name}: write-through cache is also deleted or cleared`);
      }
      if (!own.some(s => s.enclosing === invalidation.fn)) {
        problems.push(
          `${decl.name}: write-through owner ${invalidation.fn} does not write the cache`,
        );
      }
    }
    if (invalidation.kind === "version-gated") {
      const first = decl.writes[0];
      const reader = first ? sourceOf(first.file) : "";
      if (!reader.includes(`${invalidation.versionOf}.get(`)) {
        problems.push(
          `${decl.name}: version-gated cache never reads ${invalidation.versionOf}.get(...)`,
        );
      }
      if (!decls.some(d => d.name === invalidation.versionOf)) {
        problems.push(
          `${decl.name}: version source ${invalidation.versionOf} is not a declared cache`,
        );
      }
    }
    if (invalidation.kind === "funnel") {
      for (const site of invalidation.sites) {
        problems.push(...invalidationSiteProblems(sourceOf(site.file), site));
      }
    }
    if (decl.mirror) {
      if (!sourceOf(decl.mirror.file).includes(decl.mirror.storage)) {
        problems.push(
          `${decl.name}: declared mirror ${decl.mirror.storage} is gone from ${decl.mirror.file}`,
        );
      }
      const owner = readFileSync(
        join(root, "test/js/guard", `${decl.mirror.guardedBy}.test.ts`),
        "utf8",
      );
      if (owner.trim().length === 0) {
        problems.push(
          `${decl.name}: mirror owner guard ${decl.mirror.guardedBy} is empty`,
        );
      }
    }
  }
  return problems;
};

/** The invalidation key of a node: a call is matched by its callee
 *  (\`revisionStore.bump\`), an increment or assignment by its full text. */
const invalidationKey = (node: ts.Node, sf: ts.SourceFile): string | null => {
  if (ts.isCallExpression(node)) return node.expression.getText(sf);
  if (ts.isPostfixUnaryExpression(node) || ts.isPrefixUnaryExpression(node)) {
    return node.getText(sf);
  }
  if (ts.isBinaryExpression(node)) return node.left.getText(sf);
  return null;
};

/** R6 for one invalidation expression: it must occur exactly once per owner. */
export const invalidationSiteProblems = (
  src: string,
  site: InvalidationSite,
): string[] => {
  const sf = ts.createSourceFile(
    site.file,
    src,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (invalidationKey(node, sf) === site.expr) found.push(enclosing(node, sf));
    ts.forEachChild(node, visit);
  };
  visit(sf);
  const problems: string[] = [];
  for (const owner of site.owners) {
    const count = found.filter(f => f === owner).length;
    if (count !== 1) {
      problems.push(
        `${site.file}: "${site.expr}" occurs ${count} times in ${owner}, expected exactly 1`,
      );
    }
  }
  const stray = found.filter(f => !site.owners.includes(f));
  if (stray.length > 0) {
    problems.push(
      `${site.file}: second invalidation source for "${site.expr}" in ${stray.join(", ")}`,
    );
  }
  return problems;
};

/** R7: a declared event channel keeps a consumer or an external-only reason. */
export const eventChannelProblems = (
  sources: Readonly<Record<string, string>>,
  eventSource: string,
  channels: readonly EventChannelDecl[] = DERIVED_EVENT_CHANNELS,
): string[] => {
  const problems: string[] = [];
  for (const channel of channels) {
    if (!new RegExp(`\\b${channel.event}:\\s*"`).test(eventSource)) {
      problems.push(`${channel.event}: not a member of the EVENTS vocabulary`);
    }
    const subscribers = Object.values(sources).reduce(
      (n, src) =>
        n +
        [...src.matchAll(new RegExp(`\\.on\\(\\s*EVENTS\\.${channel.event}\\b`, "g"))]
          .length,
      0,
    );
    if (subscribers === 0 && !channel.externalOnly) {
      problems.push(
        `${channel.event}: no internal consumer and not registered external-only`,
      );
    }
    if (
      subscribers === 0 &&
      channel.externalOnly &&
      channel.externalOnly.reason.trim().length === 0
    ) {
      problems.push(`${channel.event}: external-only registration needs a reason`);
    }
    if (subscribers > 0 && channel.externalOnly) {
      problems.push(
        `${channel.event}: registered external-only but ${subscribers} internal consumer(s) still subscribe`,
      );
    }
  }
  return problems;
};

export { EVENT, enclosing };
