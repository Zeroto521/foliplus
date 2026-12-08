// test/js/guard/shared/vocabulary-scan — the scanner kit shared by the vocabulary guards.
//
// A vocabulary guard does three things: it strips comments so prose does not
// count as vocabulary, it tokenizes string literals so a union written inside
// one string is one token rather than a type, and it keeps an exact
// \`file|source line\` allowlist whose entries must stay anchored to real lines.
// Those three pieces were hand-written in every guard; they live here once so a
// scanner fix (a regex literal, a template literal) reaches all of them.
/** Marks a string-literal token in tokenized text; never occurs in source. */
const STRING_MARK = "\u0001";

/** Strip comments while preserving line structure (and columns), so an index
 *  in the result still maps to a real source line. String and template
 *  literals are copied verbatim: a `//` inside one is data, not a comment. */
const scanCode = (src: string, blankLiterals: boolean): string => {
  const out: string[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      out.push(blankLiterals ? " " : ch);
      i += 1;
      while (i < src.length) {
        if (src[i] === "\\") {
          for (const c of [src[i], src[i + 1] ?? ""]) {
            out.push(blankLiterals ? (c === "\n" ? "\n" : " ") : c);
          }
          i += 2;
          continue;
        }
        const c = src[i];
        out.push(blankLiterals ? (c === "\n" ? "\n" : " ") : c);
        i += 1;
        if (c === quote) break;
      }
      continue;
    }
    if (ch === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") {
        out.push(" ");
        i += 1;
      }
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      i += 2;
      out.push(" ", " ");
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) {
        out.push(src[i] === "\n" ? "\n" : " ");
        i += 1;
      }
      if (i < src.length) {
        out.push(" ", " ");
        i += 2;
      }
      continue;
    }
    out.push(ch);
    i += 1;
  }
  return out.join("");
};

/** Comments only: string and template contents stay visible, so a guard that
 *  looks for a token INSIDE a string (a persisted key, a class name) can still
 *  see it. */
const codeOnly = (src: string): string => scanCode(src, false);

/** Comments plus string/template literals (blanked, newlines kept): for guards
 *  that scan code shape, where a banned token quoted in a message is not a use.
 *  Regex literals stay as-is in both primitives - a caller that needs them
 *  blanked does its own selective step. */
const codeOnlyLiterals = (src: string): string => scanCode(src, true);

/** Normalize source for token matching.
 *
 *  Comments become spaces, each string literal becomes one
 *  \`STRING_MARK<classified>STRING_MARK\` token (an unclassified string becomes an
 *  empty token), and template literals are blanked whole (their \`\${...}\` is
 *  invisible to a lexer that does not parse interpolation). Newlines are
 *  preserved in every case, so a match index maps back to a real line.
 *
 *  Known and accepted consequence: a quote inside a regex literal starts a
 *  string token that swallows the rest of that line. Add a RED fixture before
 *  narrowing the scanner.
 */
const tokenizeStrings = (src: string, classify: (value: string) => string): string => {
  const out: string[] = [];
  const blank = (ch: string): string => (ch === "\n" ? "\n" : " ");
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") {
        out.push(" ");
        i += 1;
      }
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      i += 2;
      out.push(" ", " ");
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) {
        out.push(blank(src[i]));
        i += 1;
      }
      if (i < src.length) {
        out.push(" ", " ");
        i += 2;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      let value = "";
      while (j < src.length && src[j] !== quote) {
        if (src[j] === "\\") {
          value += src.slice(j, j + 2);
          j += 2;
          continue;
        }
        value += src[j];
        j += 1;
      }
      out.push(STRING_MARK, classify(value), STRING_MARK);
      for (const c of value) {
        if (c === "\n") out.push("\n");
      }
      i = j + 1;
      continue;
    }
    if (ch === "\`") {
      let j = i + 1;
      while (j < src.length) {
        if (src[j] === "\\") {
          j += 2;
          continue;
        }
        if (src[j] === "\`") break;
        out.push(blank(src[j]));
        j += 1;
      }
      i = j + 1;
      continue;
    }
    out.push(ch);
    i += 1;
  }
  return out.join("");
};

/** Keys of an exact \`file|trimmed source line\` allowlist that no longer name a
 *  real line. A file that cannot be read (deleted or renamed) makes its entries
 *  stale instead of crashing the guard. */
const staleLineAllowlist = (
  entries: Readonly<Record<string, string>>,
  readSource: (file: string) => string,
): string[] =>
  Object.keys(entries).filter(key => {
    const cut = key.indexOf("|");
    if (cut < 0) return true;
    const file = key.slice(0, cut);
    const line = key.slice(cut + 1);
    try {
      return !readSource(file)
        .split("\n")
        .some(actual => actual.trim() === line);
    } catch {
      return true;
    }
  });

export { STRING_MARK, codeOnly, codeOnlyLiterals, tokenizeStrings, staleLineAllowlist };
