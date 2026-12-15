// LayerControl UI — per-layer marker icon dimension (DOM/panel layer).
//
// The icon dimension is a WHOLE-LAYER choice: the user picks one glyph from
// a grid, and every marker leaf in the layer gets that glyph. There is no
// field, no per-category mapping, no legend — one layer, one icon.
//
// The write is a direct Leaflet call rather than a `setStyle` face: a
// marker's icon is `options.icon`, not a style slice. `FACE.ICON` rides the
// same frame coalescer as `FACE.SIZE` (both are non-`setStyle` faces), so a
// burst of edits lands one walk.
//
// The Leaflet-facing half (capture / derive / apply / reset walks) lives in
// core/leaflet/markerIcon/apply.ts; this file keeps only the intent slot, the FACE
// schedule and the panel/trigger/grid DOM.
import {
  ICON_KIND,
  INTENT,
  type IconIntent,
  type IconKind,
  getIntent,
} from "../intent.js";
import type { LayerUI } from "../surface.js";
import {
  defineDimension,
  getDimension,
  resetIntentKeys,
  writeIntentKeys,
} from "./dimensionRegistry.js";
import { STYLE_DIM_ATTR } from "./paintDimension.js";
import { FACE, cancelStyleDimApply, scheduleStyleDimApply } from "./styleBag.js";
import { capabilityGate, styleCapability } from "./styleCapability.js";
import { DIM } from "#core/layer/index.js";
import {
  type AuthorGlyph,
  type GlyphPrefix,
  PICKER_GLYPHS,
  applyIconColorToLeaves,
  applyIconToLeaves,
  authorGlyphName as authorGlyphNameOnLayer,
  authorGlyphPrefix as authorGlyphPrefixOnLayer,
  coerceGlyphPrefix,
  glyphAvailable,
  glyphHtml,
  resetIconLeaves,
  resolveGlyph,
} from "#core/leaflet/index.js";
import { ensureOverlayRegistry } from "#core/overlay/index.js";
import { dom } from "#platform/dom.js";
import { claimKeys } from "#platform/inputOwnership.js";
import {
  FORM_CLASS,
  ListCursor,
  POPUP_OVERLAY_RANK,
  applyExpandedA11y,
  formRow,
  nextOptionId,
} from "#ui/index.js";
import * as CONST from "#control/LayerControl/const.js";
import {
  type DeclaredIconFace,
  readDeclaredIcon,
  readDeclaredIconSize,
} from "#control/LayerControl/declared/index.js";

/** The author-declared icon pixel size for this layer (foliplus icon_size),
 *  or undefined when the layer declares none -- the whole-icon box edge the
 *  marker construction scales to. Read off the layer so a declared size rides
 *  every re-derivation (glyph / icon-colour / chassis write) without each
 *  caller re-deriving it. */
const declaredIconSizeOf = (layer: unknown): number | undefined =>
  readDeclaredIconSize(layer).declared;

/** The author-declared icon face (foliplus icon face), or undefined when the
 *  layer declares none. Read off the layer so the declared glyph / colour /
 *  alpha ride every re-derivation exactly like the declared icon size does;
 *  the face reader owns normalisation + warnings, so this is the only read. */
const declaredIconOf = (
  layer: unknown,
  layerId?: string,
): DeclaredIconFace | undefined => readDeclaredIcon(layer, layerId).declared;

/** Grid columns for the glyph picker popup. */
const GLYPH_GRID_COLS = 8;
/** The row gate: the layer must be in the registry, then its surface must
 *  declare the icon capability (a marker icon is not a `setStyle` face, so
 *  the capability slot is the one honest answer). */
const layerCanIcon = capabilityGate(DIM.ICON);

/** Apply the layer's stored glyph to every marker leaf, capturing each
 *  leaf's author icon on first write. A missing intent is a no-op — a layer
 *  the user never touched keeps exactly what the author declared. */
