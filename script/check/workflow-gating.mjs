// script/check/workflow-gating — pure scanner for the docs-only CI fast-path shape.
// Reports structural drift in the classify/gate contract without reading files:
// the caller supplies workflow YAML text and a spec, so the same logic runs in
// fixtures and against the real workflows.

const CODE = "needs.classify.outputs.code == 'true'";
const CODE_RE = /needs\.classify\.outputs\.code\s*==\s*['"]true['"]/;
const SKIP_RE = /needs\.classify\.outputs\.code\s*!=\s*['"]true['"]/;

/** @typedef {{head: string, ifLine: string | null}} ParsedStep */
/** @typedef {{name: string, header: string[], headerIf: string | null, steps: ParsedStep[]}} ParsedJob */

/** @param {string} raw
 *  @returns {ParsedJob[]} */
const parseJobs = raw => {
  const jobs = [];
  let inJobs = false;
  let job = null;
  let step = null;
  let foldedIf = false;
  for (const line of raw.split(/\r?\n/)) {
    if (/^jobs:\s*$/.test(line)) {
      inJobs = true;
      continue;
    }
    if (!inJobs) continue; // on: / permissions: / env: subkeys are not jobs
    const jobHead = /^  ([A-Za-z_][\w-]*):\s*$/.exec(line);
    if (jobHead) {
      job = { name: jobHead[1], header: [], headerIf: null, steps: [] };
      jobs.push(job);
      step = null;
      foldedIf = false;
      continue;
    }
    if (!job) continue;
    if (/^      - (?:name|uses|run|id):/.test(line)) {
      step = { head: line.trim(), ifLine: null };
      job.steps.push(step);
      continue;
    }
    const headerIf = /^    if:\s*(.*)$/.exec(line);
    if (headerIf) {
      job.headerIf = headerIf[1].trim();
      foldedIf = job.headerIf === ">-" || job.headerIf === ">";
      continue;
    }
    if (foldedIf && /^      +\S/.test(line) && !/^      - /.test(line)) {
      // GitHub's folded `if: >-` puts the expression on following lines.
      job.headerIf += ` ${line.trim()}`;
      continue;
    }
    if (/^    \S/.test(line)) {
      foldedIf = false;
      job.header.push(line.trim());
    }
    const stepIf = /^        if:\s*(.*)$/.exec(line);
    if (stepIf && step) step.ifLine = stepIf[1].trim();
  }
  return jobs;
};

const scanWorkflow = (raw, spec) => {
  const out = [];
  const jobs = new Map(parseJobs(raw).map(j => [j.name, j]));
  const classify = jobs.get("classify");
  if (spec.classify) {
    if (!classify) {
      out.push(`${spec.file}: missing classify job`);
    } else {
      if (!classify.header.some(l => l.startsWith("outputs:"))) {
        out.push(`${spec.file}: classify must publish a code output`);
      }
      if (!classify.steps.some(s => s.head.includes("classify-diff"))) {
        out.push(`${spec.file}: classify must run the classify-diff action`);
      }
      const ungated = classify.steps.filter(s => s.ifLine === null);
      if (ungated.length !== 2) {
        out.push(
          `${spec.file}: classify bootstrap must be exactly 2 ungated steps, got ${ungated.length}`,
        );
      }
    }
  } else if (spec.ungatedWorkflows) {
    if (classify) out.push(`${spec.file}: must not add a classify job`);
    for (const job of jobs.values()) {
      if (job.headerIf && CODE_RE.test(job.headerIf)) {
        out.push(`${spec.file}:${job.name}: must not carry the code gate`);
      }
      for (const step of job.steps) {
        if (step.ifLine && CODE_RE.test(step.ifLine)) {
          out.push(`${spec.file}:${job.name}: step-level code gate forbidden`);
        }
      }
    }
  }
  for (const name of spec.gated ?? []) {
    const job = jobs.get(name);
    if (!job) {
      out.push(`${spec.file}: missing gated job ${name}`);
      continue;
    }
    if (!job.headerIf || !CODE_RE.test(job.headerIf)) {
      out.push(`${spec.file}:${name}: missing job-level code gate`);
    }
    if (
      !job.header.some(l =>
        /^needs:\s*(?:\[[^\]]*classify[^\]]*\]|classify)\s*$/.test(l),
      )
    ) {
      out.push(`${spec.file}:${name}: gated job must need classify`);
    }
    for (const step of job.steps) {
      if (step.ifLine && CODE_RE.test(step.ifLine)) {
        out.push(`${spec.file}:${name}: step-level code gate is not allowed`);
      }
    }
  }
  // A required matrix job cannot be skipped at the job level: GitHub then
  // emits no check run for any cell, so the "latest" cell stays Expected and
  // blocks the PR forever. The gate must be the first no-op STEP instead.
  for (const name of spec.matrixGated ?? []) {
    const job = jobs.get(name);
    if (!job) {
      out.push(`${spec.file}: missing matrix job ${name}`);
      continue;
    }
    if (job.headerIf && CODE_RE.test(job.headerIf)) {
      out.push(`${spec.file}:${name}: required matrix job must run unconditionally`);
    }
    if (!job.header.includes("strategy:")) {
      out.push(`${spec.file}:${name}: matrix job must declare strategy:`);
    }
    // The first step is the docs-only no-op: it runs exactly when code did
    // NOT change, keeping the matrix context alive. Every real step below it
    // carries the positive gate, possibly combined with a matrix condition.
    if (!job.steps[0]?.ifLine || !SKIP_RE.test(job.steps[0].ifLine)) {
      out.push(`${spec.file}:${name}: first step must be the docs-only no-op`);
    }
    for (const step of job.steps.slice(1)) {
      if (!step.ifLine || !CODE_RE.test(step.ifLine)) {
        out.push(`${spec.file}:${name}: a real matrix step lacks the code gate`);
      }
    }
  }
  for (const name of spec.ungated ?? []) {
    const job = jobs.get(name);
    if (!job) {
      out.push(`${spec.file}: missing unconditional job ${name}`);
      continue;
    }
    if (
      (job.headerIf && CODE_RE.test(job.headerIf)) ||
      job.steps.some(s => s.ifLine && CODE_RE.test(s.ifLine))
    ) {
      out.push(`${spec.file}:${name}: must stay unconditional (no code gate)`);
    }
  }
  for (const name of spec.eventOnly ?? []) {
    const job = jobs.get(name);
    if (!job) {
      out.push(`${spec.file}: missing publish job ${name}`);
      continue;
    }
    if (!job.headerIf || !job.headerIf.includes("github.event_name == 'push'")) {
      out.push(`${spec.file}:${name}: publish job needs a push-only job-level if`);
    }
    if (job.headerIf?.includes("pull_request")) {
      out.push(`${spec.file}:${name}: publish job must never run on a pull request`);
    }
  }
  return out;
};

export { CODE, parseJobs, scanWorkflow };
