// core/layer/command/effects — the ordered side-effect handlers for one order apply.
//
// apply.ts owns the no-op gate and the single facade resolve; this table owns
// the port calls around that resolve. It is static, synchronous and order-only:
// no retry, no debounce, no generation, no second resolve, no dynamic register.
import type { OrderDoc } from "../model/doc.js";
import type { OrderView } from "../resolve/view.js";
import type { ApplyPorts } from "./apply.js";

type EffectName =
  "assign" | "commit" | "normalizeGroups" | "persist" | "rebuild" | "publish";

type EffectContext = {
  next: OrderDoc;
  opts: { persist: boolean };
  ports: ApplyPorts;
  resolve(): OrderView;
};

type EffectHandler = {
  name: EffectName;
  run(ctx: EffectContext & { view: OrderView }): void;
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
    run: ({ opts, ports }) => {
      if (opts.persist) ports.persist();
    },
  },
  rebuild: {
    name: "rebuild",
    run: ({ ports }) => ports.rebuild(),
  },
  publish: {
    name: "publish",
    run: ({ ports }) => ports.publish(),
  },
};

/** Run the one apply effect sequence and return the facade's resolved view.
 *  `assign` runs before resolve; the remaining handlers run on that same view. */
const runEffects = (ctx: EffectContext): OrderView => {
  // assign is the only handler that runs before the resolve, so it never
  // reads `view`. The single assertion supplies the shared handler shape
  // (no double assertion, no runtime branch, no second resolve).
  EFFECT_HANDLERS.assign.run(ctx as EffectContext & { view: OrderView });
  const view = ctx.resolve();
  const withView = { ...ctx, view };
  for (const name of EFFECT_ORDER) {
    if (name !== "assign") EFFECT_HANDLERS[name].run(withView);
  }
  return view;
};

export { runEffects };