const applyIconToLayer = (ui: LayerUI, layerId: string): void => {
  const intent = getIntent(ui, layerId, INTENT.ICON);
  if (!intent) return;
  const layer = ui.c.findLayer(layerId);
  if (!layer) return;
  // Merge the current marker color + opacity into the SAME derived-icon
  // construction (the color is a separate dimension, but setIcon
  // replaces the whole icon, so a glyph edit must carry the current
  // color and a color edit must carry the current glyph). A URL / divIcon
  // source ignores the color (an <img> cannot inherit it; the divIcon paints
  // its own), but the walk still needs the intent kind to route.
  // The declared icon face is the read-time default for the two orthogonal
  // dimensions; the user's intents win, the declaration rides a glyph write so
  // the three never split across two constructions.
  const declared = declaredIconOf(layer, layerId);
  const colorIntent = getIntent(ui, layerId, INTENT.ICON_COLOR);
  const opacityIntent = getIntent(ui, layerId, INTENT.ICON_COLOR_OPACITY);
  const panelPrefix = coerceGlyphPrefix(ui.config.icon_prefix);
  const color = typeof colorIntent === "string" ? colorIntent : declared?.color;
  const opacity =
    typeof opacityIntent === "number" ? opacityIntent : declared?.colorOpacity;
  applyIconToLeaves(
    layer,
    intent.kind === ICON_KIND.GLYPH ? intent.value : "circle",
    color,
    opacity,
    panelPrefix,
    // The intent kind routes the walk: glyph -> derive, url / divicon-class
    // -> their whole-icon builders (see applyIconToLeaves).
    { kind: intent.kind, value: intent.value },
    declaredIconSizeOf(layer),
  );
  // URL mode hides the color rows (decision 5) — re-synced on every icon
  // write so a URL -> glyph switch brings them back.
  syncColorRowVisibility(ui, layerId);
};
/** Write the layer's glyph and replay the walk. */
const commitGlyph = (ui: LayerUI, layerId: string, glyph: string): void => {
  writeIntentKeys(ui, layerId, [
    [INTENT.ICON, { kind: ICON_KIND.GLYPH, value: glyph }],
  ]);
  scheduleStyleDimApply(FACE.ICON, layerId, () => applyIconToLayer(ui, layerId), {
    owner: ui,
  });
};
/** Reset the layer's icons to what the author drew and drop the persisted
 *  entry. The authored icons come from the core capture table, never from a
 *  re-read — a re-read would restore the user's own choice, and a layer that
 *  never wrote has nothing to restore anyway. A walk queued by a trailing
 *  edit is cancelled before the leaves are touched. */
const resetLayerIcon = (ui: LayerUI, layerId: string): void => {
  if (!ui.c.layerRegistry.has(layerId)) return;
  resetIntentKeys(ui, layerId, [INTENT.ICON]);
  cancelStyleDimApply(FACE.ICON, layerId, ui);
  const layer = ui.c.findLayer(layerId);
  if (!layer) return;
  resetIconLeaves(layer);
  // The declared icon face is the read-time default Reset returns to: when
  // the author declared a glyph / colour / alpha, re-derive on the freshly
  // restored author icons so the three never split across two writes. A user
  // icon-colour intent is orthogonal and still survives a glyph reset.
  const declared = declaredIconOf(layer, layerId);
  const colorIntent = getIntent(ui, layerId, INTENT.ICON_COLOR);
  const opacityIntent = getIntent(ui, layerId, INTENT.ICON_COLOR_OPACITY);
  const color = typeof colorIntent === "string" ? colorIntent : declared?.color;
  const opacity =
    typeof opacityIntent === "number" ? opacityIntent : declared?.colorOpacity;
  // The re-derived icon restores the declared (or author's own) family, not
  // the panel knob: an author who paints `fas fa-<name>` (a real family outside
  // the GLYPH_PREFIXES table) must come back as `fas`, not silently as the
  // coerced panel default.
  const prefix =
    authorGlyphPrefix(ui, layerId) ?? coerceGlyphPrefix(ui.config.icon_prefix);
  if (declared?.glyph !== undefined) {
    applyIconToLeaves(
      layer,
      declared.glyph,
      color,
      opacity,
      prefix,
      { kind: ICON_KIND.GLYPH, value: declared.glyph },
      declaredIconSizeOf(layer),
    );
    return;
  }
  if (typeof color === "string") {
    applyIconColorToLeaves(
      layer,
      color,
      currentGlyph(ui, layerId),
      opacity,
      prefix,
      declaredIconSizeOf(layer),
    );
  }
};
/** The current glyph name for the row, or null when the layer still shows
 *  the author's icon (uncovered). */
