// core/lifecycle/componentIdentity — one stem per component, its identity fields derived.
//
// A component's identity is three strings that always describe the same
// component: the capability namespace it registers under, the prefix of its
// artifact ids, and the suffix of its persisted record. Keeping three literals
// in step was convention; deriving them from one stem makes disagreement
// impossible. The stem is the only literal: no control-specific exception
// lives in core, so the three fields cannot disagree with each other or with
// the component's name.

/** A component's one-word identity: the control class name without `Control`,
 *  lower-cased. This is the same rule `_stem_of` applies in the Python
 *  registration guard, which cross-checks the declared stem. */
type ComponentStem = string;

/** The identity fields one component registers and persists under. */
interface ComponentIdentity {
  readonly namespace: string;
  readonly idPrefix: string;
  readonly storageSuffix: string;
}

/** The identity record for one component stem: `foliplus.<stem>`,
 *  `foliplus_<stem>`, and the stem itself as the storage suffix. */
const identityOf = (stem: ComponentStem): ComponentIdentity =>
  Object.freeze({
    namespace: `foliplus.${stem}`,
    idPrefix: `foliplus_${stem}`,
    storageSuffix: stem,
  });

export { identityOf };
