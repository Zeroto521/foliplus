// core/event/producer.ts — the typed capability through which a control
// declares and emits its own events.
//
// Identity lives in the shared `core/lifecycle/controlIdentity` registry; this
// module only adds the event vocabulary (channel rules, component-owned names)
// and the payload contract. A control never touches the bus directly: the
// producer needs an `emit` callback, not the EventBus class.
import {
  type ControlIdentity,
  type ControlIdentityRegistry,
  type OwnerEntry,
  type OwnerId,
} from "../lifecycle/controlIdentity.js";
import { EVENTS, ORIGIN_KIND, PROGRAMMATIC_VIA } from "./const.js";
import type { EventOrigin } from "./type.js";
import { createLogger } from "#platform/log.js";

const log = createLogger("EventProducer");

/** Channel: lower case, optional `:` segments; the length cap is separate. */
const CHANNEL_PATTERN = /^[a-z][a-z0-9-]*(?::[a-z0-9-]+)*$/;
const CHANNEL_MAX_LENGTH = 48;
const WIRE_NAME_MAX_LENGTH = 81;

const MAX_DEPTH = 8;
const MAX_NODES = 1000;
const MAX_STRING_LENGTH = 100_000;
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

/** The component-owned notifications a producer may emit by name. Everything
 *  else in `EVENTS` is core-owned. */
const CONTROL_EVENTS = [
  EVENTS.BEFORE_EXPORT,
  EVENTS.AFTER_EXPORT,
  EVENTS.LAYER_OVERLAY_CLEAR,
] as const;
type ControlEventName = (typeof CONTROL_EVENTS)[number];

type ControlPayloadMode = "void" | "json";

interface ControlEventDeclaration {
  /** Local channel; the wire name is `${namespace}:${channel}`. */
  readonly channel: string;
  /** "void" (default): no payload; "json": validated frozen JSON value. */
  readonly payload?: ControlPayloadMode;
}

type ControlEventOutcome =
  { readonly ok: true } | { readonly ok: false; readonly error: unknown };

interface ControlEventOperation {
  produce(name: ControlEventName): this;
  produce(channel: string, payload: unknown): this;
  settle(): ControlEventOutcome;
}

interface ControlEventProducer {
  readonly identity: ControlIdentity;
  readonly active: boolean;
  declare(contract: ControlEventDeclaration): boolean;
  produce(name: ControlEventName): void;
  produce(channel: string, payload: unknown): void;
  begin(): ControlEventOperation;
}

/** One validated delivery, already resolved to its wire name. */
type Delivery = {
  readonly event: string;
  readonly payload?: unknown;
  readonly withPayload: boolean;
};

type Validation =
  | { readonly kind: "ok" }
  | { readonly kind: "ignored" }
  | { readonly kind: "misuse"; readonly error: Error };

const originOf = (): EventOrigin => ({
  kind: ORIGIN_KIND.PROGRAMMATIC,
  via: PROGRAMMATIC_VIA.SELF,
});

const isControlEvent = (name: string): name is ControlEventName =>
  (CONTROL_EVENTS as readonly string[]).includes(name);

/** Why `channel` is not a legal local name under `namespace`, or null. */
const channelProblem = (namespace: string, channel: string): string | null => {
  if (!CHANNEL_PATTERN.test(channel)) {
    return `channel "${channel}" must match ${CHANNEL_PATTERN.source}`;
  }
  if (channel.length > CHANNEL_MAX_LENGTH) {
    return `channel "${channel}" is longer than ${CHANNEL_MAX_LENGTH}`;
  }
  if (`${namespace}:${channel}`.length > WIRE_NAME_MAX_LENGTH) {
    return `wire name "${namespace}:${channel}" is longer than ${WIRE_NAME_MAX_LENGTH}`;
  }
  return null;
};

type PayloadCheck =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly reason: string };

/** Validate a JSON payload: finite numbers only, no undefined/function/symbol/
 *  bigint, plain objects and dense arrays, no cycle, no forbidden key, and the
 *  depth/node/string caps. */
const checkedPayload = (value: unknown): PayloadCheck => {
  let nodes = 0;
  const seen = new Set<object>();
  const walk = (current: unknown, depth: number, path: string): string | null => {
    nodes += 1;
    if (nodes > MAX_NODES) return `${path}: more than ${MAX_NODES} nodes`;
    if (typeof current === "string") {
      return current.length > MAX_STRING_LENGTH
        ? `${path}: string longer than ${MAX_STRING_LENGTH}`
        : null;
    }
    if (typeof current === "number") {
      return Number.isFinite(current) ? null : `${path}: numbers must be finite`;
    }
    if (current === null || typeof current === "boolean") return null;
    if (typeof current !== "object") {
      return `${path}: unsupported ${typeof current}`;
    }
    if (seen.has(current)) return `${path}: circular reference`;
    seen.add(current);
    if (Array.isArray(current)) {
      if (depth > MAX_DEPTH) return `${path}: deeper than ${MAX_DEPTH}`;
      for (let index = 0; index < current.length; index += 1) {
        if (!(index in current)) return `${path}[${index}]: sparse array`;
        const problem = walk(current[index], depth + 1, `${path}[${index}]`);
        if (problem) return problem;
      }
      return null;
    }
    const proto = Object.getPrototypeOf(current);
    if (proto !== Object.prototype && proto !== null) {
      return `${path}: not a plain object`;
    }
    if (depth > MAX_DEPTH) return `${path}: deeper than ${MAX_DEPTH}`;
    for (const [key, child] of Object.entries(current)) {
      if (FORBIDDEN_KEYS.has(key)) return `${path}.${key}: forbidden key`;
      const problem = walk(child, depth + 1, `${path}.${key}`);
      if (problem) return problem;
    }
    return null;
  };
  const problem = walk(value, 1, "$");
  return problem ? { ok: false, reason: problem } : { ok: true, value };
};

