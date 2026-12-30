import { FULLSCREEN_CHANGE } from "./api.js";
import { CLASSES, IDENTITY, containerId } from "./const.js";
import * as SVGs from "./icon.js";
import {
  applySiblingVisibility,
  buildFullscreenChangeHandler,
  disposePseudo,
  exitPseudoOnEscape,
  retireNativeSession,
  toggleFullscreen,
} from "./logic.js";
import { coreOwnerNamespace } from "#core/controlIdentity.js";
import { ensureInteraction } from "#core/interaction/index.js";
import { defineControl } from "#core/lifecycle/index.js";
import { ensureHint } from "#core/overlay/index.js";
import type { ConfigFullscreen } from "#foliplus/config-schema.js";
import { createIconButton, dom } from "#platform/dom.js";
import { PANEL_CLASS } from "#ui/index.js";

const config = CONFIG as ConfigFullscreen;

const FullscreenControl = defineControl<never, ConfigFullscreen>({
  config,
  ...coreOwnerNamespace(IDENTITY.namespace),
  expectedIdentity: { version: __FOLIPLUS_VERSION__, schema: __FOLIPLUS_SCHEMA__ },
  icon: SVGs.ICON_MAXIMIZE,
  setup: () => ensureHint(map),
  buildDom() {
    if (map.zoomControl) map.removeControl(map.zoomControl);
    else {
      const zoomEl = map.getContainer().querySelector(".leaflet-control-zoom");
      if (zoomEl) zoomEl.remove();
    }

    const outer = dom.el("div", {
      class: "leaflet-bar leaflet-control",
      id: containerId(this.config.name, this.config.position as string),
    });
    const container = dom.el("div", {
      class: `${PANEL_CLASS.FOLD} ${CLASSES.BAR}`,
      parent: outer,
    });

    createIconButton({
      class: `${PANEL_CLASS.TOOL_BTN} ${CLASSES.ZOOM_IN}`,
      title: this.translate("zoom_in"),
      ariaLabel: this.translate("zoom_in"),
      svg: SVGs.ICON_ZOOM_IN,
      parent: container,
      onclick: event => {
        L.DomEvent.stopPropagation(event);
        map.zoomIn();
      },
    });

    createIconButton({
      class: `${PANEL_CLASS.TOOL_BTN} ${CLASSES.ZOOM_OUT}`,
      title: this.translate("zoom_out"),
      ariaLabel: this.translate("zoom_out"),
      svg: SVGs.ICON_ZOOM_OUT,
      parent: container,
      onclick: event => {
        L.DomEvent.stopPropagation(event);
        map.zoomOut();
      },
    });

    // Captured once here rather than read inside the handler: the mounting's
    // signal getter throws after removal, and the button's own onclick is a raw
    // DOM listener with nothing to unbind it.
    const signal = this.signal;

    const fsBtn = createIconButton({
      class: `${PANEL_CLASS.TOOL_BTN} ${CLASSES.TOGGLE}`,
      title: this.translate("title"),
      ariaLabel: this.translate("title"),
      svg: SVGs.ICON_MAXIMIZE,
      parent: container,
      onclick: event => {
        L.DomEvent.stopPropagation(event);
        toggleFullscreen(map, fsBtn, container, {
          config: this.config,
          translate: this.translate,
          signal,
        });
      },
    });

    L.DomEvent.disableClickPropagation(outer);
    L.DomEvent.disableScrollPropagation(outer);

    // Document-level fullscreenchange, owned by the mounting's signal: the
    // listener drops with the control, so a map torn down while fullscreen is
    // on leaves nothing behind. Bound unconditionally — permission can appear
    // after mount (embedder relaxes its iframe policy), and this handler is
    // the only thing that re-syncs the UI on native transitions.
    this.on(
      document,
      FULLSCREEN_CHANGE,
      buildFullscreenChangeHandler(map, fsBtn, container, {
        config: this.config,
        translate: this.translate,
      }),
    );

    // Pseudo mode is not the native Fullscreen API, so the browser has no Esc
    // exit for it; with the default is_self_hidden=True the toggle is hidden too,
    // and the session would have no way out. Registered as the lowest-priority
    // Escape fallback: an open popup, an active measurement or a focused panel
    // shortcut keeps the first press, and native fullscreen keeps the
    // browser's own exit (the handler only acts on the pseudo class).
    this.effect(() =>
      ensureInteraction(map).register(config.name, [
        {
          key: "Escape",
          priority: -1,
          // Exiting pseudo mode is not a reason to cancel the key: a native
          // session's browser-handled exit (when one exists) must still run.
          preventDefault: false,
          handler: () =>
            exitPseudoOnEscape(map, fsBtn, container, {
              config: this.config,
              translate: this.translate,
            }),
        },
      ]),
    );

    // The pseudo session is this mounting's resource: the toggle and Esc are
    // the user gestures that can end it, and the mounting can go away
    // mid-session (map.removeControl()). Nothing else strips the class — a
    // stale leaflet-pseudo-fullscreen makes fullscreenSurface() resolve every
    // body-level overlay's host to a container that no longer exists.
    // Cleanups run while the mounting's signal is still live, so the in-flight
    // native paths see a release, not a torn-down map.
    //
    // `is_others_hidden` is undone unconditionally: after this control is gone,
    // nothing else can ever clear the class it put on its siblings, so leaving
    // them hidden would outlive every session. A native session still running
    // is not worth keeping them hidden for — the browser's own exit has no
    // owner here either, so the residue would be permanent.
    this.effect(() => () => {
      disposePseudo(map);
      applySiblingVisibility(map, container, config, false);
      retireNativeSession(map);
    });

    return outer;
  },
});

new FullscreenControl({ position: CONFIG.position }).addTo(map);
