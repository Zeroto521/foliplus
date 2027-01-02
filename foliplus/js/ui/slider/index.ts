// ui/slider/index — horizontal slider primitive: one thumb or two, foliplus chrome, no deps.
//
// The widget owns the interaction model that native <input type=range> cannot
// express: a single control with two thumbs that never cross. Everything
// geometric is CSS (foliplus/css/slider.css); this module owns values, pointer and
// keyboard handling, and the ARIA contract.
//
// The value readout lives in ui/slider/bubble: the bubble is a page-level node
// portaled out of the panel (a bubble inside the row gets clipped by the panel
// body the moment the row sits near its top edge), so the slider only asks that
// module to show, refresh and hide it.
//
// Consumers place the root in a form row and drive map/style state from the
// callbacks; the barrel's sliderOf() gives a later pass (a reset, an external
// commit) access to the instance without re-rendering the row.
import { ariaBool } from "../aria.js";
import { SLIDER_CLASS, type SliderClass } from "../className/slider.js";
import { KEY } from "../key.js";
import {
  SLIDER_MARK_TONE,
  type SliderCurrent,
  type SliderMark,
  type SliderOptions,
  type SliderValue,
} from "../type.js";
import {
  destroyParkedBubble,
  hideAnchor,
  isParkedBubble,
  liveBubble,
  placeBubble,
  showAnchor,
} from "./bubble.js";
import { dom } from "#platform/dom.js";
import { finalize } from "#platform/finalize.js";
import { onGestureRetire } from "#platform/gesture.js";
import { createLogger } from "#platform/log.js";
import { clamp } from "#platform/math.js";

const log = createLogger("slider");

// The slider instance index lives with the class it indexes: sliderOf() and
// finishSlidersIn() resolve an instance by host element, and the bubble
// teardown path is reached through the instance's own destroy().
const INSTANCES = new WeakMap<HTMLElement, Slider>();

class Slider {
  readonly root: HTMLElement;
  private readonly options: SliderOptions;
  private readonly range: boolean;
  private readonly values: number[];
  private readonly track: HTMLElement;
  private readonly rail: HTMLElement;
  private readonly fill: HTMLElement;
  private readonly marksLayer: HTMLElement;
  private readonly valuesRow: HTMLElement;
  private readonly thumbs: HTMLElement[] = [];
  private dotEls: HTMLElement[] = [];
  private currentEl: HTMLElement | null = null;
  private minEl: HTMLElement | null = null;
  private maxEl: HTMLElement | null = null;
  private fitObserver?: ResizeObserver;
  private isDisabled: boolean;
  private rtl: boolean;
  private bubbleFrame = 0;
  /** Thumbs whose bubble is shown and owned by this root. */
  private readonly bubbleAnchors = new Set<HTMLElement>();
  /** Releases the page-level gesture interrupt subscription. */
  private unsubscribeRetire: (() => void) | null = null;
  /** Whether the root has ever been in the document. A row is built detached
   *  and mounted a moment later; only a root that was mounted and then left is
   *  a dropped row. Seeded at construction, because the panel usually mounts
   *  the row and drops it again without any interrupt landing in between. */
  private hasEverConnected: boolean;
  /** Set when an interrupt ended the gesture; cleared by real input.
   *
   *  Coming back to the page re-fires `focus` at the element the browser
   *  restores, and the element's own `blur` on the way out cannot be used to
   *  tell the difference (the browser delivers it too, so a marker set on
   *  deactivation is always cleared again). The reliable rule is the user's:
   *  after an interruption nothing paints the readout until they actually
   *  touch the control — a pointer press or a key. */
  private isInterrupted = false;
  private drag: {
    id: number;
    index: number;
    isDirty: boolean;
    /** A pan translates both thumbs; a single drag moves one. */
    pan?: boolean;
    /** Pan capture: the press position and the pair as it was. */
    startClientX?: number;
    startValues?: [number, number];
  } | null = null;

