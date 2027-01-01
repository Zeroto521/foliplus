// test/js/core/controlIdentity.test.ts
// Owner identity: R1 namespace rules, per-map identity, refcounts,
// tombstones and stale-handle rejection. The registry is exercised through
// the same handle factory the public map API uses.
import { asDouble } from "#test/fixture.js";
import { describe, expect, it } from "vitest";
import {
  CORE_OWNER_AUTHORITY,
  OwnerAlreadyMountedError,
  provideOwnerCapability,
  registerOwner,
} from "#core/controlIdentity.js";

const setup = (
  map: L.Map = {} as L.Map,
  namespace = "com.acme.probe",
  displayName = "Acme Probe",
  provider = displayName,
) => registerOwner(map, { namespace, displayName, provider });

describe("owner namespace rules (R1)", () => {
  it("accepts dot-separated lower-case segments and a single segment", () => {
    for (const namespace of [
      "ab",
      "a-b",
      "a1",
      "com.acme.foliplus-heatmap",
      "x".repeat(64),
      "a.b.c.d",
    ]) {
      expect(setup({} as L.Map, namespace).identity.namespace, namespace).toBe(
        namespace,
      );
    }
  });

  it.each([
    ["upper case", "Probe"],
    ["colon", "a:b"],
    ["double dot", "a..b"],
    ["leading digit", "1a"],
    ["segment leading hyphen", "a.-b"],
    ["trailing dot", "a."],
    ["too long", "a".repeat(65)],
    ["reserved", "foliplus"],
    ["reserved mixed case", "Foliplus"],
    ["reserved child", "foliplus.export"],
    ["underscore", "a_b"],
  ])("rejects a namespace: %s", (_why, namespace) => {
    expect(() => setup({} as L.Map, namespace)).toThrow(
      /\[ControlIdentity\].*namespace/,
    );
  });

  it("keeps foliplus reserved for the core-owned authority only", () => {
    expect(() => setup({} as L.Map, "foliplus.export")).toThrow(
      /\[ControlIdentity\].*reserved/,
    );
    const trusted = registerOwner({} as L.Map, {
      namespace: "foliplus.export",
      displayName: "ExportControl",
      [CORE_OWNER_AUTHORITY]: true,
    });
    expect(trusted.identity.namespace).toBe("foliplus.export");
  });

  it("does not accept a caller-supplied owner id", () => {
    const registration = registerOwner({} as L.Map, {
      namespace: "com.acme.probe",
      // @ts-expect-error ownerId is allocated by the registry, never supplied
      ownerId: 99,
    });
    expect(registration.identity.ownerId).toBe(1);
  });
});

describe("owner registration lifecycle", () => {
  it("allocates monotonic owner ids and never reuses them", () => {
    const map = {} as L.Map;
    const first = setup(map, "acme.one", "One", "One");
    const second = setup(map, "acme.two", "Two", "Two");
    expect(first.identity.ownerId).toBe(1);
    expect(second.identity.ownerId).toBe(2);
    first.dispose();
    expect(first.isActive).toBe(false);
    const reused = setup(map, "acme.one", "One", "One");
    expect(reused.identity.ownerId).toBe(3);
  });

  it("shares one identity across instances of the same provider", () => {
    const map = {} as L.Map;
    const first = setup(map, "acme.probe", "Acme Probe", "acme");
    const second = setup(map, "acme.probe", "Acme Probe", "acme");
    expect(second.identity).toBe(first.identity);
    first.dispose();
    expect(first.isActive).toBe(false);
    expect(second.isActive).toBe(true);
    second.dispose();
  });

  it("refuses two active providers on one namespace and names both", () => {
    const map = {} as L.Map;
    setup(map, "acme.probe", "Acme Probe", "acme");
    expect(() => setup(map, "acme.probe", "Other Probe", "other")).toThrow(
      /\[ControlIdentity\].*already owned by Acme Probe, not Other Probe/,
    );
  });

  it("makes the old handle invalid after the last dispose and lets a new one reuse the name", () => {
    const map = {} as L.Map;
    const old = setup(map, "acme.probe", "Acme Probe", "acme");
    old.dispose();
    old.dispose();
    expect(old.isActive).toBe(false);

    const fresh = setup(map, "acme.probe", "Acme Probe", "acme");
    expect(fresh.identity.ownerId).toBeGreaterThan(old.identity.ownerId);
    expect(fresh.isActive).toBe(true);
    fresh.dispose();
  });

  it("isolates the same namespace across maps", () => {
    const firstMap = {} as L.Map;
    const secondMap = {} as L.Map;
    const first = setup(firstMap, "acme.probe", "Acme Probe", "acme");
    const second = setup(secondMap, "acme.probe", "Acme Probe", "acme");
    expect(first.identity.ownerId).toBe(1);
    expect(second.identity.ownerId).toBe(1);
    first.dispose();
    expect(second.isActive).toBe(true);
    second.dispose();
  });

  it("keeps persistent data outside the registry across a hot reload", () => {
    const map = {} as L.Map;
    const persisted = new Map<string, string>([["acme.probe", "saved"]]);
    const old = setup(map, "acme.probe", "Acme Probe", "acme");
    old.dispose();
    const fresh = setup(map, "acme.probe", "Acme Probe", "acme");
    expect(persisted.get("acme.probe")).toBe("saved");
    expect(fresh.identity.ownerId).not.toBe(old.identity.ownerId);
    fresh.dispose();
  });

  it("names both providers' class and package in a conflict", () => {
    const map = {} as L.Map;
    registerOwner(map, {
      namespace: "acme.probe",
      displayName: "Acme Probe",
      provider: "acme",
      ctor: "ProbeControl",
      packageName: "acme-probe",
    });
    expect(() =>
      registerOwner(map, {
        namespace: "acme.probe",
        displayName: "Other Probe",
        provider: "other",
        ctor: "OtherControl",
        packageName: "other-probe",
      }),
    ).toThrow(
      /\[ControlIdentity\].*Acme Probe \(ProbeControl\) \[acme-probe\].*Other Probe \(OtherControl\) \[other-probe\]/,
    );
  });

  it("provides each capability once and disposes a failed registration", () => {
    const map = {} as L.Map;
    const factory = () => ({
      value: Object.freeze({ ok: true }),
      deactivate: () => void 0,
    });
    provideOwnerCapability(map, "probe", factory);
    provideOwnerCapability(map, "probe", factory);
    const registration = registerOwner(map, { namespace: "acme.cap" }, { probe: true });
    expect(asDouble<{ probe: { ok: boolean } }>(registration).probe).toEqual({
      ok: true,
    });
    registration.dispose();

    expect(() =>
      registerOwner(map, { namespace: "acme.missing" }, { absent: true }),
    ).toThrow(/\[ControlIdentity\].*no provider is registered/);
  });

  it("runs a nested teardown hook immediately when its owner is already gone", () => {
    const map = {} as L.Map;
    let nestedRan = false;
    provideOwnerCapability(map, "nested", context => ({
      value: Object.freeze({ ok: true }),
      deactivate: () => {
        context.onDispose(() => {
          // A nested resource registers its own teardown while the outer
          // dispose is running; the owner entry is already gone by then.
          context.onDispose(() => {
            nestedRan = true;
          });
        });
      },
    }));
    const registration = registerOwner(
      map,
      { namespace: "acme.nested" },
      { nested: true },
    );

    registration.dispose();

    expect(nestedRan).toBe(true);
  });
});

