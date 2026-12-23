import { describe, expect, it } from "vitest";
import { mountMapApi, unmountMapApi } from "#core/mapApi.js";

const newMap = () => ({}) as unknown as L.Map;

describe("mapApi mount helpers", () => {
  it("mounts and unmounts a registered field without seeding others", () => {
    const map = newMap();
    const bus = { id: "bus" };
    expect(mountMapApi(map, "events", bus as never)).toBe(bus);
    expect(map.foliplus!.events).toBe(bus);
    expect(map.foliplus!.LayerAPI).toBeNull();
    unmountMapApi(map, "events");
    expect("events" in map.foliplus!).toBe(false);
  });

  it("restores a replacement on unmount", () => {
    const map = newMap();
    mountMapApi(map, "hint", { set: () => 1 } as never);
    const replacement = { set: () => 2 };
    unmountMapApi(map, "hint", replacement as never);
    expect(map.foliplus!.hint).toBe(replacement);
  });

  it("throws for an unregistered field even when the type is bypassed", () => {
    const map = newMap();
    expect(() => mountMapApi(map, "rogue" as never, 1 as never)).toThrow(
      /^\[mapApi\] unregistered map API field: rogue/,
    );
    expect(() => unmountMapApi(map, "rogue" as never)).toThrow(
      /^\[mapApi\] unregistered map API field: rogue/,
    );
  });
});