  constructor(host: HTMLElement, options: SliderOptions) {
    this.options = {
      step: 1,
      format: (value: number) => String(Math.round(value)),
      ...options,
    };
    this.isDisabled = options.isDisabled ?? false;
    // A row may be built already mounted (a re-render into a live panel) or
    // detached and appended a moment later; either way the truth is known here.
    this.hasEverConnected = host.isConnected;
    this.rtl = getComputedStyle(host).direction === "rtl";
    // Rows are built detached and mounted by the panel right after, so the
    // read above only sees an ancestor direction once the host is connected.
    // Re-read on the first frame after mounting; refreshDirection() covers
    // later changes.
    if (!host.isConnected) {
      requestAnimationFrame(() => {
        if (!this.root.isConnected) return;
        // The row the panel built detached is mounted now; remembering it is
        // what lets a later removal be recognised as "dropped" rather than
        // "never mounted".
        this.hasEverConnected = true;
        this.refreshDirection();
      });
    }
    const initial = options.value;
    const pair = Array.isArray(initial) ? initial : null;
    this.range = pair !== null;
    // The constructor is a write path too: normalize like setValue so an
    // out-of-range or fractional initial value cannot paint past the rail or
    // invert the ARIA bounds.
    const normalize = (value: number): number =>
      Number.isFinite(value)
        ? this.round(clamp(value, options.min, options.max))
        : options.min;
    this.values = (pair ?? [initial as number]).map(normalize);
    if (this.range) this.values.sort((a, b) => a - b);

    this.root = host;
    host.classList.add(SLIDER_CLASS.ROOT satisfies SliderClass);
    host.dataset.mode = this.range ? "range" : "single";
    if (this.range) {
      host.setAttribute("role", "group");
      host.setAttribute("aria-label", this.options.label);
    }

    this.track = dom.el("div", { class: SLIDER_CLASS.TRACK });
    this.rail = dom.el("div", { class: SLIDER_CLASS.RAIL });
    this.fill = dom.el("div", { class: SLIDER_CLASS.FILL });
    this.rail.appendChild(this.fill);
    this.marksLayer = dom.el("div", { class: SLIDER_CLASS.MARKS });
    this.valuesRow = dom.el("div", { class: SLIDER_CLASS.VALUES });
    this.track.append(this.rail, this.marksLayer);

    this.values.forEach((_, index) => {
      const thumb = dom.el("div", {
        class: SLIDER_CLASS.THUMB,
        role: "slider",
        tabindex: "0",
        "data-index": String(index),
        "aria-orientation": "horizontal",
        "aria-label": this.range
          ? (this.options.labels?.[index] ?? `${this.options.label} ${index + 1}`)
          : this.options.label,
      });
      this.thumbs.push(thumb);
      this.track.appendChild(thumb);
    });

    host.append(this.track, this.valuesRow);
    registerSlider(host, this);

    this.renderValues();
    this.renderMarks();
    this.bind();
    this.sync();
    this.applyAria();
    // The end numbers fit-measure is deferred a frame: the constructor can
    // run before the panel has laid the row out, so a synchronous read would
    // see a zero-height box and flip every label to the clamp state for a
    // frame. The resize observer then covers later width changes.
    if (typeof ResizeObserver === "function") {
      this.fitObserver = new ResizeObserver(() => this.measureValuesFit());
      this.fitObserver.observe(this.valuesRow);
    }
    requestAnimationFrame(() => {
      if (this.root.isConnected) this.measureValuesFit();
    });
  }

  // ── Public API ──────────────────────────────────────────────
  get value(): SliderValue {
    return this.range ? ([...this.values] as [number, number]) : this.values[0];
  }

  /** Set the value(s) from outside (a reset, another control). */
  setValue(value: SliderValue, options: { isSilent?: boolean } = {}): void {
    const next = Array.isArray(value) ? [...value] : [value];
    let isChanged = false;
    this.values.forEach((current, index) => {
      const raw = next[index];
      if (typeof raw === "number" && Number.isFinite(raw)) {
        const rounded = this.round(raw);
        if (rounded !== current) {
          this.values[index] = rounded;
          isChanged = true;
        }
      }
    });
    // The drag callback already synced the row before it reached the store;
    // echoing the same value back through setValue must not re-render it.
    if (!isChanged) return;
    this.normalizeOrder();
    this.sync();
    if (!options.isSilent) this.emit("input");
  }

  /** Replace the rail's dots. A row that re-syncs on every drag frame calls
   *  this with the same marks; rebuilding them each time would churn the DOM
   *  and drop the coverage classes for a frame. */
  setMarks(marks: SliderMark[]): void {
    const prev = this.options.marks ?? [];
    const isSame =
      prev.length === marks.length &&
      marks.every((mark, index) => {
        const before = prev[index];
        return (
          before?.at === mark.at &&
          (before?.tone ?? SLIDER_MARK_TONE.LIMIT) ===
            (mark.tone ?? SLIDER_MARK_TONE.LIMIT)
        );
      });
    if (isSame) return;
    this.options.marks = marks;
    this.renderMarks();
    this.sync();
  }

  /** Same idempotence for the "where am I" readout: a map zoom that did not
   *  move the level must not rebuild the label. */
  setCurrent(current: SliderCurrent | null): void {
    const prev = this.options.current;
    if (!prev && !current) return;
    if (
      prev?.at === current?.at &&
      prev?.text === current?.text &&
      (prev?.hideGapPct ?? 0) === (current?.hideGapPct ?? 0)
    ) {
      return;
    }
    this.options.current = current;
    this.renderCurrent();
    this.sync();
    // The label may be created before the panel has laid the row out (the
    // constructor's own sync saw zero-width boxes and deferred). Re-measure
    // next frame, once the row reports real geometry, so the label lands on
    // its dot instead of the row-center fallback.
    requestAnimationFrame(() => {
      if (this.root.isConnected) this.measureValuesFit();
    });
  }

  /** Make the control inert (or live again) without rebuilding it. */
  setDisabled(isDisabled: boolean): void {
    if (this.isDisabled === isDisabled) return;
    this.isDisabled = isDisabled;
    if (isDisabled) {
      // A disabled control must not keep applying a live drag: commit what the
      // pointer already produced, then drop the session so no move lands.
      this.endSession(true);
      this.hideBubble();
    }
    this.applyAria();
  }

  setDescribedBy(id: string | undefined): void {
    this.options.describedBy = id;
    this.applyAria();
  }

  /** Re-read the inline direction. Constructor-time detection covers a static
   *  page; this covers a `dir` switch made after the row rendered. */
  refreshDirection(): void {
    this.rtl = getComputedStyle(this.root).direction === "rtl";
    this.sync();
  }

  /** Announce the current value as settled. For a caller that wrote a value
   *  programmatically (a reset, a test) and needs the persistence path to run
   *  the way a pointer release would. */
  commit(): void {
    this.emit("change");
  }

