import { runCli } from "../fixture.js";

// One-level shim: test/js/script is one directory below test/js.
// Script tests climb at most one level to reach the suite fixture.
export * from "../fixture.js";

/**
 * Drive one script's CLI entry in-process with `process.argv` replaced (a
 * spawned child is invisible to the coverage collector), then report the code
 * it left on `process.exitCode`; argv is restored afterwards.
 *
 * @param scriptPath — bare specifier the test wants to import
 *   (e.g. `"#script/build/bundle-fuse.mjs"`).
 * @param argv — full argv; `argv[1]` is what the CLI-entry guard compares
 *   against the module URL.
 */
export async function runEntry(scriptPath: string, argv: string[]): Promise<number> {
  const prev = process.exitCode;
  process.exitCode = 0;
  try {
    await runCli(scriptPath, argv);
    return process.exitCode ?? 0;
  } finally {
    process.exitCode = prev;
  }
}
