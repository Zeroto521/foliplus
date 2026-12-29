// script/build/registry-assert — the generated shared registry must publish every spec components import
import { namespaceKeyOf } from "./scan-registry.mjs";

/**
 * scan-registry.mjs can exit 0 after writing a partial or empty registry (a
 * scan that silently loses a spec, a generator regression, a truncated write).
 * The build would then bundle components whose shim resolves
 * `window.foliplus.core.<x>` to undefined — the failure surfaces only in the
 * browser at runtime. This module asserts the generated TEXT instead: the
 * three namespaces exist, and every spec the components import has its import
 * line. A missing namespace or spec is reported by name, and build.mjs exits
 * non-zero before esbuild runs.
 *
 * There is no manual-core exemption: every spec a component imports must be
 * published by the generated registry. The flat modules once named here now
 * live under core subdirectories and are generated through their sub-barrels.
 */
/** Namespaces every generated registry must publish, whatever the scan found. */
const REQUIRED_NAMESPACES = [
  "window.foliplus.core",
  "window.foliplus.platform",
  "window.foliplus.ui",
];

/** The import specifiers the generator can use for one scanned spec key.
 *  Keyed through namespaceKeyOf so this assertion and the emitter agree on
 *  which namespace a spec belongs to (core specs fold onto their sub barrel,
 *  `ui/index` is the flat ui root). */
const importCandidates = spec => {
  const key = namespaceKeyOf(spec);
  if (key === "ui") return ["#ui/index.js"];
  if (key === "foliplus/BaseControl") return ["#foliplus/BaseControl.js"];
  const coreSub = key.match(/^core\/([^/]+)(?:\/(.+))?$/);
  if (coreSub) {
    return [`#core/${coreSub[1]}/index.js`, `#core/${coreSub[1]}.js`];
  }
  const slash = key.indexOf("/");
  if (slash === -1) return [];
  const tier = key.slice(0, slash);
  const rest = key.slice(slash + 1);
  return [`#${tier}/${rest}.js`, `#${tier}/${rest}/index.js`];
};

/** Every completeness problem in one generated registry text; empty = complete.
 *  `publishedExports` is the spec-keyed map the generator wrote next to the
 *  registry (component scan + declared public surface). */
const registryProblems = (text, publishedExports) => {
  const problems = [];
  for (const namespace of REQUIRED_NAMESPACES) {
    if (!text.includes(namespace)) {
      problems.push(`missing namespace ${namespace}`);
    }
  }
  for (const [spec, names] of Object.entries(publishedExports)) {
    if (names.length === 0) continue;
    const candidates = importCandidates(spec);
    if (candidates.length === 0) {
      problems.push(`unrecognised spec ${spec} (${names.length} exports)`);
    } else if (!candidates.some(specifier => text.includes(specifier))) {
      problems.push(
        `spec ${spec} (${names.length} exports) has no import line (expected ${candidates.join(" or ")})`,
      );
    }
  }
  return problems;
};

export { REQUIRED_NAMESPACES, importCandidates, registryProblems };
