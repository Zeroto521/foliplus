#!/usr/bin/env node
// script/build/read-input — read a CLI input without throwing, so the caller's contract message owns the failure instead of a raw stack
/**
 * Shared input readers for the build/check CLIs.
 *
 * Callers already carry the message and exit code for a missing or malformed
 * input, but used to write them *after* a `readFileSync`/`JSON.parse` that
 * threw first: the message was unreachable and the user got an
 * ENOENT/SyntaxError stack. These readers turn every read/parse failure
 * (missing file, directory, permission, bad JSON) into `null`, so the caller's
 * existing message and exit code are the ones that run. Valid input behaves
 * exactly as before.
 */
import { readFileSync } from "fs";

/**
 * Read a UTF-8 text file, or null when it cannot be read.
 * @param {string} file
 * @param {(file: string, encoding: string) => string} [read] injectable for tests
 * @returns {string | null}
 */
const readTextOr = (file, read = readFileSync) => {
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
const readJsonOr = (file, read = readFileSync) => {
  const text = readTextOr(file, read);
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

export { readJsonOr, readTextOr };
