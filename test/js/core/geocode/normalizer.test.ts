// test/js/core/geocode/normalizer.test.ts
// The closed normalizer DSL: every op evaluates purely, malformed specs are
// rejected at compile time, and a hostile response cannot escape as a throw.
import { readFileSync } from "fs";
import { resolve } from "path";
import { describe, expect, it } from "vitest";
import { type NormalizerSpec, compileNormalizer } from "#core/geocode/index.js";

/** Treat a value as a spec without claiming it is well typed: rejection tests
 *  and the shared fixture feed deliberately malformed / dynamic input. */
const rawSpec = (value: unknown): NormalizerSpec => value as NormalizerSpec;

/** Read the Python/TS shared cases so both validators reject the same set.
 *  Two fixtures with different jobs stay side by side: these hand-written cases
 *  carry the reviewed contract (limits, curated errors, edge shapes), and the
 *  generated matrix below carries breadth. They are not duplicates. */
interface NormalizerCases {
  limits: { max_nodes: number; max_depth: number; max_path_length: number };
  valid: { name: string; spec: unknown }[];
  invalid: { name: string; spec: unknown; error: string }[];
}
const cases = JSON.parse(
  readFileSync(
    resolve(process.cwd(), "test/data/core/geocode/normalizer_cases.json"),
    "utf8",
  ),
) as NormalizerCases;

/** The deterministic parity matrix: the Python validator recorded every
 *  verdict, so a disagreement here is cross-stack drift, not a guess. */
interface GeneratedCases {
  seed: number;
  generator_version: number;
  valid: { name: string; spec: unknown }[];
  invalid: { name: string; spec: unknown; error: string }[];
}
const generated = JSON.parse(
  readFileSync(
    resolve(process.cwd(), "test/data/core/geocode/normalizer_generated_cases.json"),
    "utf8",
  ),
) as GeneratedCases;

/** Evaluate one expression through the suggest slot, failing the test on a
 *  rejected expression. */
const value = (expr: unknown, data: unknown = {}): unknown => {
  const compiled = compileNormalizer(rawSpec({ suggest: expr }));
  const out = compiled.suggest!(data);
  if (!out.ok) throw new Error(out.error.message);
  return out.value;
};

/** Compile one expression and expect a rejection matching `pattern`. */
const rejects = (expr: unknown, pattern: RegExp): void => {
  expect(() => compileNormalizer(rawSpec({ suggest: expr }))).toThrow(pattern);
};

/** Compile one spec and pin the rejection message without a free substring
 *  match. The generated fixture records the complete message (exact equality);
 *  the hand-written one records the stack-shared detail, so there the locator
 *  shape is pinned and the fixture text must be the exact start of the detail.
 *  `toThrow(string)` would accept the text anywhere in the message. */