  /** Finish a live drag as a commit. Safe when nothing is in flight: the
   *  session only emits when the pointer actually moved. */
  finish(): void {
    this.endSession(true);
  }

  /** Drop the bubbles if this slider owns them (teardown path). */
  dismissBubble(): void {
    this.hideBubble();
  }

  /** Mirror the ARIA state onto the thumbs and the group. */
  private applyAria(): void {
    this.root.classList.toggle(SLIDER_CLASS.DISABLED, this.isDisabled);
    const described = this.options.describedBy;
    this.thumbs.forEach(thumb => {
      thumb.tabIndex = this.isDisabled ? -1 : 0;
      thumb.setAttribute("aria-disabled", ariaBool(this.isDisabled));
      if (described) thumb.setAttribute("aria-describedby", described);
      else thumb.removeAttribute("aria-describedby");
    });
    if (this.range) {
      if (described) this.root.setAttribute("aria-describedby", described);
      else this.root.removeAttribute("aria-describedby");
    }
  }

  destroy(): void {
    finalize(
      [
        // The page-level interrupt subscription is per instance; drop it so a
        // removed slider cannot be called back by a later blur.
        [
          "release-retire",
          () => {
            this.unsubscribeRetire?.();
            this.unsubscribeRetire = null;
          },
        ],
        // Destroy commits rather than discards: the dragged value is the
        // user's, and the map, persistence and panel already show it. Dropping
        // it here would make a removal silently undo their last gesture. Same
        // rule as `retireRow`.
        ["commit-drag", () => this.endSession(true)],
        [
          "hide-bubble",
          () => {
            this.hideBubble(undefined, true);
          },
        ],
        [
          "deregister",
          () => {
            deregisterSlider(this.root);
          },
        ],
        ["clear-children", () => this.root.replaceChildren()],
        ["stop-fit-observer", () => this.fitObserver?.disconnect()],
        ["clear-class", () => this.root.classList.remove(SLIDER_CLASS.ROOT)],
        ["clear-role", () => this.root.removeAttribute("role")],
        ["clear-label", () => this.root.removeAttribute("aria-label")],
        ["clear-mode", () => this.root.removeAttribute("data-mode")],
      ],
      failure => log.warn(`slider destroy step "${failure.name}" threw`, failure.error),
    );
  }

  // ── Geometry ────────────────────────────────────────────────
  private pct(value: number): number {
    const span = this.options.max - this.options.min;
    return span <= 0 ? 0 : ((value - this.options.min) / span) * 100;
  }

  /** The percentage as a left offset: mirrored in RTL, because the rail's
   *  start is its right edge there. Keeps every mark and the fill on one
   *  mapping. */
  private visualPct(value: number): number {
    const pct = this.pct(value);
    return this.rtl ? 100 - pct : pct;
  }

  /** Horizontal center of the current mark's own dot, in px from the
   *  values row's left edge. The label under it is centered on that same
   *  point, so it reads the dot's real geometry instead of guessing an
   *  offset: the dot rides the track (inset by half a thumb) and the row
   *  spans the control, so a bare percentage of the row would drift.
   *  Null when the dot is not in the tree. */
  private currentDotCenter(): number | null {
    const dot = this.dotEls.find(el => el.classList.contains(SLIDER_CLASS.DOT_CURRENT));
    if (!dot) return null;
    const row = this.valuesRow.getBoundingClientRect();
    const box = dot.getBoundingClientRect();
    // A row that has not been laid out (the constructor can run before the
    // panel mounts) has zero-width boxes; a dot that reports no width is not
    // yet in a laid-out tree either. Defer (null) and let the deferred fit
    // measure place it once the row has real geometry.
    if (row.width === 0 || box.width === 0) return null;
    return box.left - row.left + box.width / 2;
  }

  /** Position the current-level label on the dot it names (px from the
   *  row's left). A dot-centered label is measured from the dot's real box so
   *  it stays under its mark at every level, RTL included; when the dot is
   *  not yet in a laid-out tree the CSS default (row-center) holds until the
   *  deferred fit measure re-places it. */
  private positionCurrent(): void {
    if (!this.currentEl) return;
    const center = this.currentDotCenter();
    // placement-adapter: slider label layout, not popup placement.
    if (center !== null) this.currentEl.style.left = `${center}px`;
    else this.currentEl.style.left = ""; // placement-adapter: slider label layout
  }

  private round(value: number): number {
    const { min, max, step = 1 } = this.options;
    const snapped = min + Math.round((value - min) / step) * step;
    return clamp(snapped, min, max);
  }

  /** Keep an externally written pair in order. */
  private normalizeOrder(): void {
    if (!this.range) return;
    if (this.values[0] > this.values[1]) {
      const lower = this.values[1];
      this.values[1] = this.values[0];
      this.values[0] = lower;
    }
  }

  /** Write one thumb's value.
   *
   *  A thumb cannot cross the other one. Two cases:
   *  - a normal range clamps at the neighbour (dragging min past max stops);
   *  - a collapsed pair (both thumbs on one value) slides as one, because
   *    clamping there would leave the value unable to move in one direction —
   *    the exact behavior the old two-input slider could not express. */
  private applyValue(index: number, next: number): void {
    if (!this.range) {
      this.values[0] = next;
      return;
    }
    const collapsed = this.values[0] === this.values[1];
    const crossing = index === 0 ? next > this.values[1] : next < this.values[0];
    if (!crossing) {
      this.values[index] = next;
      return;
    }
    if (collapsed) {
      const moved = clamp(next, this.options.min, this.options.max);
      this.values[0] = moved;
      this.values[1] = moved;
      return;
    }
    this.values[index] = index === 0 ? this.values[1] : this.values[0];
  }

