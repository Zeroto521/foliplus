import { CLASSES, IDENTITY } from "./const.js";
import * as SVGs from "./icon.js";
import { ExportManager } from "./manager.js";
import { coreOwnerNamespace } from "#core/controlIdentity.js";
import { EVENTS, EVENT_POLICY_KIND } from "#core/event/index.js";
import { EXPORT_ATTR, EXPORT_VALUE } from "#core/exportContract.js";
import type { ExportValue } from "#core/exportContract.js";
import { requireLayerApi } from "#core/layer/index.js";
import { isolatePanelElement } from "#core/leaflet/index.js";
import { defineControl } from "#core/lifecycle/index.js";
import type { ConfigExport } from "#foliplus/config-schema.js";
import { createFoldControl } from "#ui/index.js";

// Browser tests inject a synchronous rafLoop scheduler on window before
// instantiation to make rafLoop deterministic (see
// TestExportControlBrowser._make_page) — typed locally, not as a runtime
// global, because this hook is test-only.
type ExportScheduler = (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;

const config = CONFIG as ConfigExport;

const ExportControl = defineControl<ExportManager, ConfigExport>({
  config,
  expectedIdentity: { version: __FOLIPLUS_VERSION__, schema: __FOLIPLUS_SCHEMA__ },
  icon: SVGs.ICON_CAMERA,
  ...coreOwnerNamespace(IDENTITY.namespace),
  ownerEvents: [
    {
      name: EVENTS.EXPORT_STARTED,
      policy: { kind: EVENT_POLICY_KIND.NOTIFICATION },
    },
    { name: EVENTS.EXPORT_FINISHED, policy: { kind: EVENT_POLICY_KIND.TERMINAL } },
  ],
  setup: env => requireLayerApi(env.config.name, env.translate, map),
  createManager: (env, events) => {
    if (!events) {
      throw new Error(env.log.msg(`${env.config.name} requires an event producer`));
    }
    return new ExportManager(
      map,
      events,
      (window as unknown as { __foliplusExportScheduler?: ExportScheduler })
        .__foliplusExportScheduler ?? setTimeout,
      config,
    );
  },
  buildDom() {
    const { container, ctrl, toolBar, toggleBtn } = createFoldControl({
      cssClass: CLASSES.EXPORT_CTRL,
      isolate: isolatePanelElement,
      toggleTitle: this.translate("btn_title"),
      toggleSvg: SVGs.ICON_CAMERA,
      position: config.position,
      // The export bar has no persisted open intent and starts folded, as it
      // always has; the caller states that instead of the shell defaulting.
      initialOpen: false,
    });
    // Self-declare export DOM-copy opt-out via the data attribute (primary
    // carrier). Hide-pass still lists this bar in SEL.CONTROL (layout);
    // the attribute is for traversal skip (SKIP_EXPORT), same as delicon.
    ctrl.setAttribute(EXPORT_ATTR, EXPORT_VALUE.EXCLUDE satisfies ExportValue);
    this.mgr.attachUI(ctrl, toolBar);
    // listener-exempt: export toggle button handler; control-DOM, removed with the control
    toggleBtn.onclick = () => {
      if (this.mgr.cropState) this.mgr.removeCropBox();
      else if (this.mgr.savedBounds) this.mgr.restoreFromSavedBounds();
      else this.mgr.showCropBox();
    };
    return container;
  },
  destroy() {
    if (this.manager?.cropState) this.manager.removeCropBox();
    // Abort, don't merely forget: an in-flight export owns the blocker overlay,
    // the map lock, the mode claim and a render generation. destroy() is the
    // only caller that can outlive the pipeline, so it must retire them all.
    this.manager?.abortExport();
    this.manager?.unregisterShortcuts();
    // Flush and release the export-rectangle record capability; the last
    // ExportControl instance on the map unregisters it.
    this.manager?.disposeSavedBounds();
    // Release the on-screen preview before its auto-dismiss timer: disposing
    // the timers alone would cancel that timer and strand the preview's
    // <img> and object URL forever. One release point, exactly once.
    this.manager?.dismissPreview();
    this.manager?.timers.dispose();
  },
});

new ExportControl({ position: CONFIG.position }).addTo(map);
