// The body-mount guard: user-visible floating layers must mount on the
// covering surface (platform/fullscreen.ts fullscreenSurface, or
// platform/floating.ts mountFloating), never on a bare document.body.
// Native fullscreen renders only the fullscreen element's subtree, and
// foliplus's pseudo-fullscreen covers the viewport with the opaque map, so
// a body-mounted overlay is invisible in either mode.
//
// The guard catches three shapes:
//   1. direct:      document.body.appendChild(el) / document.body.append(el)
//   2. optional:    document.body?.appendChild(el)
//   3. parent-prop: parent: document.body   (passed to dom.el / mountFloating)
//
// A mount on a non-body parent (map.getContainer(), a panel element) is
// fine, and the explicit host APIs (fullscreenSurface / mountFloating) are
// the preferred forms. A mount via a variable alias (`const host =
// document.body; host.appendChild(...)`) is a KNOWN LIMITATION: the regex
// cannot track variable bindings, so a reviewer reading the diff is the
// line of defence for that shape. A comment or string literal that happens
// to mention `document.body` is not a mount and must not trip the guard.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = process.cwd();
const JS_ROOT = resolve(REPO_ROOT, "foliplus", "js");

// The call shapes that put a node on document.body directly.
const BODY_MOUNT_PATTERNS: readonly RegExp[] = [
  /\bdocument\.body\s*\??\.\s*(appendChild|append)\s*\(/,
  /\bparent\s*:\s*document\.body\b,/,
];

// Strip line comments and string literals so a mention of `document.body`
// inside a comment or a string is not treated as a mount. Crude but
// enough to prevent the common false positive.
const strip = (line: string): string =>
  line
    .replace(/\/\/.*$/, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/"[^"]*"/g, "")
    .replace(/'[^']*'/g, "");

// A mount is exempt only when the marker carries a non-empty reason. An
// empty reason does NOT exempt: the marker on its own says nothing a
// reviewer can audit.
const EXEMPT_MARKER = /\/\/\s*body-mount-exempt:/;
// The reason must be on the SAME line as the marker: [ \t]* not \\s*,
// so `// body-mount-exempt:\n` does not capture the next line as reason.
const EXEMPT_REASON = /\/\/\s*body-mount-exempt:[ \t]*(.+)/;
const MIN_REASON_LENGTH = 8;

const isExempt = (context: string): boolean => {
  // The marker must be present AND carry a substantive reason.
  if (!EXEMPT_MARKER.test(context)) return false;
  const match = EXEMPT_REASON.exec(context);
  if (match === null) return false;
  return (match[1] ?? "").trim().length >= MIN_REASON_LENGTH;
};

const scan = (lines: string[]): { line: number; source: string }[] => {
  const hits: { line: number; source: string }[] = [];
  for (let i = 0; i < lines.length; i++) {
    // Mount detection reads the stripped line (so a mention inside a comment
    // or string is not a mount), but exempt detection reads the RAW lines
    // (the marker is itself a comment).
    const stripped = strip(lines[i] ?? "");
    const isMount = BODY_MOUNT_PATTERNS.some(re => re.test(stripped));
    if (!isMount) continue;
    const context = [lines[i - 1] ?? "", lines[i] ?? ""].join("\n");
    if (isExempt(context)) continue;
    hits.push({ line: i + 1, source: (lines[i] ?? "").trim() });
  }
  return hits;
};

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
  it("every document.body mount in production carries a substantive exempt reason", () => {
    const offenders: string[] = [];
    for (const file of productionFiles(JS_ROOT)) {
      const lines = readFileSync(file, "utf8").split(/\r?\n/);
      for (const hit of scan(lines)) {
        const rel = relative(REPO_ROOT, file).replace(/\\/g, "/");
        offenders.push(`${rel}:${hit.line}  ${hit.source}`);
      }
    }
    const header = [
      "user-visible overlays must mount on the covering surface",
      "(platform/fullscreen fullscreenSurface, or platform/floating",
      "mountFloating); a bare document.body mount is invisible in native",
      `and pseudo fullscreen. Add a // body-mount-exempt: <reason> comment`,
      `(reason must be at least ${MIN_REASON_LENGTH} chars) on the mount line`,
      `or the one above. Offending sites:`,
    ].join("\n");
    expect(offenders, [header, ...offenders].join("\n")).toEqual([]);
  });

  it("a bare mount without the marker trips", () => {
    expect(scan(["document.body.appendChild(el);"])).toHaveLength(1);
  });

  it("a mount with a substantive reason does not trip", () => {
    expect(
      scan([
        "// body-mount-exempt: transient probe, removed same tick",
        "document.body.appendChild(el);",
      ]),
    ).toHaveLength(0);
  });

  it("an exempt marker with an empty reason does NOT exempt", () => {
    expect(
      scan(["// body-mount-exempt:", "document.body.appendChild(el);"]),
    ).toHaveLength(1);
  });

  it("an exempt marker with a too-short reason does NOT exempt", () => {
    expect(
      scan(["// body-mount-exempt: ok", "document.body.appendChild(el);"]),
    ).toHaveLength(1);
  });

  it("detects the optional-chaining shape", () => {
    expect(scan(["document.body?.appendChild(el);"])).toHaveLength(1);
  });

  it("detects the parent-prop shape", () => {
    expect(scan(['dom.el("div", {', "  parent: document.body,", "});"])).toHaveLength(
      1,
    );
  });

  it("a non-body parent is not the subject", () => {
    expect(scan(["map.getContainer().appendChild(el);"])).toHaveLength(0);
    expect(scan(["panel.appendChild(el);"])).toHaveLength(0);
  });

  it("a mention inside a comment or string does not trip", () => {
    expect(
      scan(["// document.body.appendChild(el); example", "const x = 1;"]),
    ).toHaveLength(0);
    expect(
      scan(['const msg = "use document.body.appendChild(el) here";']),
    ).toHaveLength(0);
  });
});
