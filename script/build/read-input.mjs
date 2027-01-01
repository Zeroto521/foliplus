#!/usr/bin/env node
// script/build/read-input — read a CLI input without throwing, so the caller's contract message owns the failure instead of a raw stack
/**
 * Shared input readers for the build CLIs.
 *
 * Callers already carry the message and exit code for a missing or malformed
 * input, but used to write them *after* a `readFileSync`/`JSON.parse` that
 * threw first: the message was unreachable and the user got an
 * ENOENT/SyntaxError stack. These readers turn every read/parse failure
 * (missing file, directory, permission, bad JSON) into a value the caller
 * branches on, so the caller's message and exit code are the ones that run.
 *
 * Two shapes, by what the caller has to say:
 *
 *   - `readTextOrNull`/`readJsonOrNull` collapse every failure to `null` — right when
 *     one branch covers all of them ("baseline file … is missing or
 *     unreadable" reads the same whether the file is absent or not JSON).
 *   - `readJson` keeps the reason, because a missing dump and a malformed dump
 *     need different sentences — `cannot read <file>` vs `<file> is not valid
 *     JSON` — and both must stay one line instead of a stack.
 */
import { readFileSync } from "node:fs";

/**
 * Read a UTF-8 text file, or null when it cannot be read.
 * @param {string} file
 * @param {(file: string, encoding: string) => string} [read] injectable for tests
 * @returns {string | null}
 */
const readTextOrNull = (file, read = readFileSync) => {
  try {
    return read(file, "utf8");
  } catch {
    return null;
  }
};

/**
 * Read and JSON-parse a file, or null when it is missing, unreadable or
 * malformed.
 * @param {string} file
 * @param {(file: string, encoding: string) => string} [read] injectable for tests
 * @returns {unknown}
 */
const readJsonOrNull = (file, read = readFileSync) => {
  const text = readTextOrNull(file, read);
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/**
 * Parse one JSON input text under the two contract sentences, named by `label`
 * (`<file>` or `stdin`). Shared so a file input and the stdin input cannot word
 * the same failure differently.
 *
 * @param {string} text
 * @param {string} label
 * @returns {{ text: string, value: unknown } | { error: string }}
 */
const parseJsonText = (text, label) => {
  try {
    return { text, value: JSON.parse(text) };
  } catch {
    return { error: `${label} is not valid JSON` };
  }
};

/**
 * Read and JSON-parse a file without throwing, keeping the failure reason.
 *
 * Returns the text as well as the value: a caller that hashes the dump (the
 * schema fingerprint) must hash the bytes it actually read, not a re-read.
 *
 * @param {string} file
 * @param {(file: string, encoding: string) => string} [read] injectable for tests
 * @returns {{ text: string, value: unknown } | { error: string }}
 *   `error` is one contract sentence naming the file: `cannot read <file>`
 *   (missing, a directory, permission denied) or `<file> is not valid JSON`.
 *   Callers print it and append the command that produces the file; nothing
 *   is folded into a generic message and no stack escapes.
 */
const readJson = (file, read = readFileSync) => {
  const text = readTextOrNull(file, read);
  return text === null ? { error: `cannot read ${file}` } : parseJsonText(text, file);
};

/**
 * Read and JSON-parse the dump piped on stdin (fd 0), under the same two
 * sentences as `readJson`. Both CLIs advertise "default: stdin", so an empty or
 * malformed pipe is a bad input like any other — not a SyntaxError stack.
 *
 * @param {(fd: number, encoding: string) => string} [read] injectable for tests
 * @param {string} [label] source name used in the failure sentence
 * @returns {{ text: string, value: unknown } | { error: string }}
 */
const readStdinJson = (read = readFileSync, label = "stdin") => {
  let text;
  try {
    text = read(0, "utf8");
  } catch {
    return { error: `cannot read ${label}` };
  }
  return parseJsonText(text, label);
};

/**
 * A failed input read, for callers that are library functions instead of entry
 * points: `runUpload` throws it, and its CLI catch prints `message` (the
 * contract sentence) rather than the error object, so an expected input
 * failure never prints a stack.
 */
class InputError extends Error {
  constructor(message) {
    super(message);
    this.name = "InputError";
  }
}

/**
 * A JSON object — not null, not an array. The shared shape check for a parsed
 * input that must be a dump/metafile object: reading succeeded but the value is
 * not the shape the caller renders, which is a bad input, not a crash.
 * @param {unknown} value
 * @returns {boolean}
 */
const isPlainObject = value =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export {
  InputError,
  isPlainObject,
  readJson,
  readJsonOrNull,
  readStdinJson,
  readTextOrNull,
};