const currentGlyph = (ui: LayerUI, layerId: string): string | null => {
  const intent = getIntent(ui, layerId, INTENT.ICON);
  return intent?.kind === ICON_KIND.GLYPH ? intent.value : null;
};
/** Decision ⑤ (URL mode honest degradation): an <img> URL icon cannot inherit
 *  a color, so the ICON_COLOR / ICON_COLOR_OPACITY / MARKER_COLOR rows are
 *  HIDDEN (not greyed) while a URL source is active — the design pins "hide,
 *  not disable", so the user is never offered a control that would not paint.
 *  The rows' capability GATES stay untouched (a gate is a pure capability bit,
 *  locked to the reader by the parity test); this is a row-level visibility
 *  sync keyed on the icon intent kind. A glyph / divIcon source keeps all
 *  three rows (a divIcon inherits color through its glyph, a glyph through the
 *  derive). The three color rows are found by their shared data-style-dim hook
 *  inside the icon row's own style panel — the panel appends every row, so a
 *  sibling lookup from any one row reaches the others. */
const COLOR_ROWS_HIDDEN_IN_URL_MODE = ["iconColor", "markerColor"] as const;

/** The live icon row element, per UI. The sync calls that recover the panel
 *  root (applyIconToLayer, buildIconRow, the glyph-grid commit) hold no panel
 *  root of their own, so they walk up from the row stored here — keyed by the
 *  LayerUI rather than a single module-level element, since two LayerControls
 *  on one page each own a row and a shared slot would let the second read the
 *  first's row and hide the first panel's color rows. The color rows are
 *  siblings of the icon row in the style-panel content, so walking up from the
 *  icon row to the panel root reaches them all. Mirrors fill's per-UI
 *  `declaredReplayed` slot. */
const iconRowByUi = new WeakMap<LayerUI, HTMLElement>();

const syncColorRowVisibility = (
  ui: LayerUI,
  layerId: string,
  panelRoot?: HTMLElement | null,
): void => {
  const urlMode = getIntent(ui, layerId, INTENT.ICON)?.kind === ICON_KIND.URL;
  const root =
    panelRoot ?? iconRowByUi.get(ui)?.closest(`.${CONST.CLASSES.STYLE_PANEL}`) ?? null;
  if (!root) return;
  for (const dim of COLOR_ROWS_HIDDEN_IN_URL_MODE) {
    root.querySelectorAll<HTMLElement>(`[${STYLE_DIM_ATTR}="${dim}"]`).forEach(row => {
      row.hidden = urlMode;
    });
  }
};
/** The layer's current icon source as {kind, value}, or null when uncovered.
 *  The picker reads this to highlight the active source and to seed the URL /
 *  shape inputs. */
const currentIcon = (
  ui: LayerUI,
  layerId: string,
): { kind: IconKind; value: string } | null => {
  const intent = getIntent(ui, layerId, INTENT.ICON);
  return intent ? { kind: intent.kind, value: intent.value } : null;
};
/** The author's own glyph name when the layer's marker icon declares one
 *  (awesome-markers/Leaflet put the name in
 *  `leaf.options.icon.options.icon`). Used for the row preview only — the
 *  write semantics are unchanged: an uncovered layer keeps the author icon.
 *  Walks leaves and returns the first declared name with its syntax verdict
 *  (a valid name wins, else the first invalid declaration so a typo is never
 *  silently dropped), or null when no leaf declares a string icon name. */
