import { asInvalidInput } from "#test/fixture.js";
import { describe, expect, it } from "vitest";
import type { locateMe } from "#control/LocateControl/logic.js";

/** The control class exposes ConfigLocate; locateMe consumes that instance. */
type LocateCtrl = Parameters<typeof locateMe>[0];

describe("LocateControl config narrowing", () => {
  it("rejects a config without the required zoom number", () => {
    const wide: LocateCtrl = {
      btn: asInvalidInput<LocateCtrl["btn"]>(null),
      marker: null,
      delIcon: null,
      translate: key => key,
      _: key => key,
      // @ts-expect-error zoom is a required number serialized by Python
      config: { name: "LocateControl", zoom: "15" },
    };
    expect(wide).toBeTruthy();
  });
});
