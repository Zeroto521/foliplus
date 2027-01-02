// core/event/producer — the typed capability through which an owner declares
// and emits its own events.
//
// Identity lives in the neutral `core/controlIdentity` registry; this module
// only adds the event vocabulary (channel rules, component-owned names, policy
// claims) and the payload contract. An owner never touches the bus directly:
// the producer needs a transport (emit + policy + claim), not the EventBus
// class.
import type {
  OwnerCapabilityBinding,
  OwnerCapabilityContext,
} from "../controlIdentity.js";
import {
  EVENTS,
  type EVENT_POLICY,
  EVENT_POLICY_KIND,
  type EventPolicy,
  coreEventPolicy,
  isVoidEvent,
} from "./const.js";
import { EVENT_ORIGIN } from "./origin.js";
import type { EventOrigin, EventPayloadMap } from "./type.js";
import { createLogger } from "#platform/log.js";
import { isObjectLike } from "#platform/object.js";
import { isSafeKey } from "#platform/protoSafe.js";
import { isString } from "#platform/string.js";

const log = createLogger("EventProducer");

/** Channel: lower case, optional `:` segments; the length cap is separate. */
const CHANNEL_PATTERN = /^[a-z][a-z0-9-]*(?::[a-z0-9-]+)*$/;
const CHANNEL_MAX_LENGTH = 48;
// Namespace 64 + ":" + channel 48 = 113, so the documented 128-character wire
// ceiling cannot be exceeded; there is no runtime branch for it.

const MAX_DEPTH = 8;
const MAX_NODES = 1000;
const MAX_STRING_LENGTH = 100_000;
type EventValue = (typeof EVENTS)[keyof typeof EVENTS];
/** Events with a static core policy are core-owned. Everything else in the
 *  dictionary is component-ownable by an explicit owner claim. */
type ControlEventName = Exclude<EventValue, keyof typeof EVENT_POLICY>;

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

interface ComponentEventClaim {
  readonly name: ControlEventName;
  readonly policy: EventPolicy;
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
  readonly identity: OwnerCapabilityContext["identity"];
  readonly isActive: boolean;
  declare(contract: ControlEventDeclaration): boolean;
  /** Claim one component-owned event with its policy. One owner per event per
   *  map; the claim is released with the owner. */
  own(name: ControlEventName, policy: EventPolicy): boolean;
  produce<K extends ControlEventName>(name: K, ...args: ControlEventArgs<K>): void;
  produce<K extends keyof PluginEventMap & string>(
    channel: K,
    payload: PluginEventMap[K],
  ): void;
  produce(channel: string, payload?: unknown): void;
  begin(): ControlEventOperation;
}

/** The owner facts a claim is bound to: the declarative namespace plus the
 *  runtime id core allocated for it. */
interface ClaimOwner {
  readonly ownerId: number;
  readonly namespace: string;
}

/** A claim attempt: granted, or refused with the owner that holds it. */
type ClaimOutcome =
  { readonly ok: true } | { readonly ok: false; readonly holder: ClaimOwner };

/** The bus-facing half a producer needs. */
interface ProducerTransport {
  emit(event: string, payload: unknown, origin: EventOrigin): void;
  declarePolicy(event: string, policy: EventPolicy): void;
  claimEvent(event: string, policy: EventPolicy, owner: ClaimOwner): ClaimOutcome;
  unclaimEvent(event: string, owner: ClaimOwner): void;
}

/** One validated delivery, already resolved to its wire name. */
type Delivery = {
  readonly event: string;
  readonly payload?: unknown;
  readonly withPayload: boolean;
};

/** The three outcomes of one validated delivery. The table is the only source
 *  of the strings: the union indexes it and every construction / compare below
 *  uses its members. */
const VALIDATION_KIND = {
  OK: "ok",
  IGNORED: "ignored",
  MISUSE: "misuse",
} as const;

type Validation =
  | { readonly kind: typeof VALIDATION_KIND.OK }
  | { readonly kind: typeof VALIDATION_KIND.IGNORED }
  | {
      readonly kind: typeof VALIDATION_KIND.MISUSE;
      readonly error: Error;
    };

const originOf = (): EventOrigin => EVENT_ORIGIN.PROGRAMMATIC;

const eventValues: ReadonlySet<string> = new Set(Object.values(EVENTS));

const isControlEvent = (name: string): name is ControlEventName =>
  eventValues.has(name) && coreEventPolicy(name) === undefined;

/** Why `channel` is not a legal local name, or null. The wire length is
 *  bounded by the separate namespace (64) and channel (48) caps. */