const authorGlyphName = (ui: LayerUI, layerId: string): AuthorGlyph | null => {
  const layer = ui.c.findLayer(layerId);
  if (!layer) return null;
  // The declared glyph is the read-time default the row shows and Reset
  // returns to; the author's drawn icon is only the fallback when the face
  // declares none (the declaration beats the draw, the user intent beats both).
  const declared = declaredIconOf(layer, layerId)?.glyph;
  if (declared !== undefined) {
    return { name: declared, valid: resolveGlyph(declared) !== null };
  }
  return authorGlyphNameOnLayer(layer);
};
/** The author's FontAwesome family prefix for the layer (see authorGlyphPrefixOnLayer).
 *  Returns null when the layer declares no prefix — callers then fall back to
 *  the control's `icon_prefix` family (solid by default), never a hardcoded one. */
const authorGlyphPrefix = (ui: LayerUI, layerId: string): string | null => {
  const layer = ui.c.findLayer(layerId);
  if (!layer) return null;
  return authorGlyphPrefixOnLayer(layer);
};
/** Build the icon row: a trigger showing the current glyph (or the author's
 *  original, labelled 「原始」) plus a grid picker popup. The popup is a
 *  simple absolute-positioned grid anchored to the trigger; Esc / outside
 *  click / a glyph click close it. The grid is a 2D keyboard-accessible
 *  matrix (arrows + Enter), independent of the listbox engine's vertical
 *  list. */
