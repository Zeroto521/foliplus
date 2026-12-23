// script/check/lexical-mask — one JS lexical masker for the tooling guards: comments, strings, templates and regex, with source length and line numbers preserved.
/**
 * The guards that read JS source need the same answer to one question: which
 * characters are code? Before this module every guard answered it with its own
 * scanner, so a quote inside a regex or a `//` inside a template could be read
 * as code by one guard and as text by another.
 *
 * `maskSource` is the single state machine:
 *
 *   - comments are always blanked (line and block, including unterminated);
 *   - quoted strings and template text are kept by default; with
 *     `strings: true` their contents are blanked, while a template's `${...}`
 *     expressions stay code;
 *   - a regex literal is recognised from the preceding token; with
 *     `regex: true` its body and flags are blanked, the delimiters stay.
 *
 * The output is always the same length as the input and keeps every line
 * terminator, so a caller's line numbers, pins and character offsets remain
 * valid. An unterminated string or regex recovers at the next line terminator
 * instead of masking the rest of the file.
 *
 * Regex-versus-division is a token heuristic, not a parser. It handles the
 * common value positions (operators, opening brackets, prefix keywords) and a
 * `)` that closes an `if`/`for`/`while`/`switch`/`catch`/`with` header. Known
 * limits: an object-literal `}` followed by a division, regex after a
 * non-control `)`, and exotic ASI positions can be misread. A misread changes
 * which literal is masked; this is a lexical filter, never a security boundary.
 */

/** Positions after which a `/` opens a regex literal rather than a division. */
const REGEX_PREFIX_CHARS = new Set("(,=:[!&|?{};+-*%<>~^".split(""));
/** Keywords after which a `/` opens a regex literal. */
const REGEX_PREFIX_WORDS = new Set(
  "return throw typeof instanceof in of new delete void case do else yield await".split(
    " ",
  ),
);
/** `)` closing one of these headers is followed by a statement, so `/` is regex. */
const CONTROL_PAREN_WORDS = new Set(["if", "for", "while", "switch", "catch", "with"]);

/**
 * Does a `/` after this (already masked) prefix open a regex literal?
 *
 * A regex can only start where a value is expected: after an operator, an
 * opening bracket or a prefix keyword. After an identifier, a number, `)` or
 * `]` the slash is normally a division. The control-header exception above is
 * what keeps `if (x) /re/.test(y)` from being read as a division.
 */
const startsRegex = text => {
  let j = text.length - 1;
  while (j >= 0 && /\s/.test(text[j])) j -= 1;
  if (j < 0) return true;
  const ch = text[j];
  if (ch === ")") return closesControlParen(text, j);
  // `x++ / 2` and `x-- / 2` are divisions even though `+`/`-` are prefixes.
  if ((ch === "+" || ch === "-") && text[j - 1] === ch) return false;
  if (REGEX_PREFIX_CHARS.has(ch)) return true;
  if (!/[\w$]/.test(ch)) return false;
  let k = j;
  while (k >= 0 && /[\w$]/.test(text[k])) k -= 1;
  return REGEX_PREFIX_WORDS.has(text.slice(k + 1, j + 1));
};

/** True when the `)` at `close` closes a control-flow header. Scans backwards
 *  over the already-masked prefix; token-level, not a parser. */
const closesControlParen = (text, close) => {
  let depth = 0;
  for (let i = close; i >= 0; i -= 1) {
    if (text[i] === ")") depth += 1;
    else if (text[i] === "(") {
      depth -= 1;
      if (depth !== 0) continue;
      let end = i - 1;
      while (end >= 0 && /\s/.test(text[end])) end -= 1;
      let start = end;
      while (start >= 0 && /[\w$]/.test(text[start])) start -= 1;
      return CONTROL_PAREN_WORDS.has(text.slice(start + 1, end + 1));
    }
  }
  return false;
};

/**
 * Consume one escape sequence, preserving line terminators exactly.
 *
 * A masked escape normally becomes two spaces. A backslash-newline (a line
 * continuation inside a string or template) must keep the newline, or the
 * caller's line numbers would shift; `\r\n` counts as one terminator.
 *
 * @returns {{text: string, width: number, newline: boolean}}
 */
const consumeEscape = (source, index, mask) => {
  const next = source[index + 1];
  if (next === undefined) {
    return { text: mask ? " " : source[index], width: 1, newline: false };
  }
  if (next === "\n" || next === "\r") {
    const width = next === "\r" && source[index + 2] === "\n" ? 3 : 2;
    const newline = source.slice(index + 1, index + width);
    return {
      text: (mask ? " " : source[index]) + newline,
      width,
      newline: true,
    };
  }
  return {
    text: mask ? "  " : source[index] + next,
    width: 2,
    newline: false,
  };
};

