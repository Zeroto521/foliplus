// test/js/guard/shared/authorNameScan — write sites of the captured author name.
//
// One predicate shared by the guard and its hygiene probe: if the probe
// re-implemented the scan, a drift in the guard could keep the probe green.
import { codeOnly } from "./vocabulary-scan.js";

const OWNER_FILE = "foliplus/js/core/layer/runtime/layerInfoRegistry.ts";
const DECL_FILE = "foliplus/js/core/layer/model/layer.ts";

const isWriteLine = (line: string): boolean =>
  /\.authorName\s*=/.test(line) || /^\s*authorName\s*:/.test(line);

/** Write sites in one source, excluding the one creation-edge method and the
 *  type declaration that names the field. */
const authorNameWriteSites = (rel: string, src: string): string[] => {
  const lines = codeOnly(src).split(/\r?\n/);
  const start = lines.findIndex(l => /^\s*createLayerInfo\s*\(/.test(l));
  const end =
    start < 0 ? -1 : lines.findIndex((l, i) => i > start && /^\s{2}\}\s*$/.test(l));
  const inOwner = (i: number) =>
    rel === OWNER_FILE && start >= 0 && i > start && i < end;
  const hits: string[] = [];
  lines.forEach((line, i) => {
    if (!isWriteLine(line)) return;
    const isDecl = rel === DECL_FILE && /^\s*authorName\s*:\s*string\s*;/.test(line);
    if (inOwner(i) || isDecl) return;
    hits.push(`${rel}:${i + 1}: ${line.trim()}`);
  });
  return hits;
};

export { authorNameWriteSites };