const buildIconRow = (ui: LayerUI, layerId: string): HTMLElement | null => {
  if (!styleCapability(ui, layerId).dims.icon) return null;
  const trigger = dom.el("button", {
    class: `${CONST.CLASSES.STYLE_ICON_TRIGGER} ${FORM_CLASS.INPUT_SKIN} ${FORM_CLASS.FORM_SELECT}`,
    type: "button",
    "aria-haspopup": "grid",
    "aria-label": ui.T("style_icon"),
  }) as HTMLButtonElement;

  const glyphBox = dom.el("span", {
    class: CONST.CLASSES.STYLE_ICON_TRIGGER_GLYPH,
  }) as HTMLSpanElement;
  const nameBox = dom.el("span", {
    class: CONST.CLASSES.STYLE_ICON_TRIGGER_NAME,
  }) as HTMLSpanElement;
  trigger.append(glyphBox, nameBox);

  const renderTrigger = () => {
    // Covered: the user's glyph. Uncovered: the author's declared glyph
    // (preview only — the write is still the author icon), else the
    // author-original label. A URL / divIcon source shows the URL / shape
    // name in the trigger (the <img> cannot preview a glyph, so the name IS
    // the honest preview).
    const source = currentIcon(ui, layerId);
    const intentGlyph = source?.kind === ICON_KIND.GLYPH ? source.value : null;
    const author = intentGlyph ? null : authorGlyphName(ui, layerId);
    const authorPrefix = intentGlyph ? null : authorGlyphPrefix(ui, layerId);
    const value = intentGlyph ?? author?.name ?? null;
    const glyph = value ? resolveGlyph(value) : null;
    // The family a glyph renders under: a layer author's own declared prefix
    // wins and is used VERBATIM (awesome-markers paints `prefix + " " + icon`,
    // and an author prefix like "fa"/"fas" is a real FA family the stylesheet
    // knows even though it is not in the GLYPH_PREFIXES table). A layer with no
    // author prefix falls back to the control-level `prefix` (the LayerControl
    // knob), coerced so only a known family reaches the stylesheet, then the
    // panel default.
    const panelPrefix: string =
      authorPrefix ?? coerceGlyphPrefix(ui.config.icon_prefix);
    // Probe the SAME stack the render paints, so a name the map actually
    // draws is never reported unavailable.
    const available = glyph ? glyphAvailable(glyph, panelPrefix) : false;
    // An author-declared name that fails glyph syntax is NEVER renderable, no
    // matter what the stylesheet paints — it gets its own unavailable state
    // rather than silently reading as the author-original label.
    const authorInvalid = !intentGlyph && author !== null && !author.valid;
    if (value && glyph && available && !authorInvalid) {
      // The name is syntactically valid AND the loaded stylesheet paints it:
      // the happy path — show the glyph and its name.
      // dom-exempt: static glyph SVG from glyphHtml
      glyphBox.innerHTML = glyphHtml(glyph, "", "", panelPrefix);
      nameBox.textContent = glyph;
      trigger.title = value;
      trigger.classList.remove(CONST.CLASSES.STYLE_ICON_TRIGGER_UNAVAILABLE);
    } else if (value) {
      // A name we cannot render. Two distinct reasons, two messages: an
      // author-invalid name (syntax failed — a typo, never paintable) vs a
      // syntactically valid name the loaded stylesheet does not paint.
      // Never silently show "Original" or a blank tofu — surface the actual
      // name in an explicit unavailable state (dashed-outline circle preview)
      // with a title/aria-label explaining the fallback.
      // dom-exempt: static unavailable-glyph SVG literal
      glyphBox.innerHTML = `<span class="${CONST.CLASSES.STYLE_ICON_UNAVAILABLE_GLYPH}" aria-hidden="true"></span>`;
      nameBox.textContent = value;
      const hint = (
        authorInvalid ? ui.T("style_icon_invalid") : ui.T("style_icon_unavailable")
      ).replace("{name}", value);
      trigger.title = hint;
      trigger.setAttribute("aria-label", hint);
      trigger.classList.add(CONST.CLASSES.STYLE_ICON_TRIGGER_UNAVAILABLE);
    } else if (
      source?.kind === ICON_KIND.URL ||
      source?.kind === ICON_KIND.DIVICON_CLASS
    ) {
      // A URL / divIcon source has no glyph preview (an <img> cannot show a
      // glyph), so the trigger names the source itself — the URL or the shape
      // key. Honest: the name IS what the marker renders.
      // Clear the stale glyph preview for the URL/divIcon source.
      glyphBox.replaceChildren();
      nameBox.textContent = source.value;
      trigger.title = source.value;
      trigger.classList.remove(CONST.CLASSES.STYLE_ICON_TRIGGER_UNAVAILABLE);
    } else {
      // No user glyph and no author-declared name: the true author-original
      // label. (An author-invalid declaration never reaches here — author.name
      // is non-null, so value is non-null and the unavailable branch above owns it.)
      // Clear the stale glyph preview for the author-original state.
      glyphBox.replaceChildren();
      nameBox.textContent = ui.T("style_icon_original");
      trigger.title = ui.T("style_icon_original");
      trigger.classList.remove(CONST.CLASSES.STYLE_ICON_TRIGGER_UNAVAILABLE);
    }
  };
  renderTrigger();

  const row = formRow(ui.T("style_icon"), trigger, CONST.CLASSES.STYLE_ICON_ROW);
  row.dataset.styleDim = "icon";
  // The URL-mode color-row sync reaches the sibling color rows through this
  // row's panel root, so keep the live element where the sync can read it.
  iconRowByUi.set(ui, row);
  syncColorRowVisibility(ui, layerId);
  bindGlyphGrid(ui, layerId, trigger, row, renderTrigger);
  return row;
};
/** Open the glyph grid popup under the trigger and wire its interactions.
 *  The grid is built lazily on first open and re-rendered on every open so
 *  the current selection stays highlighted. */
