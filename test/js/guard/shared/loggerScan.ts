// test/js/guard/shared/loggerScan — the one reader of `createLogger(...)`
// literal arguments for the logger-vocabulary guards.
//
// A logger name is a vocabulary fact, so the scan is textual by design: it
// classifies the first argument of every call (a plain literal or a no-arg
// thunk that only returns one), and leaves dynamic names (`CONFIG.name`,
// `m.config.name`, injected `this.log`) alone. Comments are stripped first, so
// prose naming a call is never a violation and line numbers still point at
// real code. Two guards share it so "what counts as a hardcoded name" cannot
// drift between control and ui.
import { stripComments } from "./source-scan.js";

export type LoggerLiteral = { file: string; line: number; literal: string };

/** The first-argument string literals of every createLogger(...) in source,
 *  including a no-arg thunk that only returns a literal (`() => "Name"` or
 *  `() => { return "Name"; }`). */
export const literalLoggerArgs = (
  source: string,
): { index: number; literal: string }[] => {
  const found: { index: number; literal: string }[] = [];
  const re =
    /createLogger\(\s*(?:\(\s*\)\s*=>\s*(?:\{\s*return\s+)?)?(["'`])([^"'`]*)\1/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(source)) !== null) {
    // An interpolated template is a dynamic name, not a hardcoded one.
    if (match[1] === "`" && match[2].includes("${")) continue;
    found.push({ index: match.index, literal: match[2] });
  }
  return found;
};

/** 1-based line of a character index in source. */
export const lineOf = (source: string, index: number): number =>
  source.slice(0, index).split("\n").length;

/** Every literal logger argument in a file -> file map, with its line. */
export const literalLoggers = (sources: ReadonlyMap<string, string>): LoggerLiteral[] =>
  [...sources].flatMap(([file, source]) => {
    const code = stripComments(source);
    return literalLoggerArgs(code).map(({ index, literal }) => ({
      file,
      line: lineOf(code, index),
      literal,
    }));
  });
