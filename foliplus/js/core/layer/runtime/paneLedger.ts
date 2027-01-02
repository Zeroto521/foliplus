// core/layer/runtime/paneLedger — the pane lease book.
// Responsibility: "which surface owns which pane name, and did foliplus create
// the element or adopt a pre-built one" — the ownership proof PaneManager
// consults before any DOM or bookkeeping change. Pure data: no DOM, no
// Leaflet, no CONFIG. PaneManager owns the pane elements; this class only owns
// the claims on them.
//
// Invariants:
//   - one pane name has at most one lease; the name alone is not ownership;
//   - a lease remembers its provenance — `isOwned` means this tree created the
//     element (the owner's teardown may delete it), `!isOwned` means it adopted a
//     pre-built pane (the element outlives the surface so the same id can
//     re-register without rebuilding panes);
//   - claim/retire are paired by (`name`, `owner`): a foreign owner can never
//     drop another surface's lease, and a retire reports which of
//     released / not-owner / absent happened instead of failing silently.
//
// TypeScript `private`, never an ES `#` field: component bundles are inlined
// into a Jinja2 template at render time and `class X { #f` would open a
// comment tag (`{` immediately followed by `#`). Same rule as PaneManager's
// header.
import { createLogger } from "#platform/log.js";

const log = createLogger("PaneLedger");

/** One pane booking. `isOwned` is provenance, not authority: both kinds are
 *  exclusive leases, only a created element is deleted by its owner. */
interface PaneLease {
  readonly name: string;
  readonly owner: string;
  readonly isOwned: boolean;
}

/** The three release outcomes. The table is the only source of the strings:
 *  the union indexes it and the retire comparisons use its members. */
const PANE_RELEASE_KIND = {
  RELEASED: "released",
  NOT_OWNER: "not-owner",
  ABSENT: "absent",
} as const;

/** What a release did. Callers used to get a silent `void` for all three
 *  cases; the typed answer lets the DOM decision (delete only a created pane)
 *  ride on the same result that proved the lease was ours. */
type PaneRelease =
  | { readonly kind: typeof PANE_RELEASE_KIND.RELEASED; readonly isCreated: boolean }
  | { readonly kind: typeof PANE_RELEASE_KIND.NOT_OWNER }
  | { readonly kind: typeof PANE_RELEASE_KIND.ABSENT };

class PaneLedger {
  /** Pane name -> live lease. Bounded by the live surfaces' bookings plus one
   *  constant row per `PANE_OWNER` (a focus pane belongs to no surface and is
   *  never released; that row lives with the map until `clear`). */
  private readonly leasesByName = new Map<string, PaneLease>();

  /** Element provenance: names whose element this book proved ours — created
   *  by this tree or adopted by it. It outlives the lease on purpose: an
   *  adopted or declared pane's element survives a release, and the next
   *  surface on the same name must read that as ours, not as foreign content.
   *  Only deleteElement (the element was deleted) and clear (teardown) retire
   *  a row. This is the book PaneManager asks instead of reading its own CSS
   *  class back out of the DOM. */
  private readonly ownedNames = new Set<string>();

  /** Book `name` for `owner`. Re-claiming a name this owner already holds is
   *  idempotent and keeps the provenance of the claim that built the element —
   *  a re-book must not turn a created pane into an adopted one (or the
   *  owner's teardown would leave its element on the map).
   *
   *  A claim from a different owner is a caller bug, not a state to absorb:
   *  the admission gate (`canAcquirePane`) runs before any claim, so reaching
   *  here with a foreign owner means two write paths disagree about who owns
   *  the pane. Throwing keeps that loud instead of silently reassigning. */
  claim(name: string, owner: string, isCreated: boolean): PaneLease {
    const held = this.leasesByName.get(name);
    if (held) {
      if (held.owner !== owner) {
        throw new Error(
          log.msg(
            `claim: pane "${name}" is already leased by "${held.owner}"; refusing the claim from "${owner}"`,
          ),
        );
      }
      this.ownedNames.add(name);
      return held;
    }
    const lease: PaneLease = { name, owner, isOwned: isCreated };
    this.leasesByName.set(name, lease);
    this.ownedNames.add(name);
    return lease;
  }

  /** The live lease on `name`, when any. */
  get(name: string): PaneLease | undefined {
    return this.leasesByName.get(name);
  }

  /** The owner holding `name`, when any — the read the sweep uses to release
   *  under the lease's own owner instead of a name guess. */
  ownerOf(name: string): string | undefined {
    return this.leasesByName.get(name)?.owner;
  }

  /** Whether `owner` holds `name` — the write-side gate for pane-scoped
   *  writes that resolve a pane by name. */
  leasedBy(name: string, owner: string): boolean {
    return this.leasesByName.get(name)?.owner === owner;
  }

  /** Retire a lease. Only the owner can: a foreign caller gets `not-owner`
   *  and the lease is untouched (that is the stale-owner guard, not an
   *  error). `created` is the lease's provenance, so the caller deletes DOM
   *  only for an element this tree made. */
  retire(name: string, owner: string): PaneRelease {
    const held = this.leasesByName.get(name);
    if (!held) return { kind: PANE_RELEASE_KIND.ABSENT };
    if (held.owner !== owner) return { kind: PANE_RELEASE_KIND.NOT_OWNER };
    this.leasesByName.delete(name);
    return { kind: PANE_RELEASE_KIND.RELEASED, isCreated: held.isOwned };
  }

  /** Whether the element behind a name is this book's — created or adopted by
   *  this tree, whether or not a lease is live right now. The one ownership
   *  answer the manager consults; the element's CSS class is not a title
   *  deed. */
  hasElement(name: string): boolean {
    return this.ownedNames.has(name);
  }

  /** Drop element provenance for a name whose element was deleted (the one
   *  point where ours stops being true before teardown). */
  deleteElement(name: string): void {
    this.ownedNames.delete(name);
  }

  /** Every live lease, in claim order. */
  entries(): IterableIterator<[string, PaneLease]> {
    return this.leasesByName.entries();
  }

  /** Number of live leases. */
  get size(): number {
    return this.leasesByName.size;
  }

  /** Drop every lease — `PaneManager.destroy`'s terminal step. */
  clear(): void {
    this.leasesByName.clear();
    this.ownedNames.clear();
  }

  /** Teardown guard: assert no lease is live, naming the survivors. Element
   *  rows are not leases: they describe elements that may outlive the manager
   *  (the teardown leaves the DOM alone), so only the leases must be empty
   *  here. Used by
   *  `PaneManager.destroy` after its clears (cannot throw on a correct run)
   *  and by tests that pin the destroy end state. Not a production policy — a
   *  non-empty ledger at destroy is a defect, and a defect should be loud. */
  assertEmpty(label = "PaneLedger"): void {
    if (this.leasesByName.size === 0) return;
    const survivors = Array.from(
      this.leasesByName.values(),
      lease => `"${lease.name}" (${lease.owner})`,
    );
    throw new Error(
      log.msg(
        `${label}: pane ledger not empty after teardown — ${this.leasesByName.size} lease(s) survived: ${survivors.join(", ")}`,
      ),
    );
  }
}

export { PANE_RELEASE_KIND, PaneLedger };