const bindGlyphGrid = (
  ui: LayerUI,
  layerId: string,
  trigger: HTMLButtonElement,
  row: HTMLElement,
  renderTrigger: () => void,
): void => {
  let grid: HTMLElement | null = null;
  let unbind: (() => void) | null = null;
  let releaseClaim: (() => void) | null = null;
  const close = () => {
    // Pair the dismissal teardown with the close path (never a synthetic
    // `remove` event): unbind is captured once per open.
    unbind?.();
    unbind = null;
    // The grid owns the keyboard while it is open: release on close so the
    // layer list regains its arrows / Enter / Space.
    releaseClaim?.();
    releaseClaim = null;
    grid?.remove();
    grid = null;
    applyExpandedA11y(trigger, false);
    trigger.removeAttribute("aria-activedescendant");
  };

  const open = () => {
    const built = buildGlyphGrid(ui, layerId, trigger, close, renderTrigger);
    grid = built.grid;
    // While the grid is open it owns the arrow / Home / End / Enter / Space
    // keys: a press on a focused cell must move the grid cursor, not toggle a
    // layer row behind the popup. The claim makes the central dispatcher and
    // every other handler stand aside; released in close().
    releaseClaim = claimKeys(grid);
    applyExpandedA11y(trigger, true);
    row.appendChild(grid);
    // Put focus INTO the grid now that it is in the document — the real
    // ownership is DOM focus, the claim is only the dispatcher guard.
    built.focusInitial();
    // The overlay registry is the single Escape/outside-press dispatcher:
    // register the grid as a floating surface ranked above the style panel,
    // so one Escape closes the grid and the next closes the panel (one layer
    // at a time). The close path runs the same teardown the registry calls.
    unbind = ensureOverlayRegistry(ui.c.map).register({
      id: "layer.style.icon-grid",
      isOpen: () => grid !== null,
      panels: () => (grid ? [grid] : []),
      close: ({ restoreFocus }) => {
        close();
        if (restoreFocus) trigger.focus();
      },
      dismissOn: "mousedown",
      pressPriority: POPUP_OVERLAY_RANK,
      escapeRank: POPUP_OVERLAY_RANK,
    });
    grid.dataset.closeOnDoc = "1";
    grid.dataset.closeOnKey = "1";
  };

  // listener-exempt: style-panel icon trigger button handler on a panel-owned element
  trigger.onclick = () => {
    if (grid) close();
    else open();
  };
};
/** Build the glyph grid popup DOM: a 2D matrix of cells, current highlighted,
 *  hover tooltip = name, click applies + closes, arrows + Enter navigate. */
