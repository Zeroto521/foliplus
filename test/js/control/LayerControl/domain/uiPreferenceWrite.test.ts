// test/js/control/LayerControl/domain/uiPreferenceWrite — the kind table is
// pinned and every write kind schedules its own ui-record dimension.
import { asDouble } from "#test/fixture.js";
import { describe, expect, it, vi } from "vitest";
import {
  UI_PREFERENCE_WRITE_KIND,
  writeUiPreference,
} from "#control/LayerControl/domain/uiPreferenceWrite.js";
import type { ControlStatePersistence } from "#control/LayerControl/persistence/controlState.js";

describe("UI_PREFERENCE_WRITE_KIND", () => {
  it("pins the kind table's keys and values", () => {
    expect(UI_PREFERENCE_WRITE_KIND).toEqual({
      FOLD: "fold",
      PRUNE_FOLDERS: "pruneFolders",
      PRUNE_ROLES: "pruneRoles",
      IS_PANEL_OPEN: "isPanelOpen",
    });
    expect(Object.keys(UI_PREFERENCE_WRITE_KIND)).toHaveLength(4);
  });
});

describe("writeUiPreference", () => {
  it("routes every kind to its own schedule fields", () => {
    type ScheduledFields = {
      foldedRoles?: () => Record<string, boolean>;
      foldedFolders?: () => Record<string, boolean>;
      isPanelOpen?: () => boolean;
    };
    const scheduled: ScheduledFields[] = [];
    const controlState = asDouble<ControlStatePersistence>({
      schedule: vi.fn((fields: ScheduledFields) => {
        scheduled.push(fields);
      }),
    });
    const listPanel = { foldedRoles: {}, foldedFolders: {} };
    writeUiPreference(controlState, {
      kind: "fold",
      listPanel,
      role: "overlay",
    });
    writeUiPreference(controlState, {
      kind: "pruneFolders",
      folders: { "folder:overlay:roads": true },
    });
    writeUiPreference(controlState, {
      kind: "pruneRoles",
      roles: { overlay: false },
    });
    writeUiPreference(controlState, { kind: "isPanelOpen", value: true });
    expect(scheduled).toHaveLength(4);
    expect(scheduled[0].foldedRoles?.()).toEqual({ overlay: true });
    expect(scheduled[0].foldedFolders?.()).toEqual({});
    expect(scheduled[1].foldedFolders?.()).toEqual({
      "folder:overlay:roads": true,
    });
    expect(scheduled[2].foldedRoles?.()).toEqual({ overlay: false });
    expect(scheduled[3].isPanelOpen?.()).toBe(true);
  });
});
