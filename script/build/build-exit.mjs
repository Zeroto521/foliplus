// script/build/build-exit — the build's exit contract: a child that did not exit 0 is a failure, never a silent success
/**
 * Exit-code mapping shared by the build entry.
 *
 * `spawnSync` leaves `status` null when the child died from a signal (POSIX)
 * or was otherwise not reaped with an exit code. Forwarding that null to
 * `process.exit(null)` exits 0, which turns a killed generator into a green
 * build. This module is the one place that decides what a child result means,
 * and it is importable from a test without triggering build.mjs's top-level
 * argv parsing.
 */

/** Fallback code for a child with no numeric exit status (signal death). */
const EXIT_FAILURE = 1;

/**
 * Explicit exit code for a finished `spawnSync` child.
 *
 * A real numeric status is preserved (0 stays success, non-zero stays that
 * code); a missing status is always a failure.
 *
 * @param {{ status: number | null, signal?: string | null }} result
 * @returns {number}
 */
const childExitCode = result => result.status ?? EXIT_FAILURE;

export { childExitCode };
