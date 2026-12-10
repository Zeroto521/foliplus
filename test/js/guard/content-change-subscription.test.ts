// test/js/guard/content-change-subscription.test.ts - the content funnel has
// one terminal event, one narrow subscriber that only reads the View, and no
// count -> content edge. Prevents a second subscriber or a state-writing row
// handler from turning the derived count signal into a second write owner.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const read = (rel: string): string => readFileSync(join(ROOT, rel), "utf8");

const CONTROLLER = "foliplus/js/control/LayerControl/controller.ts";
const COUNT = "foliplus/js/control/LayerControl/domain/count.ts";
const LIFECYCLE = "foliplus/js/control/LayerControl/ui/lifecycle.ts";

/** Balanced-brace body after the first `marker`; "" when the marker is absent. */
const bodyAfter = (source: string, marker: string): string => {
  const at = source.indexOf(marker);
  if (at < 0) return "";
  const open = source.indexOf("{", at);
  let depth = 0;
  for (let i = open; i >= 0 && i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  return "";
};

/** Files that subscribe to the terminal content event. */
const subscribers = (sources: Readonly<Record<string, string>>): string[] =>
  Object.entries(sources).flatMap(([file, src]) =>
    [...src.matchAll(/bus\.on\(\s*EVENTS\.LAYER_ITEM_CONTENT_CHANGE/g)].map(() => file),
  );

/** Content-funnel calls found inside the count handler (must be none). */
const contentCallsInCount = (src: string): string[] => {
  const body = bodyAfter(src, "dataChanged(id: string");
  return ["contentChanged", "filterHost"].filter(token => body.includes(token));
};

/** State-writing calls found inside the narrow row repaint (must be none). */
const stateWritesInCountHandler = (src: string): string[] => {
  const body = bodyAfter(src, "const onLayerItemCountChange =");
  return [
    "filterStore",
    "revisionStore",
    "orderDoc",
    "persist",
    "registry.",
    "layerDoc",
    ".setFilter(",
  ].filter(token => body.includes(token));
};

/** The composite boundary runs the content fact before the count fact. */
const contentBeforeCount = (src: string): boolean => {
  const body = bodyAfter(src, "dataChanged(id: string): void {");
  const content = body.indexOf("this.contentChanged");
  const count = body.indexOf("this.countChanged");
  if (!(content >= 0 && count >= 0 && content < count)) return false;
  const contentHalf = bodyAfter(src, "contentChanged(id: string): void {");
  const countHalf = bodyAfter(src, "countChanged(id: string): void {");
  return (
    contentHalf.includes("this.filterHost.contentChanged") &&
    countHalf.includes("this.counts.dataChanged")
  );
};

describe("content-change subscription", () => {
  const sources: Record<string, string> = {
    [CONTROLLER]: read(CONTROLLER),
    [COUNT]: read(COUNT),
    [LIFECYCLE]: read(LIFECYCLE),
  };

  it("has exactly one narrow subscriber and it is the lifecycle row repaint", () => {
    expect(subscribers(sources)).toEqual([LIFECYCLE]);
  });

  it("keeps the count handler out of the content funnel", () => {
    expect(contentCallsInCount(sources[COUNT])).toEqual([]);
  });

  it("does not let the narrow subscriber write state", () => {
    expect(stateWritesInCountHandler(sources[LIFECYCLE])).toEqual([]);
  });

  it("runs the content fact before the derived count fact", () => {
    expect(contentBeforeCount(sources[CONTROLLER])).toBe(true);
  });

  it("turns RED on an injected second subscriber and a count -> content edge", () => {
    const injected = {
      ...sources,
      "foliplus/js/control/LayerControl/ui/injected.ts":
        "bus.on(EVENTS.LAYER_ITEM_CONTENT_CHANGE, () => {});",
    };
    expect(subscribers(injected)).toHaveLength(2);
    expect(
      contentCallsInCount(
        "dataChanged(id: string): void { this.filterHost.contentChanged(id); }",
      ),
    ).toEqual(["contentChanged", "filterHost"]);
    expect(
      stateWritesInCountHandler(
        "const onLayerItemCountChange = (ui: LayerUI, id: string): void => { ui.filterStore.setFilter(id); };",
      ),
    ).toEqual(["filterStore", ".setFilter("]);
  });
});
