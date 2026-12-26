// control/ExportControl — shared doubles for the ExportControl test files.
//
// Every ExportControl module test builds the same two things: the minimal map
// the ExportManager constructor needs (crop-box geometry plus the zoom handlers
// it disables while exporting) and a manager whose UI delegations are stubbed so
// a test can drive cropState/savedBounds without a real crop-box DOM. Keeping
// them here means a constructor requirement only has to be satisfied once.
import { vi } from "vitest";
import { CORE_OWNER_AUTHORITY } from "#core/controlIdentity.js";
import { EVENTS, EVENT_POLICY_KIND, ensureEvents } from "#core/event/index.js";
import { ExportManager } from "#control/ExportControl/manager.js";

/** Minimal map mock satisfying the ExportManager constructor contract.
 *  showHint/hideHint on foliplus mirror setup.ts's window.map mock — the manager
 *  reaches them through the public map.foliplus API rather than ensureHint(). */
const makeMapMock = () => {
  const container = document.createElement("div");
  return {
    getContainer: () => container,
    getBounds: () => ({
      getSouth: () => -90,
      getNorth: () => 90,
      getEast: () => 180,
      getWest: () => -180,
    }),
    latLngToContainerPoint: vi.fn(({ lat, lng }: { lat: number; lng: number }) => ({
      x: lng,
      y: lat,
    })),
    dragging: { disable: vi.fn(), enable: vi.fn(), enabled: vi.fn(() => true) },
    scrollWheelZoom: {
      disable: vi.fn(),
      enable: vi.fn(),
      enabled: vi.fn(() => true),
    },
    doubleClickZoom: {
      disable: vi.fn(),
      enable: vi.fn(),
      enabled: vi.fn(() => true),
    },
    boxZoom: { disable: vi.fn(), enable: vi.fn(), enabled: vi.fn(() => true) },
    keyboard: { disable: vi.fn(), enable: vi.fn(), enabled: vi.fn(() => true) },
    touchZoom: { disable: vi.fn(), enable: vi.fn(), enabled: vi.fn(() => true) },
    foliplus: { hint: { set: vi.fn(), clear: vi.fn(), registerIcon: vi.fn() } },
    on: vi.fn(),
    off: vi.fn(),
    eachLayer: vi.fn(),
  };
};

/** The control's real capability on the fixture map: same registry and
 *  namespace as production, so a migrated publish is exercised, not stubbed. */
const makeProducer = (map: L.Map = makeMapMock() as unknown as L.Map) => {
  ensureEvents(map);
  const registration = map.foliplus!.registerOwner(
    {
      namespace: "foliplus.export",
      displayName: "ExportControl",
      provider: "ExportControl",
      [CORE_OWNER_AUTHORITY]: true,
    },
    { events: true },
  );
  const producer = registration.events!;
  producer.own(EVENTS.EXPORT_STARTED, { kind: EVENT_POLICY_KIND.NOTIFICATION });
  producer.own(EVENTS.EXPORT_FINISHED, { kind: EVENT_POLICY_KIND.TERMINAL });
  return { map, producer, registration };
};

/** Build an ExportManager with every UI delegation stubbed, on the fixture map
 *  (or on a caller-supplied scheduler for the session-timing tests). */
const makeManager = (
  scheduler?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>,
) => {
  window.CONFIG = { ...window.CONFIG, name: "ExportControl", timeout: 7500 };
  const { map, producer } = makeProducer();
  const manager = scheduler
    ? new ExportManager(map, producer, scheduler)
    : new ExportManager(map, producer);
  manager.showCropBox = vi.fn();
  manager.lockCropBox = vi.fn();
  manager.unlockCropBox = vi.fn();
  manager.removeCropBox = vi.fn();
  manager.updateBoxStyle = vi.fn();
  manager.showHintWithInfo = vi.fn();
  manager.showGlobalHint = vi.fn();
  return manager;
};

export { makeManager, makeMapMock, makeProducer };
