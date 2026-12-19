// core/event/producer — the typed capability through which a control
// declares and emits its own events.
//
// Identity lives in the shared `core/lifecycle/controlIdentity` registry; this
// module only adds the event vocabulary (channel rules, component-owned names)
// and the payload contract. A control never touches the bus directly: the
// producer needs a transport (emit + policy declaration), not the EventBus
// class.
import type {
  ControlIdentity,
  ControlIdentityRegistry,
  OwnerDescriptor,
  OwnerEntry,
} from "../lifecycle/controlIdentity.js";
import { EVENTS, ORIGIN_KIND, PROGRAMMATIC_VIA, isVoidEvent } from "./const.js";
import type { EventOrigin, EventPayloadMap } from "./type.js";
import { createLogger } from "#platform/log.js";

const log = createLogger("EventProducer");

/** Channel: lower case, optional `:` segments; the length cap is separate. */
const CHANNEL_PATTERN = /^[a-z][a-z0-9-]*(?::[a-z0-9-]+)*$/;
const CHANNEL_MAX_LENGTH = 48;
/** `${namespace}:${channel}`; the namespace itself is capped at 64. */
const WIRE_NAME_MAX_LENGTH = 128;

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

/** Payload tuple for a component-owned event, read from the one payload map. */
type ControlEventArgs<K extends ControlEventName> = EventPayloadMap[K] extends void
  ? []
  : [payload: NonNullable<EventPayloadMap[K]>];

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
  produce<K extends ControlEventName>(name: K, ...args: ControlEventArgs<K>): this;
  produce(channel: string, payload?: unknown): this;
  settle(): ControlEventOutcome;
}

/** Third-party type-augmentation point for local channel names. */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- augmentation point
interface PluginEventMap {}

interface ControlEventProducer {
  readonly identity: ControlIdentity;
  readonly active: boolean;
  declare(contract: ControlEventDeclaration): boolean;
  produce<K extends ControlEventName>(name: K, ...args: ControlEventArgs<K>): void;
  produce<K extends keyof PluginEventMap & string>(
    channel: K,
    payload: PluginEventMap[K],
  ): void;
  produce(channel: string, payload?: unknown): void;
  begin(): ControlEventOperation;
}

/** The bus-facing half a producer needs. `declarePolicy` marks a custom wire
 *  name as a notification; core events keep their static EVENT_POLICY entry. */
interface ProducerTransport {
  emit(event: string, payload: unknown, origin: EventOrigin): void;
  declarePolicy(event: string): void;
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
 *  depth/node/string caps. `-0` is accepted as 0 (JSON semantics); strings are
 *  measured in UTF-16 code units. */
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
        if (!Object.hasOwn(current, index)) return `${path}[${index}]: sparse array`;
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
  // JSON has one zero: -0 is accepted by validation and delivered as 0.
  if (typeof value === "number" && Object.is(value, -0)) return 0;
  return value;
};

/** Declared contracts per active owner entry. Keyed by the entry (not the
 *  owner id) because owner ids are only unique inside one map. */
const contractsByEntry = new WeakMap<OwnerEntry, Map<string, ControlPayloadMode>>();

const contractsOf = (entry: OwnerEntry): Map<string, ControlPayloadMode> => {
  let contracts = contractsByEntry.get(entry);
  if (!contracts) {
    contracts = new Map();
    contractsByEntry.set(entry, contracts);
  }
  return contracts;
};

/** One producer plus the private switch its owning handle releases. */
interface ProducerBinding {
  readonly producer: ControlEventProducer;
  deactivate(): void;
}

/** Create one instance-bound producer. `transport` is the only bus-shaped
 *  input; the registry entry is the authorization identity. */
const createProducer = (
  transport: ProducerTransport,
  registry: ControlIdentityRegistry,
  entry: OwnerEntry,
): ProducerBinding => {
  const { ownerId, namespace } = entry.identity;
  const contracts = contractsOf(entry);
  let active = true;

  const deactivate = (): void => {
    active = false;
  };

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
      if (isVoidEvent(nameOrChannel)) {
        if (args.length > 0 && args[0] !== undefined) {
          return {
            kind: "misuse",
            error: new Error(`${nameOrChannel} takes no payload`),
          };
        }
        deliver({ event: nameOrChannel, withPayload: false });
        return { kind: "ok" };
      }
      if (args.length !== 1) {
        return {
          kind: "misuse",
          error: new Error(`${nameOrChannel} takes exactly one payload`),
        };
      }
      deliver({ event: nameOrChannel, payload: args[0], withPayload: true });
      return { kind: "ok" };
    }
    const mode = contracts.get(nameOrChannel);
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
    transport.emit(event, withPayload ? payload : undefined, originOf());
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
      const shared = contracts.get(contract.channel);
      if (shared !== undefined && shared !== mode) {
        log.warn(
          `channel "${namespace}:${contract.channel}" is already declared as ${shared}, not ${mode}`,
        );
        return false;
      }
      contracts.set(contract.channel, mode);
      transport.declarePolicy(`${namespace}:${contract.channel}`);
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
          let firstError: unknown;
          for (const delivery of queue) {
            try {
              send(delivery);
            } catch (error) {
              firstError ??= error;
            }
          }
          return firstError === undefined
            ? { ok: true }
            : { ok: false, error: firstError };
        },
      };
      return operation;
    },
  };

  registry.onRelease(namespace, ownerId, deactivate);
  return { producer, deactivate };
};

/** One registered owner handle. `release` is idempotent and deactivates this
 *  handle's producer immediately, even when other instances keep the owner
 *  entry alive. */
interface OwnerRegistration {
  readonly identity: ControlIdentity;
  readonly events?: ControlEventProducer;
  release(): void;
}

interface OwnerNeeds {
  /** Ask for the event producer; defaults to true. */
  readonly events?: boolean;
}

/** Register one owner handle on a map. The registry allocates the owner id;
 *  the caller never supplies one and never sees the registry. */
const createOwnerRegistration = (
  registry: ControlIdentityRegistry,
  transport: ProducerTransport,
  descriptor: OwnerDescriptor,
  needs: OwnerNeeds = {},
  options: { readonly allowReserved?: boolean } = {},
): OwnerRegistration => {
  const entry = registry.register(descriptor.namespace, descriptor, options);
  const binding =
    needs.events === false ? null : createProducer(transport, registry, entry);
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    binding?.deactivate();
    registry.release(descriptor.namespace, entry.identity.ownerId);
  };
  return Object.freeze({
    identity: entry.identity,
    ...(binding ? { events: binding.producer } : {}),
    release,
  });
};

export { createOwnerRegistration };
export type {
  ControlEventProducer,
  OwnerDescriptor,
  OwnerNeeds,
  OwnerRegistration,
  ProducerTransport,
};