  // ── Rendering ───────────────────────────────────────────────
  private renderValues(): void {
    this.valuesRow.replaceChildren();
    if (!this.options.values) return;
    this.minEl = dom.el(
      "span",
      { class: SLIDER_CLASS.VALUE_MIN },
      this.options.values.min,
    );
    this.maxEl = dom.el(
      "span",
      { class: SLIDER_CLASS.VALUE_MAX },
      this.options.values.max,
    );
    this.valuesRow.append(this.minEl, this.maxEl);
    this.renderCurrent();
    this.measureValuesFit();
  }

  private renderCurrent(): void {
    this.currentEl?.remove();
    this.currentEl = null;
    const current = this.options.current;
    if (!current || !this.options.values) return;
    const label = dom.el("span", { class: SLIDER_CLASS.VALUE_CURRENT }, current.text);
    this.currentEl = label;
    this.valuesRow.appendChild(label);
  }

  /** Width-adaptive end labels: the alignment rule keys on the label's
   *  RENDERED width against the thumb's width. A label no wider than the
   *  thumb is dot-centered (its center sits on the parked thumb's center, a
   *  half thumb in from the control edge); anything wider is an axis label
   *  and pins to the slider's painted ends (class is-edge, the control's two
   *  edges — where the parked thumbs' outer edges land), clipping its text
   *  toward the inside. The switch is decided per label on render / open /
   *  resize — never on a drag frame, so a pointermove cannot churn the
   *  layout. */
  private measureValuesFit(): void {
    if (!this.minEl || !this.maxEl || !this.options.values) return;
    const rowWidth = this.valuesRow.clientWidth;
    // A detached row (the constructor can run before the panel mounts) has no
    // laid-out width; skip and let the deferred measure or the resize observer
    // decide once the row is in the document.
    if (rowWidth === 0) return;
    // The rule keys on the RENDERED label width vs the thumb width — not on
    // a character count. A label no wider than the thumb fits its dot-centered
    // slot (its center sits on the parked thumb's center, a half thumb in
    // from the control edge); a label wider than the thumb clamps to the
    // painted bar ends (class is-edge, the control's two edges). Reading the
    // rendered box makes the rule immune to font changes, new glyphs and
    // emoji — the character-count table it replaces drifted silently.
    const thumbWidth = this.thumbs[0]?.getBoundingClientRect().width ?? 0;
    const fits = (el: HTMLElement) => el.getBoundingClientRect().width <= thumbWidth;
    const fit = (el: HTMLElement) =>
      fits(el)
        ? el.classList.remove(SLIDER_CLASS.VALUE_EDGE)
        : el.classList.add(SLIDER_CLASS.VALUE_EDGE);
    fit(this.minEl);
    fit(this.maxEl);
    // The deferred fit measure runs after the first layout, so the current
    // label can finally read its dot's real center (the constructor's own
    // sync saw zero-width boxes and deferred).
    this.positionCurrent();
    this.measureCurrentFit();
  }

  /** Width-adaptive current-level label: it stays centered on its own dot
   *  while it does not reach the end numbers. A label too wide for the
   *  space left between them is capped to the nearer side and clips
   *  (the >span rule already applies overflow: hidden + ellipsis), so it
   *  never crosses a sibling. Measured from live geometry on render /
   *  open / resize — never on a drag frame. */
  private measureCurrentFit(): void {
    if (!this.currentEl || !this.options.current) return;
    this.currentEl.style.maxWidth = "";
    const row = this.valuesRow.getBoundingClientRect();
    if (row.width === 0) return;
    const center = this.currentDotCenter();
    if (center === null) return;
    const gap = parseFloat(getComputedStyle(this.valuesRow).gap) || 4;
    // The end numbers own the row's two edges; the current number may use
    // the space strictly between their inner edges. A clamped end label is
    // pinned to the edge, so its box edge is the real boundary.
    const minBox = this.minEl?.getBoundingClientRect();
    const maxBox = this.maxEl?.getBoundingClientRect();
    const leftBound = minBox ? minBox.right - row.left + gap : gap;
    const rightBound = maxBox ? maxBox.left - row.left - gap : row.width - gap;
    // The current number may grow room/2 on either side of the dot (the dot
    // sits at the center of the label), so the cap is twice the nearer
    // distance to an end label's inner edge.
    const room = Math.min(center - leftBound, rightBound - center) * 2;
    if (this.currentEl.scrollWidth <= room + 1) return;
    this.currentEl.style.maxWidth = `${Math.max(room, 0)}px`;
  }

  private renderMarks(): void {
    this.marksLayer.replaceChildren();
    this.dotEls = (this.options.marks ?? []).map(mark => {
      const dot = dom.el("span", {
        class:
          SLIDER_CLASS.DOT +
          (mark.tone === SLIDER_MARK_TONE.CURRENT
            ? ` ${SLIDER_CLASS.DOT_CURRENT}`
            : ""),
        "data-at": String(mark.at),
        "aria-hidden": "true",
      });
      this.marksLayer.appendChild(dot);
      return dot;
    });
  }

