// core/layer/command/effect — the ordered side-effect handlers for one order apply.
//
// apply.ts owns the no-op gate and the single facade resolve; this table owns
// the port calls around that resolve. It is static, synchronous and order-only:
// no retry, no debounce, no generation, no second resolve, no dynamic register.
// The version is allocated once at the resolve exit and shared by rebuild and
// publish; hints are bounded category+key signals, never a second View.
import type { OrderDoc } from "../model/doc.js";
import type { OrderView } from "../resolve/view.js";
import type { ApplyOpts, ApplyPorts } from "./apply.js";
import { VIEW_CHANGE_HINT_KIND, type ViewChangeHint } from "#core/event/index.js";

const VIEW_CHANGE_HINT_LIMIT = 16;
const EMPTY_VIEW_CHANGE_HINTS: readonly ViewChangeHint[] = Object.freeze([]);

type OrderNode = OrderDoc["nodes"][string];

const hintKindOf = (
  before: OrderNode | undefined,
  after: OrderNode | undefined,
): ViewChangeHint["kind"] => {
  // A node that appeared or disappeared changed the row SET, which is what
  // membership names; ROW is for an existing row's face change.
  if (before === undefined || after === undefined) {
    return VIEW_CHANGE_HINT_KIND.MEMBERSHIP;
  }
  if (before.tombstone !== after.tombstone) return VIEW_CHANGE_HINT_KIND.MEMBERSHIP;
  if (before.parent !== after.parent || before.rank !== after.rank) {
    return VIEW_CHANGE_HINT_KIND.ORDER;
  }
  return VIEW_CHANGE_HINT_KIND.VIEW;
};

/** Bounded category+key hints derived from the two documents. More than the
 *  cap collapses to one aggregate hint; no full view ever enters the payload. */
const viewChangeHintsOf = (
  current: OrderDoc,
  next: OrderDoc,
): readonly ViewChangeHint[] => {
  const changed = new Set<string>();
  for (const [key, node] of Object.entries(next.nodes)) {
    const before = current.nodes[key];
    if (
      before?.kind !== node.kind ||
      before?.parent !== node.parent ||
      before?.rank !== node.rank ||
      before?.tombstone !== node.tombstone ||
      before?.name !== node.name ||
      before?.assignment !== node.assignment
    ) {
      changed.add(key);
    }
  }
  for (const key of Object.keys(current.nodes)) {
    if (next.nodes[key] === undefined) changed.add(key);
  }
  if (current.filters !== next.filters) changed.add("filters");
  if (changed.size === 0) {
    return [{ kind: VIEW_CHANGE_HINT_KIND.VIEW, key: "*" }];
  }
  if (changed.size > VIEW_CHANGE_HINT_LIMIT) {
    return [{ kind: VIEW_CHANGE_HINT_KIND.AGGREGATE, key: "*" }];
  }
  return [...changed].sort().map(key => ({
    // "filters" is the filter record, not a node: its identity change is a
    // data-plane repaint, not a row-set membership change.
    kind:
      key === "filters"
        ? VIEW_CHANGE_HINT_KIND.ROW
        : hintKindOf(current.nodes[key], next.nodes[key]),
    key,
  }));
};

type EffectName =
  "assign" | "commit" | "normalizeGroups" | "persist" | "rebuild" | "publish";

type EffectContext = {
  next: OrderDoc;
  opts: ApplyOpts;
  ports: ApplyPorts;
  resolve(): OrderView;
};

type EffectWithView = EffectContext & {
  view: OrderView;
  version: number;
  hints: readonly ViewChangeHint[];
};

type EffectHandler = {
  name: EffectName;
  run(ctx: EffectWithView): void;
};

const EFFECT_ORDER: readonly EffectName[] = [
  "assign",
  "commit",
  "normalizeGroups",
  "persist",
  "rebuild",
  "publish",
];

const EFFECT_HANDLERS: Readonly<Record<EffectName, EffectHandler>> = {
  assign: {
    name: "assign",
    run: ({ next, ports }) => ports.assign(next),
  },
  commit: {
    name: "commit",
    run: ({ view, ports }) => ports.commit(view),
  },
  normalizeGroups: {
    name: "normalizeGroups",
    run: ({ view, ports }) => ports.normalizeGroups(view.z),
  },
  persist: {
    name: "persist",
    run: ({ opts, ports, next }) => {
      if (
        opts.persist === true ||
        (opts.persist === "auto" && next !== ports.current)
      ) {
        ports.persist();
      }
    },
  },
  rebuild: {
    name: "rebuild",
    run: ({ ports, version }) => ports.rebuild(version),
  },
  publish: {
    name: "publish",
    run: ({ ports, version, hints }) => ports.publish(version, hints),
  },
};

/** Run the one apply effect sequence and return the facade's resolved view.
 *  `assign` runs before resolve; the remaining handlers run on that same view.
 *  The version is allocated once, immediately after the single resolve. */
const runEffects = (ctx: EffectContext): OrderView => {
  // assign is the only handler that runs before the resolve, so it never
  // reads `view`. The single assertion supplies the shared handler shape
  // (no double assertion, no runtime branch, no second resolve).
  EFFECT_HANDLERS.assign.run(ctx as EffectWithView);
  const view = ctx.resolve();
  const version = ctx.ports.nextViewVersion();
  const hints = ctx.ports.hasViewChangedListeners()
    ? viewChangeHintsOf(ctx.ports.current, ctx.next)
    : EMPTY_VIEW_CHANGE_HINTS;
  const withView: EffectWithView = { ...ctx, view, version, hints };
  let repaired = false;
  for (const name of EFFECT_ORDER) {
    if (name === "assign") continue;
    try {
      EFFECT_HANDLERS[name].run(withView);
    } catch (error) {
      // One repair for the first failure, then the tail keeps running: a
      // broken effect must not strand the later ports. A throwing repair is
      // contained too so it cannot abort the tail.
      if (!repaired) {
        repaired = true;
        try {
          ctx.ports.repair?.({ effect: name, error, view });
        } catch {
          // best effort: the tail still runs
        }
      }
    }
  }
  return view;
};

export { runEffects };
