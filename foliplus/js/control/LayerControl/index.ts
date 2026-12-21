import { withBringToFrontPatch } from "./bringToFrontGuard.js";
import * as CONST from "./const.js";
import { LayerController } from "./controller.js";
import * as SVGs from "./icon.js";
import { LayerUI } from "./ui/index.js";
import { claimLayerControlEntry } from "./ui/lifecycle.js";
import { panelOpenOptions } from "./ui/panelOpen.js";
import { coreOwnerNamespace } from "#core/controlIdentity.js";
import { EVENTS, EVENT_POLICY_KIND } from "#core/event/index.js";
import type { LayerRecord } from "#core/layer/index.js";
import { isolatePanelElement } from "#core/leaflet/index.js";
import { defineControl } from "#core/lifecycle/index.js";
import type { ConfigLayer, LayerData } from "#foliplus/config-schema.js";
import { createScopedTranslator } from "#platform/locale.js";
import { createPanelControl } from "#ui/index.js";

const config = CONFIG as ConfigLayer;
const T = createScopedTranslator(config);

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
    // `fill_author` before #804 declared it. The cast stays because a CONF row
    // is a registration seed, not a full registry record: the registry derives
    // kind, carrier, panes and the rest.
    //
    // CONF spells its JSON keys snake_case; `LayerRecord` keeps camelCase. This
    // is the one boundary that renames them — `per_feature` becomes
    // `perFeature` here and nowhere else.
    const seed = (env.config.data ?? []).map((row: LayerData[number]) => ({
      ...row,
      fillAuthor: row.fill_author
        ? { ...row.fill_author, perFeature: row.fill_author.per_feature }
        : null,
      zoomRange: row.zoom_range ?? null,
      folder: row.folder ?? null,
    }));
    const manager = new LayerController(map, seed as LayerRecord[], {
      T: env.T,
      log: env.log,
      config: env.config,
    });
    manager.ui = new LayerUI(manager, {
      config: env.config,
      T: env.T,
      _: env._,
      log: env.log,
      eventProducer: events,
    });
    return manager;
  },
  buildDOM(this: any) {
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
        toggleTitle: this.T("toggle_title"),
        toggleSvg: SVGs.ICON_LAYERS,
        panelTitle: this.T("panel_title"),
        closeTitle: this.T("close_title"),
        collapseOnOutside: config.collapse_on_outside,
        // The panel's open/closed intent is UI-local: restore it from the
        // layer_doc `ui` domain the fold opinions live in, and persist only the
        // toggle callbacks (which fire on a real state change).
        ...panelOpenOptions(this.mgr.controlState, config.panel_open),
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
  destroy(this: any) {
    this.manager?.destroy();
  },
});

// One full LayerControl per map: a second one would mount a second LayerAPI
// over the owner and rebind the shared filter store to its own layer document.
// The gate runs before construction, so a refused entry builds no controller,
// persistence, adapter binding or doc writer at all.
if (claimLayerControlEntry(map, config.name, T("single_control"))) {
  new LayerControl({ position: CONFIG.position }).addTo(map);
}