const channelProblem = (channel: string): string | null => {
  if (!CHANNEL_PATTERN.test(channel)) {
    return `channel "${channel}" must match ${CHANNEL_PATTERN.source}`;
  }
  if (channel.length > CHANNEL_MAX_LENGTH) {
    return `channel "${channel}" is longer than ${CHANNEL_MAX_LENGTH}`;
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
  // The recursion stack, not every object ever visited: a DAG that references
  // one object twice is legal JSON, only a cycle is not.
  const stack = new Set<object>();
  const walk = (current: unknown, depth: number, path: string): string | null => {
    nodes += 1;
    if (nodes > MAX_NODES) return `${path}: more than ${MAX_NODES} nodes`;
    if (isString(current)) {
      return current.length > MAX_STRING_LENGTH
        ? `${path}: string longer than ${MAX_STRING_LENGTH}`
        : null;
    }
    if (typeof current === "number") {
      return Number.isFinite(current) ? null : `${path}: numbers must be finite`;
    }
    if (current === null || typeof current === "boolean") return null;
    if (!isObjectLike(current)) {
      return `${path}: unsupported ${typeof current}`;
    }
    if (stack.has(current)) return `${path}: circular reference`;
    stack.add(current);
    const problem = walkObject(current, depth, path);
    stack.delete(current);
    return problem;
  };
  const walkObject = (current: object, depth: number, path: string): string | null => {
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
      if (!isSafeKey(key)) return `${path}.${key}: forbidden key`;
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
  if (isObjectLike(value)) {
    // Keep a null prototype: validation accepts it, so the copy must not
    // silently promote it to Object.prototype.
    const copy: Record<string, unknown> =
      Object.getPrototypeOf(value) === null ? Object.create(null) : {};
    for (const [key, child] of Object.entries(value)) copy[key] = frozenCopy(child);
    return Object.freeze(copy);
  }
  // JSON has one zero: -0 is accepted by validation and delivered as 0.
  if (typeof value === "number" && Object.is(value, -0)) return 0;
  return value;
};

/** Declared contracts per active owner entry. Keyed by the owner key (not the
 *  owner id) because owner ids are only unique inside one map. */
const contractsByOwner = new WeakMap<object, Map<string, ControlPayloadMode>>();

const contractsOf = (key: object): Map<string, ControlPayloadMode> => {
  let contracts = contractsByOwner.get(key);
  if (!contracts) {
    contracts = new Map();
    contractsByOwner.set(key, contracts);
  }
  return contracts;
};

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Create one instance-bound producer. The context is the neutral owner
 *  lease; this module never sees the registry. */
const createProducer = (
  transport: ProducerTransport,
  context: OwnerCapabilityContext,
): OwnerCapabilityBinding => {
  const { ownerId, namespace } = context.identity;
  const contracts = contractsOf(context.key);
  const owned = new Set<ControlEventName>();
  let isActiveFlag = true;

  const deactivate = (): void => {
    if (!isActiveFlag) return;
    isActiveFlag = false;
    for (const event of owned) transport.unclaimEvent(event, context.identity);
    owned.clear();
  };

  const isLive = (): boolean => isActiveFlag && context.isActive();

  const allowed = (): boolean => {
    if (isLive()) return true;
    log.warn(
      `inactive event producer for "${namespace}" (owner ${ownerId}) ignored the call`,
    );
    return false;
  };

  const misuse = (message: string): Validation => ({
    kind: VALIDATION_KIND.MISUSE,
    error: new Error(log.msg(message)),
  });

  /** Validate one production and hand the delivery to `deliver`. "ignored"
   *  means logged and dropped (inactive owner, unsafe payload); "misuse" is a
   *  programming error the direct call throws. */
  const validated = (
    nameOrChannel: string,
    args: unknown[],
    deliver: (delivery: Delivery) => void,
  ): Validation => {
    if (!allowed()) return { kind: VALIDATION_KIND.IGNORED };
    if (eventValues.has(nameOrChannel)) {
      if (!isControlEvent(nameOrChannel) || !owned.has(nameOrChannel)) {
        return misuse(
          `event "${nameOrChannel}" is core-owned or not claimed by "${namespace}"`,
        );
      }
      if (isVoidEvent(nameOrChannel)) {
        if (args.length > 0 && args[0] !== undefined) {
          return misuse(`${nameOrChannel} takes no payload`);
        }
        deliver({ event: nameOrChannel, withPayload: false });
        return { kind: VALIDATION_KIND.OK };
      }
      if (args.length !== 1) {
        return misuse(`${nameOrChannel} takes exactly one payload`);
      }
      // Component-owned events go through the same JSON contract as a
      // declared channel: validated, then delivered as a frozen copy.
      const checked = checkedPayload(args[0]);
      if (!checked.ok) {
        log.warn(`invalid payload for "${nameOrChannel}": ${checked.reason}`);
        return { kind: VALIDATION_KIND.IGNORED };
      }
      deliver({
        event: nameOrChannel,
        payload: frozenCopy(checked.value),
        withPayload: true,
      });
      return { kind: VALIDATION_KIND.OK };
    }
    const mode = contracts.get(nameOrChannel);
    if (mode === undefined) {
      return misuse(`channel "${nameOrChannel}" was not declared by "${namespace}"`);
    }
    const event = `${namespace}:${nameOrChannel}`;
    if (mode === "void") {
      // The typed signature always passes the payload argument; for a void
      // channel only an explicit undefined is accepted.
      if (args.length > 0 && args[0] !== undefined) {
        return misuse(`channel "${nameOrChannel}" is void`);
      }
      deliver({ event, withPayload: false });
      return { kind: VALIDATION_KIND.OK };
    }
    if (args.length !== 1) {
      return misuse(`channel "${nameOrChannel}" takes exactly one payload`);
    }
    const checked = checkedPayload(args[0]);
    if (!checked.ok) {
      log.warn(`invalid payload for "${event}": ${checked.reason}`);
      return { kind: VALIDATION_KIND.IGNORED };
    }
    deliver({ event, payload: frozenCopy(checked.value), withPayload: true });
    return { kind: VALIDATION_KIND.OK };
  };

  const send = ({ event, payload, withPayload }: Delivery): void => {
    try {
      transport.emit(event, withPayload ? payload : undefined, originOf());
    } catch (error) {
      throw new Error(log.msg(`${event} consumer failed: ${messageOf(error)}`), {
        cause: error,
      });
    }
  };

  const producer: ControlEventProducer = {
    identity: context.identity,
    get isActive() {
      return isActiveFlag && context.isActive();
    },
    declare: contract => {
      if (!allowed()) return false;
      const problem = channelProblem(contract.channel);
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
      transport.declarePolicy(`${namespace}:${contract.channel}`, {
        kind: EVENT_POLICY_KIND.NOTIFICATION,
      });
      return true;
    },
    own: (name, policy) => {
      if (!allowed()) return false;
      if (!isControlEvent(name)) {
        throw new Error(
          log.msg(`event "${name}" is core-owned and cannot be claimed by an owner`),
        );
      }
      if (owned.has(name)) return true;
      const claim = transport.claimEvent(name, policy, context.identity);
      if (!claim.ok) {
        throw new Error(
          log.msg(
            `event "${name}" is already claimed by owner "${claim.holder.namespace}", not "${namespace}"`,
          ),
        );
      }
      owned.add(name);
      return true;
    },
    produce: ((nameOrChannel: string, ...args: unknown[]) => {
      const result = validated(nameOrChannel, args, send);
      if (result.kind === VALIDATION_KIND.MISUSE) throw result.error;
    }) as ControlEventProducer["produce"],
    begin: () => {
      const queue: Delivery[] = [];
      let failure: unknown;
      // One-shot: settle closes the operation; a repeated settle returns the
      // recorded outcome and never replays the queue.
      let isSettling = false;
      let outcome: ControlEventOutcome | undefined;
      const settle = (): ControlEventOutcome => {
        if (isSettling) {
          return {
            ok: false,
            error: new Error(log.msg("event operation is already settling")),
          };
        }
        if (outcome !== undefined) return outcome;
        isSettling = true;
        try {
          let firstError: unknown = failure;
          if (failure === undefined) {
            for (const delivery of queue) {
              // The owner may have been released after produce validated it.
              if (!isLive()) {
                firstError = new Error(
                  log.msg(
                    `event operation for "${namespace}" stopped: the owner was released before settle`,
                  ),
                );
                break;
              }
              try {
                send(delivery);
              } catch (error) {
                firstError ??= error;
              }
            }
          }
          queue.length = 0;
          outcome =
            firstError === undefined ? { ok: true } : { ok: false, error: firstError };
          return outcome;
        } finally {
          isSettling = false;
        }
      };
      const operation: ControlEventOperation = {
        produce: ((nameOrChannel: string, ...args: unknown[]) => {
          if (outcome !== undefined || isSettling) {
            log.warn(`event operation for "${namespace}" is settled; produce ignored`);
            return operation;
          }
          const result = validated(nameOrChannel, args, delivery =>
            queue.push(delivery),
          );
          if (result.kind === VALIDATION_KIND.MISUSE) failure ??= result.error;
          if (result.kind === VALIDATION_KIND.IGNORED) {
            failure ??= new Error(log.msg("event rejected"));
          }
          return operation;
        }) as ControlEventOperation["produce"],
        settle,
      };
      return operation;
    },
  };

  context.onDispose(deactivate);
  return { value: producer, deactivate };
};

export { createProducer };
export type { ClaimOutcome, ClaimOwner, ComponentEventClaim, ControlEventProducer };
