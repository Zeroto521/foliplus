import { describe, expect, it } from "vitest";
import { mountMapApi, unmountMapApi } from "#core/mapApi.js";
import { asDouble, asInvalidInput } from "../fixture.js";

const newMap = (): L.Map => ({});

describe("mapApi mount helpers", () => {
  it("mounts and unmounts a registered field without seeding others", () => {
    const map = newMap();
    const bus = { id: "bus" };
    expect(mountMapApi(map, "events", asDouble<MapFoliplus["events"]>(bus))).toBe(bus);
    expect(map.foliplus!.events).toBe(bus);
    expect(map.foliplus!.layerApi).toBeNull();
    unmountMapApi(map, "events");
    expect("events" in map.foliplus!).toBe(false);
  });

  it("restores a replacement on unmount", () => {
    const map = newMap();
    mountMapApi(map, "hint", asDouble<MapFoliplus["hint"]>({ set: () => 1 }));
    const replacement = { set: () => 2 };
    unmountMapApi(map, "hint", asDouble<MapFoliplus["hint"]>(replacement));
    expect(map.foliplus!.hint).toBe(replacement);
  });

  it("throws for an unregistered field even when the type is bypassed", () => {
    const map = newMap();
    expect(() =>
      mountMapApi(
        map,
        asInvalidInput<Parameters<typeof mountMapApi>[1]>("rogue"),
        asInvalidInput<Parameters<typeof mountMapApi>[2]>(1),
      ),
    ).toThrow(/^\[mapApi\] unregistered map API field: rogue/);
    expect(() =>
      unmountMapApi(map, asInvalidInput<Parameters<typeof unmountMapApi>[1]>("rogue")),
    ).toThrow(/^\[mapApi\] unregistered map API field: rogue/);
  });
});