const rejectsExactly = (spec: unknown, detail: string): void => {
  let thrown: unknown;
  try {
    compileNormalizer(rawSpec(spec));
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(Error);
  const message = (thrown as Error).message;
  if (detail.startsWith("[foliplus] ")) {
    expect(message).toBe(detail);
    return;
  }
  const locator = message.slice(0, message.indexOf(": "));
  expect(`${locator}: `).toMatch(
    /^\[foliplus\] invalid normalizer at normalize(\.\w+)*: $/,
  );
  // Some curated entries store a fragment of the detail; the exact pin is the
  // locator, and the fragment must sit in the detail rather than anywhere in
  // the message. The generated fixture above is pinned by equality.
  expect(message.slice(locator.length + 2).includes(detail), message).toBe(true);
};

describe("normalizer literals and $get", () => {
  it("returns literals unchanged", () => {
    // A string at a slot root is legacy source (rejected below); literals live
    // inside an expression tree.
    expect(value({ $array: ["x", 3, true, null] })).toEqual(["x", 3, true, null]);
    expect(value(3)).toBe(3);
    expect(value(true)).toBe(true);
    expect(value(null)).toBeNull();
  });

  it("reads own properties, nested objects and array indexes", () => {
    const data = { a: { b: [{ c: 7 }] }, list: [1, 2] };
    expect(value({ $get: "$.a.b[0].c" }, data)).toBe(7);
    expect(value({ $get: "$.list[1]" }, data)).toBe(2);
    expect(value({ $get: "$" }, data)).toBe(data);
  });

  it("answers undefined for a missing path or a non-container hop", () => {
    expect(value({ $get: "$.missing" }, {})).toBeUndefined();
    expect(value({ $get: "$.a.b" }, { a: 1 })).toBeUndefined();
    expect(value({ $get: "$.a[0]" }, { a: {} })).toBeUndefined();
  });

  it("never reads an inherited member", () => {
    const data = Object.create({ inherited: 1 });
    expect(value({ $get: "$.inherited" }, data)).toBeUndefined();
  });

  it("rejects a forbidden path segment", () => {
    rejects({ $get: "$.__proto__.x" }, /forbidden path segment/);
    rejects({ $get: "$.constructor" }, /forbidden path segment/);
    rejects({ $get: "$.a.prototype" }, /forbidden path segment/);
  });

  it("rejects a malformed path", () => {
    rejects({ $get: "a.b" }, /must be a string starting/);
    rejects({ $get: "$.a[" }, /unclosed index/);
    rejects({ $get: "$.a[x]" }, /non-negative integer/);
  });
});

describe("normalizer collection ops", () => {
  const data = { arr: [{ n: 1 }, { n: 2 }, { n: 3 }] };

  it("$index reads an in-range element only", () => {
    expect(value({ $index: [{ $get: "$.arr" }, 1] }, data)).toEqual({ n: 2 });
    expect(value({ $index: [{ $get: "$.arr" }, 9] }, data)).toBeUndefined();
    expect(value({ $index: [{ $get: "$.missing" }, 0] }, data)).toBeUndefined();
  });

  it("$first/$last answer undefined on an empty or non-array source", () => {
    expect(value({ $first: { $get: "$.arr" } }, data)).toEqual({ n: 1 });
    expect(value({ $last: { $get: "$.arr" } }, data)).toEqual({ n: 3 });
    expect(value({ $first: { $get: "$.missing" } }, data)).toBeUndefined();
    expect(value({ $last: { $get: "$.missing" } }, data)).toBeUndefined();
  });

  it("$map walks an array and answers [] for a non-array", () => {
    expect(
      value({ $map: { from: { $get: "$.arr" }, to: { $get: "$.n" } } }, data),
    ).toEqual([1, 2, 3]);
    expect(value({ $map: { from: { $get: "$.missing" }, to: 1 } }, data)).toEqual([]);
  });

  it("$array builds a list of expressions", () => {
    expect(value({ $array: [1, { $get: "$.arr[0].n" }] }, data)).toEqual([1, 1]);
  });
});

describe("normalizer fallback and conversion ops", () => {
  it("$coalesce takes the first non-nullish answer", () => {
    expect(value({ $coalesce: [null, { $get: "$.missing" }, "x", "y"] })).toBe("x");
    expect(value({ $coalesce: [] })).toBeUndefined();
  });

  it("$default falls back only on null/undefined", () => {
    expect(value({ $default: [{ $get: "$.missing" }, "fb"] })).toBe("fb");
    expect(value({ $default: [0, "fb"] })).toBe(0);
    expect(value({ $default: [false, "fb"] })).toBe(false);
  });

  it("$concat joins primitive string forms and drops objects", () => {
    expect(value({ $concat: ["a", 1, true, null, { $object: { x: 1 } }] })).toBe(
      "a1true",
    );
  });

  it("$toString converts primitives only", () => {
    expect(value({ $toString: 42 })).toBe("42");
    expect(value({ $toString: false })).toBe("false");
    expect(value({ $toString: { $object: { a: 1 } } })).toBeUndefined();
    expect(value({ $toString: null })).toBeUndefined();
  });

  it("$toNumber converts finite numbers and numeric strings only", () => {
    expect(value({ $toNumber: "12.5" })).toBe(12.5);
    expect(value({ $toNumber: 3 })).toBe(3);
    expect(value({ $toNumber: "abc" })).toBeUndefined();
    expect(value({ $toNumber: "" })).toBeUndefined();
    expect(value({ $toNumber: { $get: "$.inf" } }, { inf: Infinity })).toBeUndefined();
  });

  it("$object builds a plain record from expressions", () => {
    expect(value({ $object: { a: 1, b: { $get: "$.x" } } }, { x: 2 })).toEqual({
      a: 1,
      b: 2,
    });
  });
});

describe("normalizer rejects anything outside the closed schema", () => {
  it("rejects unknown $ops and non-$ objects", () => {
    rejects({ $frobnicate: 1 }, /unknown \$op/);
    rejects({ plain: 1 }, /exactly one \$op/);
    rejects({ $get: "$.a", $first: 1 }, /exactly one \$op/);
  });

  it("rejects a bare array and non-expression values", () => {
    rejects([1], /bare arrays/);
    rejects(() => 1, /functions are not expressions/);
    rejects({ $first: undefined }, /unsupported expression/);
    rejects(Number.NaN, /finite/);
  });

  it("rejects forbidden keys in $object", () => {
    rejects({ $object: { ["__proto__"]: 1 } }, /forbidden key/);
    rejects({ $object: { constructor: 1 } }, /forbidden key/);
  });

  it("reads a declared key as an own property, never a prototype member", () => {
    // `toString`/`hasOwnProperty`/`valueOf` live on Object.prototype; a
    // declared $object key must read the response's own value, not the method.
    const data = { toString: "own-to-string", hasOwnProperty: 7, valueOf: true };
    expect(
      value(
        {
          $object: {
            toString: { $get: "$.toString" },
            hasOwnProperty: { $get: "$.hasOwnProperty" },
            valueOf: { $get: "$.valueOf" },
          },
        },
        data,
      ),
    ).toEqual({ toString: "own-to-string", hasOwnProperty: 7, valueOf: true });
    // A declared key the response does not own stays undefined: the inherited
    // `__defineGetter__` function must not leak in.
    const missing = value(
      { $object: { __defineGetter__: { $get: "$.__defineGetter__" } } },
      {},
    ) as Record<string, unknown>;
    expect(missing.__defineGetter__).toBeUndefined();
  });

  it("rejects malformed operands", () => {
    rejects({ $index: [1] }, /\$index takes/);
    rejects({ $map: { from: 1 } }, /\$map takes exactly/);
    rejects({ $default: [1] }, /\$default takes/);
    rejects({ $coalesce: 1 }, /\$coalesce takes an array/);
  });

  it("rejects an expression deeper than the limit", () => {
    let expr: unknown = 1;
    for (let i = 0; i < 40; i += 1) expr = { $first: expr };
    rejects(expr, /deeper than/);
  });

  it("rejects an expression with too many nodes", () => {
    rejects({ $array: Array.from({ length: 300 }, () => 1) }, /more than 256/);
  });

  it("rejects an over-long $get path", () => {
    rejects({ $get: `$.${"a".repeat(520)}` }, /longer than/);
  });

  it("rejects unknown spec slots and a non-object spec", () => {
    expect(() => compileNormalizer(rawSpec({ suggest: 1, bogus: 2 }))).toThrow(
      /unknown normalizer slot/,
    );
    expect(() => compileNormalizer(rawSpec("x"))).toThrow(/expected an object/);
  });

  it("rejects legacy arrow source at a slot root with the provider-scoped message", () => {
    expect(() =>
      compileNormalizer(rawSpec({ suggest: "data => data" }), "legacy"),
    ).toThrow(
      '[foliplus] invalid normalizer spec for provider "legacy": normalize.suggest must be a declarative expression, not source',
    );
  });

  it("names the provider in a nested compile error", () => {
    expect(() =>
      compileNormalizer(rawSpec({ suggest: { $frobnicate: 1 } }), "myapi"),
    ).toThrow(
      '[foliplus] invalid normalizer spec for provider "myapi": normalize.suggest: unknown $op "$frobnicate"',
    );
  });
});

describe("normalizer shared Python/TS fixtures", () => {
  it.each(cases.valid.map(entry => [entry.name, entry.spec] as const))(
    "accepts %s",
    (_name, spec) => {
      const compiled = compileNormalizer(rawSpec(spec));
      expect(Object.keys(compiled).sort()).toEqual(["reverse", "search", "suggest"]);
      for (const run of Object.values(compiled)) {
        if (run) expect(run({}).ok).toBe(true);
      }
    },
  );

  it.each(cases.invalid.map(entry => [entry.name, entry.spec, entry.error] as const))(
    "rejects %s",
    (_name, spec, error) => {
      rejectsExactly(spec, error);
    },
  );

  it.each(generated.valid.map(entry => [entry.name, entry.spec] as const))(
    "accepts generated %s",
    (_name, spec) => {
      const compiled = compileNormalizer(rawSpec(spec));
      // A valid spec must compile AND answer like a normalizer: the compiled
      // slots are exactly the declared ones (an empty spec declares none, so
      // this loop is not vacuous by accident), and every slot returns a
      // discriminated NormalizeResult for an empty response instead of throwing.
      const declared = Object.keys(spec as Record<string, unknown>).sort();
      const compiledSlots = (["suggest", "search", "reverse"] as const).filter(
        slot => compiled[slot],
      );
      expect(compiledSlots.sort()).toEqual(declared);
      for (const slot of compiledSlots) {
        const out = compiled[slot]!({});
        if (out.ok) {
          expect(out).not.toHaveProperty("error");
          expect(out).toHaveProperty("value");
        } else {
          expect(out).not.toHaveProperty("value");
          expect(out.error.message.length).toBeGreaterThan(0);
        }
      }
    },
  );
  it.each(
    generated.invalid.map(entry => [entry.name, entry.spec, entry.error] as const),
  )("rejects generated %s", (_name, spec, error) => {
    rejectsExactly(spec, error);
  });

  it("enforces the shared expression depth boundary", () => {
    let expr: unknown = 1;
    for (let i = 0; i < cases.limits.max_depth; i += 1) {
      expr = { $first: expr };
    }
    expect(compileNormalizer(rawSpec({ suggest: expr })).suggest).toBeTypeOf(
      "function",
    );
    expect(() => compileNormalizer(rawSpec({ suggest: { $first: expr } }))).toThrow(
      `deeper than ${cases.limits.max_depth}`,
    );
  });

  it("enforces the shared expression node boundary", () => {
    const fits = {
      suggest: {
        $array: Array.from({ length: cases.limits.max_nodes - 1 }, () => 1),
      },
    };
    expect(compileNormalizer(rawSpec(fits)).suggest).toBeTypeOf("function");
    const over = {
      suggest: {
        $array: Array.from({ length: cases.limits.max_nodes }, () => 1),
      },
    };
    expect(() => compileNormalizer(rawSpec(over))).toThrow(
      `more than ${cases.limits.max_nodes} nodes`,
    );
  });

  it("enforces the shared $get path length boundary", () => {
    const atLimit = `$.${"a".repeat(cases.limits.max_path_length - 2)}`;
    expect(atLimit).toHaveLength(cases.limits.max_path_length);
    expect(
      compileNormalizer(rawSpec({ suggest: { $get: atLimit } })).suggest,
    ).toBeTypeOf("function");
    const over = `$.${"a".repeat(cases.limits.max_path_length - 1)}`;
    expect(() => compileNormalizer(rawSpec({ suggest: { $get: over } }))).toThrow(
      `longer than ${cases.limits.max_path_length}`,
    );
  });
});

describe("normalizer response shapes and totality", () => {
  it("normalises a suggest response to items", () => {
    const compiled = compileNormalizer({
      suggest: {
        $map: {
          from: { $get: "$.features" },
          to: {
            $object: {
              lng: { $toString: { $index: [{ $get: "$.geometry.coordinates" }, 0] } },
              lat: { $toString: { $index: [{ $get: "$.geometry.coordinates" }, 1] } },
              display_name: {
                $coalesce: [{ $get: "$.properties.name" }, ""],
              },
            },
          },
        },
      },
    });
    const out = compiled.suggest!({
      features: [
        { geometry: { coordinates: [119.3, 26.08] }, properties: { name: "A" } },
      ],
    });
    expect(out).toEqual({
      ok: true,
      value: [{ lng: "119.3", lat: "26.08", display_name: "A" }],
    });
  });

  it("normalises a search response to its first item and reverse to a string", () => {
    const compiled = compileNormalizer({
      search: { $first: { $get: "$.results" } },
      reverse: { $default: [{ $get: "$.label" }, ""] },
    });
    expect(compiled.search!({ results: [{ id: 1 }] })).toEqual({
      ok: true,
      value: { id: 1 },
    });
    expect(compiled.search!({})).toEqual({ ok: true, value: undefined });
    expect(compiled.reverse!({ label: "B" })).toEqual({ ok: true, value: "B" });
    expect(compiled.reverse!({})).toEqual({ ok: true, value: "" });
  });

  it("reports a hostile value instead of throwing out of the render", () => {
    const hostile = Object.defineProperty({}, "boom", {
      get() {
        throw new Error("getter");
      },
    });
    const compiled = compileNormalizer({ suggest: { $get: "$.boom" } });
    expect(compiled.suggest!(hostile)).toEqual({
      ok: false,
      error: { path: ["suggest"], message: "getter" },
    });
  });

  it("reports a non-Error throw as its string form", () => {
    // A hostile value may throw anything; the runner still has to answer a
    // NormalizeResult instead of letting the thrown value escape the render.
    const thrown = "kaboom" as unknown as Error;
    const hostile = Object.defineProperty({}, "boom", {
      get() {
        throw thrown;
      },
    });
    const compiled = compileNormalizer({ suggest: { $get: "$.boom" } });
    expect(compiled.suggest!(hostile)).toEqual({
      ok: false,
      error: { path: ["suggest"], message: "kaboom" },
    });
  });

  it("leaves an undeclared slot absent", () => {
    const compiled = compileNormalizer({});
    expect(compiled.suggest).toBeUndefined();
    expect(compiled.search).toBeUndefined();
    expect(compiled.reverse).toBeUndefined();
  });
});
