// test/js/script/check/patch-coverage.fixture.ts - shared helpers for the patch-coverage aspect tests.
import { resolve } from "node:path";

// A fake repo root that round-trips through toRel on every platform. A
// hard-coded Windows path ("C:/repo") would make path.resolve treat it as a
// relative path on POSIX, so toRel would stop stripping the prefix and the
// coverage keys would stop matching the diff's repo-relative paths - a
// CI-only failure (Windows local, POSIX CI).
export const REPO = resolve("/repo");

export type StatementRange = {
  start: { line: number; column: number };
  end: { line: number; column: number };
};
export type CoverageEntry = {
  statementMap: Record<string, StatementRange>;
  s: Record<string, number>;
  branchMap: Record<string, { line: number; locations: unknown[] }>;
  b: Record<string, number[]>;
};
export type PatchFile = {
  file: string;
  status?: "no-coverage";
  covered: number;
  uncovered: number;
  missing: number[];
  partials: { line: number; untaken: number; total: number }[];
};
export type PatchResult = {
  files: PatchFile[];
  covered: number;
  uncovered: number;
  total: number;
  pct: number;
  missing: { file: string; lines: number[] }[];
};
export const stmt = (startLine: number, endLine = startLine) => ({
  start: { line: startLine, column: 0 },
  end: { line: endLine, column: 0 },
});
export const entry = (
  statements: CoverageEntry["statementMap"],
  s: Record<string, number>,
  branchMap: CoverageEntry["branchMap"] = {},
  b: Record<string, number[]> = {},
): CoverageEntry => ({ statementMap: statements, s, branchMap, b });