  private sync(): void {
    this.thumbs.forEach((thumb, index) => {
      const value = this.values[index];
      thumb.style.left = `${this.visualPct(value)}%`; // placement-adapter: thumb on the rail
      thumb.setAttribute(
        "aria-valuemin",
        String(this.range && index === 1 ? this.values[0] : this.options.min),
      );
      thumb.setAttribute(
        "aria-valuemax",
        String(this.range && index === 0 ? this.values[1] : this.options.max),
      );
      thumb.setAttribute("aria-valuenow", String(value));
      thumb.setAttribute(
        "aria-valuetext",
        this.options.format?.(value) ?? String(value),
      );
    });

    // A single thumb covers [min, value]; a range covers [min, max]. The end
    // dots report that coverage, so the opacity row's 0 end is accent from
    // the start (the layer is painted from 0) and its 100 end is accent only
    // at full opacity.
    const lo = this.range ? this.values[0] : this.options.min;
    const hi = this.values[this.values.length - 1];
    const start = this.visualPct(lo);
    const end = this.visualPct(hi);
    this.fill.style.left = `${Math.min(start, end)}%`; // placement-adapter: fill on the rail
    this.fill.style.width = `${Math.abs(end - start)}%`;

    // Cached nodes: a drag re-syncs on every pointermove, and re-querying the
    // layer each frame is the one avoidable DOM read on that path.
    for (const dot of this.dotEls) {
      const at = Number(dot.dataset.at);
      dot.style.left = `${this.visualPct(at)}%`; // placement-adapter: mark on the rail
      dot.classList.toggle(SLIDER_CLASS.DOT_COVERED, at >= lo && at <= hi);
    }

    // Opt-in end readouts: report the current thumbs, not the static extent,
    // and refresh on every value change (drag, key, pan). Opacity/zoom-range
    // keep the static extent readout. No layout churn: the text swap only
    // reflows the two end spans.
    if (this.options.isAlwaysVisible && this.minEl && this.maxEl) {
      // The caller may explicitly opt out of a formatter (`format: undefined`)
      // the way it does for the thumb's aria-valuetext and the bubble; the
      // readout follows that same fallback.
      const format = this.options.format ?? ((value: number) => String(value));
      this.minEl.textContent = format(this.values[0]);
      this.maxEl.textContent = format(this.values[this.values.length - 1]);
    }
    if (this.currentEl && this.options.current) {
      const current = this.options.current;
      // Center the label on the dot it names: the dot rides the track (inset by
      // half a thumb) while the label sits in the full-width values row, so its
      // own percentage would drift by that inset. Measuring the dot's real
      // center keeps the label under it at every level, RTL included.
      this.positionCurrent();
      const gap = current.hideGapPct ?? 0;
      const nearEnd =
        gap > 0 && (this.pct(current.at) < gap || this.pct(current.at) > 100 - gap);
      this.currentEl.classList.toggle(SLIDER_CLASS.LABEL_HIDDEN, nearEnd);
    }

    this.updateBubbles();
  }

  // ── Interaction ─────────────────────────────────────────────
  private bind(): void {
    // A release only reaches a focused page, so the in-app endings above
    // cannot cover an alt-tab or a tab switch. `retire` is the one teardown
    // every out-of-band ending runs: it ends the drag (committing what the
    // pointer already produced) and clears this slider's bubbles.
    this.unsubscribeRetire = onGestureRetire(this.retire);
    this.track.addEventListener("pointerdown", this.onTrackDown);
    this.track.addEventListener("pointermove", this.onPointerMove);
    this.track.addEventListener("pointerup", this.onPointerUp);
    this.track.addEventListener("pointercancel", this.onPointerUp);
    this.track.addEventListener("pointerleave", () => {
      // A pan holds pointer capture, so a leave mid-drag is not the pointer
      // leaving the segment; only the idle hover cursor clears here.
      if (!this.drag) this.track.classList.remove(SLIDER_CLASS.CAN_PAN);
    });
    this.track.addEventListener("lostpointercapture", this.onLostCapture);
    this.thumbs.forEach((thumb, index) => {
      thumb.addEventListener("pointerdown", event => this.onThumbDown(event, index));
      thumb.addEventListener("keydown", event => this.onKeyDown(event, index));
      thumb.addEventListener("focus", () => this.onThumbFocus(index));
      thumb.addEventListener("blur", () => this.hideBubble(index));
    });
  }

  private readonly onTrackDown = (event: PointerEvent): void => {
    if (this.isDisabled) return;
    if (event.button !== undefined && event.button !== 0) return;
    // A press in the segment between the thumbs pans the pair; anywhere else
    // on the rail still moves the nearer thumb as before.
    if (this.range && this.hitFill(event.clientX)) {
      this.beginPan(event);
      return;
    }
    this.begin(event, this.pickThumb(event.clientX), false);
  };

  private readonly onThumbDown = (event: PointerEvent, index: number): void => {
    if (this.isDisabled) return;
    if (event.button !== undefined && event.button !== 0) return;
    // The track's own listener would run too; one begin per press.
    event.stopPropagation();
    // A stacked pair is grabbable on either half: the start-side half takes
    // the lower thumb, the other the upper one. Pressing the top thumb
    // unconditionally would make the lower one unreachable.
    this.begin(
      event,
      this.isOverlapping() ? this.pickThumb(event.clientX) : index,
      true,
    );
  };