const buildGlyphGrid = (
  ui: LayerUI,
  layerId: string,
  trigger: HTMLButtonElement,
  close: () => void,
  renderTrigger: () => void,
): { grid: HTMLElement; focusInitial: () => void } => {
  const current = currentGlyph(ui, layerId);
  // The picker grid renders every candidate under the control-level family
  // (the panel's own prefix), so a picked glyph always previews what the
  // panel would paint. A layer-author prefix does NOT reach the grid: the
  // grid is a control-surface shortcut, not a per-layer render.
  const gridPrefix: GlyphPrefix = coerceGlyphPrefix(ui.config.icon_prefix);
  const grid = dom.el("div", {
    class: CONST.CLASSES.STYLE_ICON_GRID,
    role: "grid",
    "aria-label": ui.T("style_icon"),
  }) as HTMLElement;
  const cells: HTMLButtonElement[] = [];

  // Declaration-only (user decision 2026-11-19): a URL / divIcon shape is set
  // by the AUTHOR (folium.Icon(icon_url=) / a declared shape), never edited in
  // the panel. The popup offers only the glyph grid; a declared URL / shape
  // surfaces as a read-only trigger label via renderTrigger below. No edit
  // entry point here — the URL input + shape buttons that used to live in
  // this popup are gone (the glyph grid stays).

  for (const glyph of PICKER_GLYPHS) {
    const cell = dom.el(
      "button",
      {
        class: CONST.CLASSES.STYLE_ICON_CELL,
        type: "button",
        role: "gridcell",
        title: glyph,
        "data-glyph": glyph,
        id: nextOptionId("icon-cell"),
        ...(glyph === current ? { "aria-current": "true" } : {}),
      },
      { html: glyphHtml(glyph, "", "", gridPrefix) },
    ) as HTMLButtonElement;
    if (glyph === current) {
      cell.classList.add(CONST.CLASSES.STYLE_ICON_CELL_SELECTED);
    }
    // listener-exempt: style-panel icon cell button handler on a panel-owned element
    cell.onclick = () => {
      commitGlyph(ui, layerId, glyph);
      // A glyph source restores the color rows a URL source had hidden.
      syncColorRowVisibility(ui, layerId);
      renderTrigger();
      close();
      // The grid is gone: hand focus back to the trigger, the element that
      // opened it (a keyboard commit must not leave focus on a removed cell).
      trigger.focus();
    };
    cells.push(cell);
    grid.appendChild(cell);
  }

  // Keyboard: 2D walk via the shared ListCursor (arrows move row/column,
  // Home/End first/last, Enter/Space activate the focused cell — a <button>
  // fires its own click natively, which commits + closes). Esc is handled by
  // the dismissal primitive above. The grid keeps its own ARIA roles: the
  // cursor paints focus, not a listbox selection.
  const cursor = new ListCursor({
    root: grid,
    itemSelector: `.${CONST.CLASSES.STYLE_ICON_CELL}`,
    activeClass: CONST.CLASSES.ICON_GRID_CURSOR,
    mode: "roving",
    cols: GLYPH_GRID_COLS,
    roles: { list: "grid", item: "gridcell" },
    // Cells carry their own role/id from the shared id source below; the
    // cursor only paints focus + aria-activedescendant.
    paintOptionContract: false,
    // Enter/Space on a focused cell commits + closes (the cell's click).
    onActivate: (_, el) => (el as HTMLButtonElement).click(),
  });
  cursor.bindKeys(grid);
  // The popup must hold DOM focus on open: without it the key press goes to
  // the element that had focus (a row checkbox, a slider thumb) and toggles
  // the layer behind the popup — the claim alone cannot redirect a browser's
  // key, it only stands the dispatcher aside. Focus the current cell (or the
  // first) once the grid is appended; the cell is a real button so the
  // roving tabindex contract puts tabindex=0 on it.
  const focusInitial = (): void => {
    const initial = current
      ? cells.findIndex(cell => cell.getAttribute("data-glyph") === current)
      : -1;
    cursor.set(initial >= 0 ? initial : 0);
  };
  return { grid, focusInitial };
};
/** Register icon as a per-layer dimension. The descriptor owns the
 *  intent+persist slot; `commitGlyph` / `resetLayerIcon` stay as thin
 *  delegates so the direct callers keep one entry point. */
const ICON_DIMENSION = defineDimension<IconIntent>({
  key: DIM.ICON,
  gate: layerCanIcon,
  value: (ui, layerId) => getIntent(ui, layerId, INTENT.ICON),
  snapshot: (ui, layerId) => {
    const v = getDimension<IconIntent>(DIM.ICON)?.value(ui, layerId);
    if (v) return { icon: { glyph: v.value } };
    // No user intent: report the author's declared glyph — the icon the map
    // actually draws. A gate-rejected surface carries no marker icon, so it
    // stays absent rather than inventing one.
    if (!getDimension(DIM.ICON)?.gate(ui, layerId)) return undefined;
    const author = authorGlyphName(ui, layerId);
    return author ? { icon: { glyph: author.name } } : undefined;
  },
  row: (ui, layerId) => buildIconRow(ui, layerId) as HTMLElement,
  write: (ui, layerId, patch) => {
    writeIntentKeys(ui, layerId, [[INTENT.ICON, patch]]);
    scheduleStyleDimApply(FACE.ICON, layerId, () => applyIconToLayer(ui, layerId), {
      owner: ui,
    });
  },
  reset: (ui, layerId) => resetLayerIcon(ui, layerId),
  contentChange: {
    kind: "frame",
    face: FACE.ICON,
    when: (ui, layerId) => getIntent(ui, layerId, INTENT.ICON) !== undefined,
    run: (ui, layerId) => applyIconToLayer(ui, layerId),
  },
});
export {
  syncColorRowVisibility,
  ICON_DIMENSION,
  applyIconToLayer,
  authorGlyphName,
  commitGlyph,
  currentGlyph,
  resetLayerIcon,
};
