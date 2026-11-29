// The body-mount guard: user-visible floating layers must mount on the
// covering surface (platform/fullscreen.ts fullscreenSurface, or
// platform/floating.ts mountFloating), never on a bare document.body.
// Native fullscreen renders only the fullscreen element's subtree, and
// foliplus's pseudo-fullscreen covers the viewport with the opaque map, so
// a body-mounted overlay is invisible in either mode. The audit
// (.foliplus/notes/fullscreen-visibility-audit.md) walked every production
// mount site: the legitimate body mounts are transient or measurement probes
// (download anchor, glyph/marker/color probes) and carry an inline
// `// body-mount-exempt:` reason; a new visible mount has no such excuse and
// must go through the covering-surface contract.
//
// The guard is deliberately narrow: it catches the direct
// `document.body.appendChild(...)` / `document.body.append(...)` call shape.
// A mount on a non-body parent (map.getContainer(), a panel element) is
// fine, and the explicit host APIs (fullscreenSurface / mountFloating) are
// the preferred forms. A mount on a variable holding document.body is not
// caught here - that shape is rare enough that a reviewer reading the diff
// is a better line of defence than a regex that would false-positive on
// map-container and panel mounts.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = process.cwd();
const JS_ROOT = resolve(REPO_ROOT, "foliplus", "js");

// The two direct call shapes that put a node on document.body.
const BODY_MOUNT = /\bdocument\.body\s*\.\s*(appendChild|append)\s*\(/;

// A mount is exempt when the same line or the one above carries the marker.
// The comment names why the overlay is transient, invisible, or a
// measurement probe - the three shapes the covering-surface contract does
// not apply to.
const EXEMPT = /\/\/\s*body-mount-exempt:/;

/** Scan a list of source lines for body mounts that lack the exempt
 *  marker. Shared by the production walk and the negative fixture. */
const scan = (lines: string[]): { line: number; source: string }[] => {
  const hits: { line: number; source: string }[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!BODY_MOUNT.test(lines[i]!)) continue;
    const context = [lines[i - 1] ?? "", lines[i] ?? ""].join("\n");
    if (EXEMPT.test(context)) continue;
    hits.push({ line: i + 1, source: (lines[i] ?? "").trim() });
  }
  return hits;
};

/** Walk every production .ts under foliplus/js/ (tests and scripts have
 *  their own trees and are not the guard's subject). */
const productionFiles = (dir: string, out: string[] = []): string[] => {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const stat = statSync(full);
    if (stat.isDirectory()) productionFiles(full, out);
    else if (name.endsWith(".ts")) out.push(full);
  }
  return out;
};

describe("body-mount guard", () => {
  it("every document.body mount in production carries a body-mount-exempt reason", () => {
    const offenders: string[] = [];
    for (const file of productionFiles(JS_ROOT)) {
      const lines = readFileSync(file, "utf8").split(/\r?\n/);
      for (const hit of scan(lines)) {
        const rel = relative(REPO_ROOT, file).replace(/\\/g, "/");
        offenders.push(`${rel}:${hit.line}  ${hit.source}`);
      }
    }
    const reason = [
      "user-visible overlays must mount on the covering surface",
      "(platform/fullscreen fullscreenSurface, or platform/floating",
      "mountFloating); a bare document.body mount is invisible in native",
      "and pseudo fullscreen. If this mount is transient, invisible, or a",
      "measurement probe, add a `// body-mount-exempt: <reason>` comment on",
      "the mount line or the one above. Offending sites:",
      ...offenders,
    ].join("\n");
    expect(offenders, reason).toEqual([]);
  });

  it("the exempt marker is load-bearing: a bare mount without it trips, with it does not", () => {
    // Negative fixture: the guard must reject a bare mount and accept the
    // same mount carrying the marker. Pinning this on a synthetic snippet
    // (rather than relying on production to contain a bad example) keeps
    // the guard honest when the codebase happens to have no offenders.
    const bare = "document.body.appendChild(el);";
    const marked =
      "// body-mount-exempt: transient, removed in the same tick\n" +
      "document.body.appendChild(el);";
    expect(scan(bare.split("\n"))).toHaveLength(1);
    expect(scan(marked.split("\n"))).toHaveLength(0);
  });

  it("a non-body parent mount is not the guard's subject", () => {
    // Counter-proof for the "direct body mount only" contract: a mount on
    // map.getContainer() or a panel element must not trip the scanner.
    const onMap = "map.getContainer().appendChild(el);";
    const onParent = "panel.appendChild(el);";
    expect(scan(onMap.split("\n"))).toHaveLength(0);
    expect(scan(onParent.split("\n"))).toHaveLength(0);
  });
});