  /** A focus shows the readout the user is asking for — except in the wake of
   *  an interrupt, where a focus can be the browser restoring the page rather
   *  than the user asking for a value. Real input (a press, a key) clears the
   *  marker first, so this only swallows the automatic one. */
  private onThumbFocus(index: number): void {
    if (this.isInterrupted) return;
    this.showBubble(index);
  }

  private begin(event: PointerEvent, index: number, fromThumb: boolean): void {
    // One session at a time: a second finger must not overwrite the first
    // one's drag, or the first release would find nothing to commit.
    if (this.drag) return;
    // A press is real input: the control may show its readout again.
    this.isInterrupted = false;
    event.preventDefault();
    this.drag = { id: event.pointerId, index, isDirty: false };
    try {
      this.track.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is an optimisation; the element listeners still fire.
    }
    this.thumbs[index].classList.add(SLIDER_CLASS.DRAGGING);
    this.thumbs[index].focus({ preventScroll: true });
    // A press on a stacked pair is ambiguous and waits for the first movement:
    // applying the press position would move one thumb off the stack and turn
    // the intended pair-slide into a clamp. A press on the rail is not
    // ambiguous — it moves the nearest thumb at once.
    if (!fromThumb || !this.isOverlapping()) {
      this.setFromClientX(event.clientX, index);
    }
    this.showBubble(index);
  }

  /** Start a pan: a press in the segment between the thumbs grabs the whole
   *  range. The pair is captured as it was and every later move applies the
   *  same delta to both, so the width never changes. */
  private beginPan(event: PointerEvent): void {
    if (this.drag) return;
    event.preventDefault();
    this.drag = {
      id: event.pointerId,
      index: 0,
      isDirty: false,
      pan: true,
      startClientX: event.clientX,
      startValues: [this.values[0], this.values[1]],
    };
    try {
      this.track.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is an optimisation; the element listeners still fire.
    }
    // The whole segment is the grab region: mark the track (not the fill,
    // which stays pointer-events: none) so the cursor reads grabbing and the
    // fill transition is disabled while the pan runs. A pan moves the pair,
    // so neither thumb is focused, but both bubbles are shown — the user
    // needs to see both values move as the range slides.
    this.track.classList.add(SLIDER_CLASS.IS_PANNING);
    this.track.classList.remove(SLIDER_CLASS.CAN_PAN);
    this.showBubble(0);
    this.showBubble(1);
  }

  /** Close the live pointer session: release the drag flag and the thumb's
   *  visual state, and commit the last value when the drag actually moved. */
  private endSession(commit: boolean): void {
    const drag = this.drag;
    if (!drag) return;
    this.drag = null;
    // A pan marks the track; a single drag marks only the active thumb.
    if (drag.pan) {
      this.track.classList.remove(SLIDER_CLASS.IS_PANNING);
      this.hideBubble();
    } else {
      this.thumbs[drag.index]?.classList.remove(SLIDER_CLASS.DRAGGING);
      this.hideBubble();
    }
    if (commit && drag.isDirty) this.emit("change");
  }

  private readonly onPointerMove = (event: PointerEvent): void => {
    // Explicit null check, not `!== this.drag?.id`: both sides are undefined
    // for a synthetic mouse event and a missing drag would pass that compare.
    const drag = this.drag;
    if (!drag) {
      // No session: show a grab cursor while the pointer sits in the pan
      // segment, pointer elsewhere. One hit test drives both the press and
      // the cursor, so a press and the cursor can never disagree.
      this.updateTrackCursor(event.clientX);
      return;
    }
    if (event.pointerId !== drag.id) return;
    if (drag.pan) this.panByClientX(event.clientX);
    else this.setFromClientX(event.clientX, drag.index);
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    const drag = this.drag;
    if (!drag) return;
    if (event.pointerId !== drag.id) return;
    try {
      this.track.releasePointerCapture(event.pointerId);
    } catch {
      // Already released.
    }
    this.endSession(true);
    this.updateTrackCursor(event.clientX);
  };

  private readonly onLostCapture = (event: PointerEvent): void => {
    const drag = this.drag;
    if (!drag) return;
    // A stray capture loss from another pointer must not end this session.
    if (event.pointerId !== drag.id) return;
    // A lost capture (alt-tab, context menu, a browser gesture) ends the drag
    // without a pointerup; the value already moved, so it still has to be
    // committed or the map would keep a preview the store never recorded.
    this.endSession(true);
  };

  /** The teardown for an ending no release describes: the window lost focus,
   *  the tab went hidden, or the pointer was cancelled outside this track.
   *
   *  Everything the normal path would have reset is reset here through the
   *  same calls — the drag session (which commits what the pointer already
   *  produced, like the capture-loss path) and this slider's bubbles. It is
   *  idempotent by construction: `endSession` returns early with no live
   *  session and `hideBubble()` skips anchors that are no longer pooled, so
   *  a blur followed by a visibilitychange, or an interrupt after the user
   *  already released, is harmless.
   *
   *  A cancel that names a different pointer belongs to another gesture and
   *  leaves the live session alone. */
  private readonly retire = (event: Event): void => {
    // A row whose panel was dropped without calling destroy() is no longer
    // anybody's: release the subscription here rather than waiting for GC, so
    // the page-level set cannot grow by one entry per panel the user opened.
    // A root that was never mounted yet is not dropped — it is still being
    // built — so only a root that left the document counts.
    const dropped = !this.root.isConnected && this.hasEverConnected;

    const drag = this.drag;
    if (drag) {
      if (event instanceof PointerEvent && event.pointerId !== drag.id) return;
      try {
        this.track.releasePointerCapture(drag.id);
      } catch {
        // Already released — the interrupt may have taken it.
      }
    }
    // Nothing paints the readout again until the user actually touches the
    // control: the browser's own focus restoration on return is not a request.
    this.isInterrupted = true;
    // A dropped row still commits what its pointer produced — the value is the
    // user's, and the panel already showed it. Only the *subscription* is
    // released, so a row the panel forgot to destroy stops costing the page.
    this.endSession(true);
    // Runs with no drag too: a focused thumb shows a readout without one.
    // Its no-index form also cancels a parked fade, whose throttled timer
    // would otherwise land long after the switch and paint the node again.
    this.hideBubble();
    if (dropped) {
      this.unsubscribeRetire?.();
      this.unsubscribeRetire = null;
    }
  };

