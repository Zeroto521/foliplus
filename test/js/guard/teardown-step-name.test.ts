// Guard test: one unique, greppable teardown step name per semantic event.
//
// LayerControl names each teardown step after the bus event it unsubscribes,
// so a failure report can say "layer/content-change" instead of a queue
// index. The derivation strips the bus prefix and keeps the ":" separators as
// "/": a bus event name uses ":" to separate segments and "-" inside a
// segment, so flattening both to one character would collide
// ("foliplus:foo-bar:baz" and "foliplus:foo:bar-baz" both derive
// "foo-bar-baz"). "/" appears in neither, so the derivation is one-to-one and
// the EVENTS dictionary is checked against the production derivation itself.
//
// The derivation is private to lifecycle.ts. This guard scans its source line,
// so the local mirror below cannot drift from production unnoticed: a changed
// derivation turns the pin RED before the dictionary checks run.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EVENTS } from "#core/event/index.js";

const LIFECYCLE = join(
  process.cwd(),
  "foliplus",
  "js",
  "control",
  "LayerControl",
  "ui",
  "lifecycle.ts",
);

/** The production derivation, mirrored locally and pinned by the first test. */
const teardownStepName = (event: string): string =>
  event.replace(/^foliplus:/, "").replace(/:/g, "/");

const STEP_NAME = /^[a-z0-9]+(?:[-/][a-z0-9]+)*$/;

/** Step names claimed by more than one event, in first-seen order. */
const collisions = (events: readonly string[]): string[] => {
  const counts = new Map<string, number>();
  for (const event of events) {
    const name = teardownStepName(event);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts].filter(([, count]) => count > 1).map(([name]) => name);
};

describe("teardown step names", () => {
  it("pins the derivation this guard mirrors in lifecycle.ts", () => {
    // CI checks out LF; Windows working trees are CRLF.
    const source = readFileSync(LIFECYCLE, "utf8").replace(/\r\n/g, "\n");
    const derivations = source.match(
      /event\.replace\(\/\^foliplus:\/, ""\)\.replace\(\/:\/g, "\/"\)/g,
    );
    expect(derivations).toHaveLength(1);
  });

  it("derives one unique, greppable step name for every event", () => {
    const events = Object.values(EVENTS);
    expect(events.length).toBeGreaterThan(0);
    expect(collisions(events), "two events flatten to one step name").toEqual([]);

    const offShape = events
      .map(teardownStepName)
      .filter(name => STEP_NAME.test(name) === false);
    expect(offShape, "a step name must stay greppable").toEqual([]);
  });

  it("keeps a hyphenated segment distinct from a nested one", () => {
    // The separator "/" makes the pair one-to-one: the ambiguity a flat "-"
    // derivation admitted ("foo-bar-baz" for both) is gone.
    const distinct = ["foliplus:foo-bar:baz", "foliplus:foo:bar-baz"];
    expect(teardownStepName(distinct[0])).toBe("foo-bar/baz");
    expect(teardownStepName(distinct[1])).toBe("foo/bar-baz");
    expect(collisions(distinct)).toEqual([]);
  });

  it("keeps the bus prefix out of the step name", () => {
    // The scope reports failures by this name; a stray prefix would read as
    // part of the step and break a grep for the event it belongs to.
    for (const event of Object.values(EVENTS)) {
      expect(teardownStepName(event).startsWith("foliplus")).toBe(false);
    }
    expect(teardownStepName("not-prefixed:layer:shown-changed")).toBe(
      "not-prefixed/layer/shown-changed",
    );
  });
});