/** Frozen deep copy: the caller's object is never frozen or mutated. */
const frozenCopy = (value: unknown): unknown => {
  if (Array.isArray(value)) return Object.freeze(value.map(frozenCopy));
  if (value !== null && typeof value === "object") {
    const copy: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) copy[key] = frozenCopy(child);
    return Object.freeze(copy);
  }
  return value;
};

/** Declared contracts per active owner; cleared with the owner's release. */
const contractsByOwner = new Map<OwnerId, Map<string, ControlPayloadMode>>();

const contractsOf = (ownerId: OwnerId): Map<string, ControlPayloadMode> => {
  let contracts = contractsByOwner.get(ownerId);
  if (!contracts) {
    contracts = new Map();
    contractsByOwner.set(ownerId, contracts);
  }
  return contracts;
};

type Emit = (event: string, payload: unknown, origin: EventOrigin) => void;

/** Create one instance-bound producer. `emit` is the only bus-shaped input. */
const createProducer = (
  emit: Emit,
  registry: ControlIdentityRegistry,
  entry: OwnerEntry,
): ControlEventProducer => {
  const { ownerId, namespace } = entry.identity;
  const declared = new Map<string, ControlPayloadMode>();
  let active = true;

  const allowed = (): boolean => {
    if (active && registry.currentOwner(namespace) === ownerId) return true;
    log.warn(
      `inactive event producer for "${namespace}" (owner ${ownerId}, last ${registry.lastOwner(namespace)}) ignored the call`,
    );
    return false;
  };

  /** Validate one production and hand the delivery to `deliver`. "ignored"
   *  means logged and dropped (inactive owner, unsafe payload); "misuse" is a
   *  programming error the direct call throws. */
  const validated = (
    nameOrChannel: string,
    args: unknown[],
    deliver: (delivery: Delivery) => void,
  ): Validation => {
    if (!allowed()) return { kind: "ignored" };
    if (isControlEvent(nameOrChannel)) {
      if (args.length > 0) {
        return {
          kind: "misuse",
          error: new Error(`${nameOrChannel} takes no payload`),
        };
      }
      deliver({ event: nameOrChannel, withPayload: false });
      return { kind: "ok" };
    }
    const mode = declared.get(nameOrChannel);
    if (mode === undefined) {
      return {
        kind: "misuse",
        error: new Error(
          `channel "${nameOrChannel}" was not declared by "${namespace}"`,
        ),
      };
    }
    const event = `${namespace}:${nameOrChannel}`;
    if (mode === "void") {
      // The typed signature always passes the payload argument; for a void
      // channel only an explicit undefined is accepted.
      if (args.length > 0 && args[0] !== undefined) {
        return {
          kind: "misuse",
          error: new Error(`channel "${nameOrChannel}" is void`),
        };
      }
      deliver({ event, withPayload: false });
      return { kind: "ok" };
    }
    if (args.length !== 1) {
      return {
        kind: "misuse",
        error: new Error(`channel "${nameOrChannel}" takes exactly one payload`),
      };
    }
    const checked = checkedPayload(args[0]);
    if (!checked.ok) {
      log.warn(`invalid payload for "${event}": ${checked.reason}`);
      return { kind: "ignored" };
    }
    deliver({ event, payload: frozenCopy(checked.value), withPayload: true });
    return { kind: "ok" };
  };

  const send = ({ event, payload, withPayload }: Delivery): void => {
    emit(event, withPayload ? payload : undefined, originOf());
  };

  const producer: ControlEventProducer = {
    identity: entry.identity,
    get active() {
      return active && registry.currentOwner(namespace) === ownerId;
    },
    declare: contract => {
      if (!allowed()) return false;
      const problem = channelProblem(namespace, contract.channel);
      if (problem) {
        log.warn(problem);
        return false;
      }
      const mode = contract.payload ?? "void";
      const shared = contractsOf(ownerId).get(contract.channel);
      if (shared !== undefined && shared !== mode) {
        log.warn(
          `channel "${namespace}:${contract.channel}" is already declared as ${shared}, not ${mode}`,
        );
        return false;
      }
      contractsOf(ownerId).set(contract.channel, mode);
      declared.set(contract.channel, mode);
      return true;
    },
    produce: ((nameOrChannel: string, ...args: unknown[]) => {
      const result = validated(nameOrChannel, args, send);
      if (result.kind === "misuse") throw result.error;
    }) as ControlEventProducer["produce"],
    begin: () => {
      const queue: Delivery[] = [];
      let failure: unknown;
      const operation: ControlEventOperation = {
        produce: ((nameOrChannel: string, ...args: unknown[]) => {
          const result = validated(nameOrChannel, args, delivery =>
            queue.push(delivery),
          );
          if (result.kind === "misuse") failure ??= result.error;
          if (result.kind === "ignored") failure ??= new Error("event rejected");
          return operation;
        }) as ControlEventOperation["produce"],
        settle: () => {
          if (failure !== undefined) return { ok: false, error: failure };
          for (const delivery of queue) send(delivery);
          return { ok: true };
        },
      };
      return operation;
    },
  };

  registry.onRelease(namespace, ownerId, () => {
    active = false;
    declared.clear();
    contractsByOwner.delete(ownerId);
  });
  return producer;
};

export { createProducer };
export type { ControlEventProducer };
