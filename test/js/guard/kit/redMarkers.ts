// test/js/guard/kit/redMarkers — R6: every guarded invariant carries a machine-checked RED marker.
//
// A marker is a `// invariant-red: <owner>` comment inside an it() body of an owner
// guard. The owner is a registered probe name or `test:<it title>`. The scanner is
// a pure function over source text, so the negative fixtures inject synthetic
// sources instead of writing production files.
import type { InvariantEntry } from "./invariantRegistry.js";

/** One `// invariant-red:` marker: where it sits and what it names. */
type RedMarker = {
  readonly file: string;
  readonly stem: string;
  readonly line: number;
  readonly owner: string;
  readonly inTestBody: boolean;
};

/** One guard file fed to the marker scan. */
type GuardSource = { readonly stem: string; readonly source: string };

const RED_MARKER = /^\s*\/\/\s*invariant-red:\s*(.+?)\s*$/;

/** Lines inside an `it(...)` callback body, by brace matching from each `it(`.
 *  No AST: the marker rule only needs body membership, and a pure function
 *  lets the negative fixtures inject synthetic sources. */
const itBodyLines = (source: string): Set<number> => {
  const lines = source.split("\n");
  const inside = new Set<number>();
  for (let start = 0; start < lines.length; start++) {
    if (!lines[start].includes("it(")) continue;
    let depth = 0;
    let isOpened = false;
    for (let line = start; line < lines.length; line++) {
      for (const ch of lines[line]) {
        if (ch === "{") {
          depth += 1;
          isOpened = true;
        } else if (ch === "}") depth -= 1;
      }
      if (isOpened) inside.add(line + 1);
      if (isOpened && depth === 0) break;
    }
  }
  return inside;
};

const redMarkersOf = (stem: string, source: string): RedMarker[] => {
  const file = `test/js/guard/${stem}.test.ts`;
  const body = itBodyLines(source);
  const markers: RedMarker[] = [];
  source.split("\n").forEach((text, index) => {
    const match = text.match(RED_MARKER);
    if (match) {
      markers.push({
        file,
        stem,
        line: index + 1,
        owner: match[1],
        inTestBody: body.has(index + 1),
      });
    }
  });
  return markers;
};

/** R6: every guarded row carries a marker inside an it() body of an owner
 *  guard; every marker names a registered probe or an existing it title; no
 *  marker sits in a non-owner guard. */
const redMarkerProblems = (
  entries: readonly InvariantEntry[],
  files: readonly GuardSource[],
  registered: readonly string[],
): string[] => {
  const problems: string[] = [];
  const probes = new Set(registered);
  const owners = new Set(entries.flatMap(entry => entry.guards));
  const markers = files.flatMap(file => redMarkersOf(file.stem, file.source));
  const sourceOf = new Map(files.map(file => [file.stem, file.source]));
  for (const marker of markers) {
    if (!marker.inTestBody) {
      problems.push(
        `${marker.file}:${marker.line}: invariant-red marker outside an it() body`,
      );
    }
    if (marker.owner.startsWith("test:")) {
      const title = marker.owner.slice("test:".length);
      const source = sourceOf.get(marker.stem) ?? "";
      if (!source.includes(`it("${title}"`) && !source.includes(`it(\`${title}\``)) {
        problems.push(
          `${marker.file}:${marker.line}: invariant-red test "${title}" does not exist`,
        );
      }
    } else if (!probes.has(marker.owner)) {
      problems.push(
        `${marker.file}:${marker.line}: invariant-red owner ${marker.owner} is not a registered probe`,
      );
    }
    if (!owners.has(marker.stem)) {
      problems.push(
        `${marker.file}:${marker.line}: invariant-red marker in a non-owner guard`,
      );
    }
  }
  for (const entry of entries) {
    if (entry.status !== "guarded") continue;
    const covered = markers.some(marker =>
      entry.guards.some(stem => marker.stem === stem),
    );
    if (!covered) problems.push(`#${entry.id}: guarded without a RED marker`);
  }
  return problems;
};

export { redMarkerProblems, redMarkersOf };
export type { GuardSource, RedMarker };
