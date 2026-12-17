// test/js/guard/shared/admission - the one admission shape and its checks.
//
// A guard's allowlist is a burn-down table: file -> name -> { reason, card }.
// The shape and its checks were copied per guard and the minimum reason length
// had already drifted (20 vs 30); they live here once so a thin reason or a
// malformed card fails the same way everywhere.

type Admission = { readonly reason: string; readonly card: string };
type AdmissionMap = Readonly<Record<string, Readonly<Record<string, Admission>>>>;

/** The one minimum reason length for every admission table. */
const MIN_ADMISSION_REASON = 30;

/** A tracking card is a real GitHub number, never a bare number or a task id. */
const ADMISSION_CARD = /^#\d+$/;

/** Problems with one entry, independent of whether it is still hit. */
const admissionEntryProblems = (
  id: string,
  admission: Admission,
  minReason: number = MIN_ADMISSION_REASON,
): string[] => {
  const problems: string[] = [];
  if (admission.reason.trim().length < minReason) {
    problems.push(`${id}: admission reason is too short`);
  }
  if (!ADMISSION_CARD.test(admission.card)) {
    problems.push(`${id}: admission card is not #<number>`);
  }
  return problems;
};

/** Every disagreement between a hit set and its admissions: an unadmitted hit,
 *  a stale admission, a thin reason or a malformed card. `keyOf` names one
 *  entry and `labelOf` keeps each guard's message prefix. */
const admissionProblems = <H>(
  hits: readonly H[],
  list: AdmissionMap,
  keyOf: (hit: H) => { readonly file: string; readonly name: string },
  labelOf: (hit: H) => string,
  minReason: number = MIN_ADMISSION_REASON,
): string[] => {
  const problems: string[] = [];
  const seen = new Set(
    hits.map(hit => {
      const key = keyOf(hit);
      return `${key.file}\u0000${key.name}`;
    }),
  );
  for (const hit of hits) {
    const key = keyOf(hit);
    if (list[key.file]?.[key.name] === undefined) {
      problems.push(`${labelOf(hit)}: no admission`);
    }
  }
  for (const [file, names] of Object.entries(list)) {
    for (const [name, admission] of Object.entries(names)) {
      const id = `${file}: ${name}`;
      if (!seen.has(`${file}\u0000${name}`)) problems.push(`${id}: stale admission`);
      problems.push(...admissionEntryProblems(id, admission, minReason));
    }
  }
  return problems;
};

export {
  ADMISSION_CARD,
  MIN_ADMISSION_REASON,
  admissionEntryProblems,
  admissionProblems,
};
export type { Admission, AdmissionMap };