  /** Whether the two thumbs sit close enough that a press cannot say which
   *  one it means. Half a thumb of slack covers both painted circles. */
  private isOverlapping(): boolean {
    if (!this.range) return false;
    const rect = this.track.getBoundingClientRect();
    if (rect.width <= 0) return false;
    const x0 = (rect.width * this.pct(this.values[0])) / 100;
    const x1 = (rect.width * this.pct(this.values[1])) / 100;
    return Math.abs(x1 - x0) <= 8;
  }

  /** Whether *clientX* falls strictly between the two thumbs — the rail
   *  segment a press treats as a pan target. A collapsed pair has no such
   *  segment; a press there still splits the stack as before. This is the
   *  single hit test for the pan: onTrackDown routes a press, and the hover
   *  cursor reads the same test, so a press can never pan where the cursor
   *  said grab. */
  private hitFill(clientX: number): boolean {
    if (!this.range || this.isOverlapping()) return false;
    // A segment spanning the whole extent leaves no rail to grab either
    // thumb: the fill would swallow the rail, so the pan feature yields and
    // the press keeps dragging the nearer thumb (full-extent sliders like the
    // filter panel's initial state must stay settable).
    if (this.values[0] <= this.options.min && this.values[1] >= this.options.max) {
      return false;
    }
    const rect = this.track.getBoundingClientRect();
    if (rect.width <= 0) return false;
    const xa = rect.left + (rect.width * this.visualPct(this.values[0])) / 100;
    const xb = rect.left + (rect.width * this.visualPct(this.values[1])) / 100;
    return clientX > Math.min(xa, xb) && clientX < Math.max(xa, xb);
  }

  /** Reflect whether *clientX* sits in the pan segment by toggling the track
   *  cursor class: grab while the pointer can pan, pointer (the class falls
   *  off) elsewhere. Class-based, never inline style. */
  private updateTrackCursor(clientX: number): void {
    const can = this.range && !this.isDisabled && !this.drag && this.hitFill(clientX);
    this.track.classList.toggle(SLIDER_CLASS.CAN_PAN, can);
  }

  /** Which thumb a press at *clientX* is meant for, and whether the answer
   *  is ambiguous because the two thumbs sit on top of each other. */
  private pickThumb(clientX: number): number {
    if (!this.range) return 0;
    if (this.isOverlapping()) {
      const rect = this.track.getBoundingClientRect();
      const center = rect.left + (rect.width * this.visualPct(this.values[0])) / 100;
      // The lower thumb sits on the start side: left in LTR, right in RTL.
      const before = clientX < center;
      return (this.rtl ? !before : before) ? 0 : 1;
    }
    return this.nearestThumb(clientX);
  }

  /** Only reachable for a range: pickThumb answers a single thumb itself. */
  private nearestThumb(clientX: number): number {
    const value = this.valueAt(clientX);
    return Math.abs(value - this.values[0]) <= Math.abs(value - this.values[1]) ? 0 : 1;
  }

  private valueAt(clientX: number): number {
    const rect = this.track.getBoundingClientRect();
    if (rect.width === 0) return this.values[0];
    const ratio = clamp((clientX - rect.left) / rect.width, 0, 1);
    const fraction = this.rtl ? 1 - ratio : ratio;
    return this.options.min + fraction * (this.options.max - this.options.min);
  }

  private setFromClientX(clientX: number, index: number): void {
    const next = this.round(this.valueAt(clientX));
    if (next === this.values[index]) {
      // The row already renders this value; a sync would only rewrite the
      // same ARIA, styles and bubble text on every repeated pointer frame.
      return;
    }
    this.applyValue(index, next);
    // Only reachable from the two drag paths, both of which set `this.drag`.
    this.drag!.isDirty = true;
    this.sync();
    this.emit("input");
  }

  /** Translate the pair by the pointer's movement since the press, preserving
   *  the width and clamping so neither end leaves [min, max]. */
  private panByClientX(clientX: number): void {
    const drag = this.drag;
    if (!drag?.pan) return;
    const [startLo, startHi] = drag.startValues!;
    const width = startHi - startLo;
    // Pointer delta in value units (valueAt already mirrors RTL).
    const delta = this.valueAt(clientX) - this.valueAt(drag.startClientX!);
    const nextLo = clamp(
      this.round(startLo + delta),
      this.options.min,
      this.options.max - width,
    );
    const nextHi = nextLo + width;
    if (nextLo === this.values[0] && nextHi === this.values[1]) return;
    this.values[0] = nextLo;
    this.values[1] = nextHi;
    this.drag!.isDirty = true;
    this.sync();
    this.emit("input");
    this.updateBubbles();
  }