/**
 * One lexical pass over JS source.
 *
 * @param {string} source
 * @param {{strings?: boolean, regex?: boolean}} [options]
 * @returns {string} masked source, same length, every line terminator kept
 */
const maskSource = (source, { strings = false, regex = false } = {}) => {
  let out = "";
  let i = 0;
  const stack = [{ kind: "code" }];
  let regexClass = false;
  let regexClassStart = false;

  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    const frame = stack[stack.length - 1];

    if (frame.kind === "line-comment") {
      if (ch === "\n" || ch === "\r") {
        stack.pop();
        out += ch;
      } else {
        out += " ";
      }
      i += 1;
      continue;
    }

    if (frame.kind === "block-comment") {
      if (ch === "*" && next === "/") {
        stack.pop();
        out += "  ";
        i += 2;
        continue;
      }
      out += ch === "\n" || ch === "\r" ? ch : " ";
      i += 1;
      continue;
    }

    if (frame.kind === "regex") {
      if (ch === "\\") {
        const escape = consumeEscape(source, i, regex);
        if (escape.newline) stack.pop();
        out += escape.text;
        i += escape.width;
        continue;
      }
      if (ch === "\n" || ch === "\r") {
        // An unterminated regex must not mask the rest of the file.
        stack.pop();
        out += ch;
        i += 1;
        continue;
      }
      if (ch === "[" && !regexClass) {
        regexClass = true;
        regexClassStart = true;
      } else if (regexClass) {
        if (ch === "]" && !regexClassStart) regexClass = false;
        else if (ch === "]" || (regexClassStart && ch !== "^")) {
          regexClassStart = false;
        }
      } else if (ch === "/") {
        stack.pop();
        out += ch;
        i += 1;
        // Flags are part of the literal, not code. Blank them in mask mode;
        // in keep mode they remain ordinary characters.
        if (regex) {
          while (i < source.length && /[A-Za-z]/.test(source[i])) {
            out += " ";
            i += 1;
          }
        }
        continue;
      }
      out += regex ? " " : ch;
      i += 1;
      continue;
    }

    if (frame.kind === "string") {
      if (ch === "\\") {
        const escape = consumeEscape(source, i, strings);
        out += escape.text;
        i += escape.width;
        continue;
      }
      if (ch === frame.quote) {
        stack.pop();
        out += ch;
        i += 1;
        continue;
      }
      if (ch === "\n" || ch === "\r") {
        // A quoted string cannot span lines: recover instead of masking the
        // rest of an unterminated one.
        stack.pop();
        out += ch;
        i += 1;
        continue;
      }
      out += strings ? " " : ch;
      i += 1;
      continue;
    }

    if (frame.kind === "template") {
      if (ch === "\\") {
        const escape = consumeEscape(source, i, strings);
        out += escape.text;
        i += escape.width;
        continue;
      }
      if (ch === "`") {
        stack.pop();
        out += ch;
        i += 1;
        continue;
      }
      if (ch === "$" && next === "{") {
        out += "${";
        stack.push({ kind: "expr", depth: 1 });
        i += 2;
        continue;
      }
      out += strings ? (ch === "\n" || ch === "\r" ? ch : " ") : ch;
      i += 1;
      continue;
    }

    // code, or a template interpolation
    if (ch === "/" && next === "/") {
      stack.push({ kind: "line-comment" });
      out += "  ";
      i += 2;
      continue;
    }
    if (ch === "/" && next === "*") {
      stack.push({ kind: "block-comment" });
      out += "  ";
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      stack.push({ kind: "string", quote: ch });
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "`") {
      stack.push({ kind: "template" });
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "/" && startsRegex(out)) {
      stack.push({ kind: "regex" });
      regexClass = false;
      regexClassStart = false;
      out += ch;
      i += 1;
      continue;
    }
    if (frame.kind === "expr") {
      if (ch === "{") frame.depth += 1;
      else if (ch === "}") {
        frame.depth -= 1;
        if (frame.depth === 0) stack.pop();
      }
    }
    out += ch;
    i += 1;
  }
  return out;
};

/** Comments only: strings, templates and regexes are kept verbatim. */
const stripComments = source => maskSource(source);

/** Code only: comments plus string, template and regex contents are blanked;
 *  length and line numbers are preserved. */
const maskNonCode = source => maskSource(source, { strings: true, regex: true });

export { maskNonCode, maskSource, stripComments };
