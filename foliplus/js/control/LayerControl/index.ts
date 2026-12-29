import { withBringToFrontPatch } from "./bringToFrontGuard.js";
import * as CONST from "./const.js";
import { LayerController } from "./controller.js";
import * as SVGs from "./icon.js";
import { LayerUI } from "./ui/index.js";
import { panelOpenOptions } from "./ui/panelOpen.js";
import { coreOwnerNamespace } from "#core/controlIdentity.js";
import { EVENTS, EVENT_POLICY_KIND } from "#core/event/index.js";
import type { LayerRecord } from "#core/layer/index.js";
import { isolatePanelElement } from "#core/leaflet/index.js";
import { defineControl } from "#core/lifecycle/index.js";
import type { ConfigLayer, LayerData } from "#foliplus/config-schema.js";
import { createPanelControl } from "#ui/index.js";

const config = CONFIG as ConfigLayer;

const LayerControl = defineControl<LayerController, ConfigLayer>({
  config,
  expectedIdentity: { version: __FOLIPLUS_VERSION__, schema: __FOLIPLUS_SCHEMA__ },
  icon: SVGs.ICON_LAYERS,
  ...coreOwnerNamespace(CONST.IDENTITY.namespace),
  ownerEvents: [
    {
      name: EVENTS.CONTROL_OVERLAY_CLEAR,
      policy: { kind: EVENT_POLICY_KIND.NOTIFICATION },
    },
  ],
  createManager: (env, events) => {
    if (!events) {
      throw new Error(env.log.msg("LayerControl requires an event producer"));
    }
    // The registry seed is the CONF row plus the two author-payload fields.
    // They are read through `LayerData` (the schema type) rather than trusted
    // through the `LayerRecord` cast below: the cast erases the bridge, so a
    // payload Python ships but the schema does not declare arrives as
    // `undefined` with tsc silent — which is exactly what happened to
    // `fillAuthor` before #804 declared it. The cast stays because a CONF row
    // is a registration seed, not a full registry record: the registry derives
    // kind, carrier, panes and the rest.
    //
    // CONF spells its JSON keys camelCase (wire_value maps them at the Python
    // emitter) and `LayerRecord` spells them camelCase too, so this boundary is
    // a plain projection — only `folder` is normalized undefined → null.
    const seed = (env.config.data ?? []).map((row: LayerData[number]) => ({
      ...row,
      folder: row.folder ?? null,
    }));
    const manager = new LayerController(map, seed as LayerRecord[], {
      translate: env.translate,
      log: env.log,
      config: env.config,
    });
    manager.ui = new LayerUI(manager, {
      config: env.config,
      translate: env.translate,
      _: env._,
      log: env.log,
      eventProducer: events,
    });
    return manager;
  },
  buildDom() {
    // The patch is installed around the whole build: a build that throws has
    // registered no destroy hook to release it, so the wrapper releases it on
    // the way out. A successful build hands its release back here; the effect
    // registers it as cleanup for the control's lifetime (onRemove runs
    // cleanups exactly once). `effect` invokes the setup immediately, so the
    // setup must RETURN the release instead of calling it.
    const { value: built, release } = withBringToFrontPatch(() => {
      const { container, panelContent, destroy } = createPanelControl({
        cssClass: CONST.CLASSES.CTRL,
        isolate: isolatePanelElement,
        ctrlId: `${this.config.name}_ctrl`,
        toggleTitle: this.translate("toggle_title"),
        toggleSvg: SVGs.ICON_LAYERS,
        panelTitle: this.translate("panel_title"),
        closeTitle: this.translate("close_title"),
        collapseOnOutside: config.isCollapsedOnOutside,
        // The panel's open/closed intent is UI-local: restore it from the
        // layer_doc `ui` domain the fold opinions live in, and persist only the
        // toggle callbacks (which fire on a real state change).
        ...panelOpenOptions(this.mgr.controlState, config.isPanelOpen),
      });

      // The factory's document listeners outlive the MutationObserver when the
      // control is detached but kept around, so hand its unbind to the base
      // class for teardown on remove.
      this.effect(() => destroy);

      this.mgr.attachUI(panelContent);

      return container;
    });
    this.effect(() => release);
    return built;
  },
  destroy() {
    this.manager?.destroy();
  },
});

// One full LayerControl per map: a second one would mount a second LayerApi
// over the owner and rebind the shared filter store to its own layer document.
// The shared owner policy refuses it (multiplicity "single", the defineControl
// default) in BaseControl.onAdd before any DOM, controller, persistence,
// adapter binding or doc writer exists, and shows the common single-control
// hint instead. hasLayerControl stays the LayerApi owner-table query.
new LayerControl({ position: CONFIG.position }).addTo(map);