  private readonly onKeyDown = (event: KeyboardEvent, index: number): void => {
    if (this.isDisabled) return;
    const { min, max } = this.options;
    const step = this.options.step ?? 1;
    const page = Math.max(step, (max - min) / 10);
    let delta: number;
    switch (event.key) {
      // Horizontal keys follow the visual direction (native range behavior):
      // in RTL the left arrow raises the value. Vertical keys and Home/End
      // keep the value semantics: up adds, down subtracts, Home is the
      // minimum and End the maximum.
      case KEY.ARROW_LEFT:
        delta = this.rtl ? step : -step;
        break;
      case KEY.ARROW_RIGHT:
        delta = this.rtl ? -step : step;
        break;
      case KEY.ARROW_DOWN:
        delta = -step;
        break;
      case KEY.ARROW_UP:
        delta = step;
        break;
      case KEY.PAGE_DOWN:
        delta = -page;
        break;
      case KEY.PAGE_UP:
        delta = page;
        break;
      case KEY.HOME:
        delta = min - this.values[index];
        break;
      case KEY.END:
        delta = max - this.values[index];
        break;
      default:
        return;
    }
    // Past the switch this key is really the control's, which makes it real
    // input: the readout may be shown again. Clearing the marker before the
    // switch would let any unrelated key (a keystroke in a neighbouring field)
    // reschedule the bubble timer the interrupt just cleared.
    this.isInterrupted = false;
    // The key is the control's: prevent the page default, but let it bubble.
    // foliplus' shared dispatcher already stands aside for `role="slider"`
    // (inputOwnership), so stopping propagation here would only hide the
    // event from hosts that do not use that dispatcher.
    event.preventDefault();
    const next = this.round(this.values[index] + delta);
    if (next === this.values[index]) {
      this.sync();
      return;
    }
    this.applyValue(index, next);
    this.sync();
    this.showBubble(index);
    this.emit("input");
    this.emit("change");
  };

  private emit(kind: "input" | "change"): void {
    const value = this.value;
    if (kind === "input") this.options.input?.(value);
    else this.options.change?.(value);
  }

  // ── Bubble ──────────────────────────────────────────────────
  private showBubble(index: number): void {
    const thumb = this.thumbs[index];
    if (!thumb) return;
    const entry = showAnchor(thumb, this.root);
    this.bubbleAnchors.add(thumb);
    entry.element.textContent =
      this.options.format?.(this.values[index]) ?? String(this.values[index]);
    entry.element.classList.add(SLIDER_CLASS.ON);
    placeBubble(thumb.getBoundingClientRect(), entry.element);
  }

  /** Refresh every bubble this slider owns. Text is updated synchronously so
   *  the readout stays in step with the value on the same frame; placement is
   *  coalesced to one frame so several pointer moves in a frame (or two bubbles
   *  on a pan) do not each read a rect and write styles. */
  private updateBubbles(): void {
    if (this.bubbleAnchors.size === 0) return;
    for (const anchor of this.bubbleAnchors) {
      const entry = liveBubble(anchor);
      if (entry) {
        const index = this.thumbs.indexOf(anchor);
        if (index >= 0) {
          entry.element.textContent =
            this.options.format?.(this.values[index]) ?? String(this.values[index]);
        }
      }
    }
    if (this.bubbleFrame) return;
    this.bubbleFrame = requestAnimationFrame(() => {
      this.bubbleFrame = 0;
      for (const anchor of this.bubbleAnchors) {
        const entry = liveBubble(anchor);
        if (entry) placeBubble(anchor.getBoundingClientRect(), entry.element);
      }
    });
  }

  private hideBubble(index?: number, isImmediate = false): void {
    const anchors =
      index === undefined
        ? [...this.bubbleAnchors, ...this.thumbs.filter(thumb => isParkedBubble(thumb))]
        : [this.thumbs[index]];
    if (this.bubbleFrame) {
      cancelAnimationFrame(this.bubbleFrame);
      this.bubbleFrame = 0;
    }
    for (const anchor of anchors) {
      if (!anchor) continue;
      // A fade may have already moved the anchor to the parked set; cancel
      // that timer and drop the node now (destroy must not leave it behind).
      destroyParkedBubble(anchor);
      hideAnchor(anchor, isImmediate);
      this.bubbleAnchors.delete(anchor);
    }
  }
}

/** Register the instance that owns *host* (constructor path). */
const registerSlider = (host: HTMLElement, slider: Slider): void => {
  INSTANCES.set(host, slider);
};

/** Drop the registration when the host is destroyed. */
const deregisterSlider = (host: HTMLElement): void => {
  INSTANCES.delete(host);
};

/** The slider rendered inside *host*, if any. */
const sliderOf = (host: Element | null): Slider | undefined =>
  host instanceof HTMLElement ? INSTANCES.get(host) : undefined;

/** Finish every live slider inside *root* (a panel about to be removed).
 *  Ending a session commits only when the pointer actually moved, so an
 *  untouched control does not gain a user override. */
const finishSlidersIn = (root: ParentNode): void => {
  root.querySelectorAll(`.${SLIDER_CLASS.ROOT}`).forEach(host => {
    if (host instanceof HTMLElement) INSTANCES.get(host)?.finish();
  });
};

export { Slider, finishSlidersIn, sliderOf };
