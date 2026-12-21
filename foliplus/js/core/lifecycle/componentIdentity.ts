// core/lifecycle/componentIdentity — one stem per component, its identity fields derived.
//
// A component's identity is three strings that always describe the same
// component: the capability namespace it registers under, the prefix of its
// artifact ids, and the suffix of its persisted record. Keeping three literals
// in step was convention; deriving them from one stem makes disagreement
// impossible. A component that genuinely needs a different field says so in
// IDENTITY_OVERRIDES with a reason, and the registry guard fails a stale entry.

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

/** Fields that deliberately differ from the stem-derived default. One entry
 *  per real exception, with its reason; a stale entry is a guard failure. */
const IDENTITY_OVERRIDES: Readonly<
  Record<string, { readonly storageSuffix?: string }>
> = {
  /** The crop rectangle record predates the component stem. */
  export: { storageSuffix: "export_rect" },
};

/** The identity record for one component stem: `foliplus.<stem>`,
 *  `foliplus_<stem>`, and the stem itself as the storage suffix unless an
 *  override names another value. */
const identityOf = (stem: ComponentStem): ComponentIdentity =>
  Object.freeze({
    namespace: `foliplus.${stem}`,
    idPrefix: `foliplus_${stem}`,
    storageSuffix: IDENTITY_OVERRIDES[stem]?.storageSuffix ?? stem,
  });

export { identityOf };