describe("owner multiplicity", () => {
  const single = (map: L.Map, displayName = "Acme Probe") =>
    registerOwner(map, {
      namespace: "acme.single",
      displayName,
      multiplicity: "single",
    });

  it("refuses a second single-instance registration of the same provider", () => {
    const map = {} as L.Map;
    single(map);
    expect(() => single(map)).toThrow(OwnerAlreadyMountedError);
  });

  it("reports the namespace and both providers on the typed error", () => {
    const map = {} as L.Map;
    single(map);
    let caught: unknown;
    try {
      single(map);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(OwnerAlreadyMountedError);
    const refused = caught as OwnerAlreadyMountedError;
    expect(refused.namespace).toBe("acme.single");
    expect(refused.mountedProvider).toBe("Acme Probe");
    expect(refused.requestedProvider).toBe("Acme Probe");
    expect(refused.message).toMatch(/\[ControlIdentity\].*single-instance/);
  });

  it("keeps refcounted sharing for an explicit multi registration", () => {
    const map = {} as L.Map;
    const descriptor = {
      namespace: "acme.multi",
      displayName: "Acme Multi",
      multiplicity: "multi" as const,
    };
    const first = registerOwner(map, descriptor);
    const second = registerOwner(map, descriptor);
    expect(second.identity).toBe(first.identity);
    first.dispose();
    expect(first.isActive).toBe(false);
    expect(second.isActive).toBe(true);
    second.dispose();
  });

  it("keeps the public registration multi by default", () => {
    const map = {} as L.Map;
    const first = setup(map, "acme.default", "Acme Default", "acme");
    const second = setup(map, "acme.default", "Acme Default", "acme");
    expect(second.identity).toBe(first.identity);
    first.dispose();
    expect(second.isActive).toBe(true);
    second.dispose();
  });

  it("refuses a single claim when a multi entry is already mounted", () => {
    const map = {} as L.Map;
    registerOwner(map, { namespace: "acme.mixed", displayName: "Acme Mixed" });
    expect(() =>
      registerOwner(map, {
        namespace: "acme.mixed",
        displayName: "Acme Mixed",
        multiplicity: "single",
      }),
    ).toThrow(OwnerAlreadyMountedError);
  });

  it("refuses a multi claim when a single entry is already mounted", () => {
    const map = {} as L.Map;
    registerOwner(map, {
      namespace: "acme.mixed",
      displayName: "Acme Mixed",
      multiplicity: "single",
    });
    expect(() =>
      registerOwner(map, { namespace: "acme.mixed", displayName: "Acme Mixed" }),
    ).toThrow(OwnerAlreadyMountedError);
  });

  it("admits a new single instance after the previous one disposed", () => {
    const map = {} as L.Map;
    const first = single(map);
    first.dispose();
    const second = single(map);
    expect(second.isActive).toBe(true);
    second.dispose();
  });
});
