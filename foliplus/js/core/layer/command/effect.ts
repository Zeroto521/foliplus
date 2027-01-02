// core/layer/command/effect — the ordered side-effect handlers for one order apply.
//
// apply.ts owns the no-op gate and the single facade resolve; this table owns
// the port calls around that resolve. It is static, synchronous and order-only:
// no retry, no debounce, no generation, no second resolve, no dynamic register.
// The version is allocated once at the resolve exit and shared by rebuild and
// publish; hints are bounded category+key signals, never a second View.
import type { OrderDoc } from "../model/type.js";
import type { OrderView } from "../resolve/view.js";
import type { ApplyOptions, ApplyPorts } from "./apply.js";
import { VIEW_CHANGE_HINT_KIND, type ViewChangeHint } from "#core/event/index.js";

/** `auto` persists only when the run step actually changed the doc. The table
 *  is the only source of the string: the union indexes it and every
 *  construction / compare uses its member. It lives here, next to its only
 *  reader, so the effect table never reaches back into the apply pipeline. */
const PERSIST_MODE = {
  AUTO: "auto",
} as const;

type PersistMode = boolean | (typeof PERSIST_MODE)[keyof typeof PERSIST_MODE];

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
  if (changed.size === 0) {
    return [{ kind: VIEW_CHANGE_HINT_KIND.VIEW, key: "*" }];
  }
  if (changed.size > VIEW_CHANGE_HINT_LIMIT) {
    return [{ kind: VIEW_CHANGE_HINT_KIND.AGGREGATE, key: "*" }];
  }
  return [...changed].sort().map(key => ({
    kind: hintKindOf(current.nodes[key], next.nodes[key]),
    key,
  }));
};

/** The one effect vocabulary. The order table is the single source: the union
 *  is derived from it and the handler table is a full record over it, so a name
 *  added to one place and not the others is a compile error. The loop below is
 *  the only consumer and reads the table, never a name literal. */
const EFFECT_ORDER = [
  "assign",
  "commit",
  "normalizeGroups",
  "persist",
  "rebuild",
  "publish",
] as const;

type EffectName = (typeof EFFECT_ORDER)[number];

type EffectContext = {
  next: OrderDoc;
  options: ApplyOptions;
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
    run: ({ options, ports, next }) => {
      if (
        options.persistMode === true ||
        (options.persistMode === PERSIST_MODE.AUTO && next !== ports.current)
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
  let isRepaired = false;
  for (const name of EFFECT_ORDER) {
    if (name === "assign") continue;
    try {
      EFFECT_HANDLERS[name].run(withView);
    } catch (error) {
      // One repair for the first failure, then the tail keeps running: a
      // broken effect must not strand the later ports. A throwing repair is
      // contained too so it cannot abort the tail.
      if (!isRepaired) {
        isRepaired = true;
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

export type { PersistMode };
export { PERSIST_MODE, runEffects };
