// LayerControl UI — filter condition bodies.
//
// One body renders one filter dimension; the panel owns the shell, the
// kept/total readout and the Clear footer. A body owns the dimension row and
// its condition control, and writes through `deps.write` — it holds no
// committed state, so every write round-trips through the owner and repaints
// the control from the owner's model.
//
// `renderBody(dimension, model, deps)` receives a single dimension, not the
// whole model: a panel that renders several conditions mounts one body per
// dimension in order. Today the panel renders the first dimension only.
import {
  FILTER_KIND,
  FILTER_OP,
  type FilterDimension,
  type FilterEnumDimension,
  type FilterRangeDimension,
  type LayerFilter,
  type LayerFilterModel,
} from "#core/layer/index.js";
import { dom } from "#platform/dom.js";
import {
  type Dropdown,
  type DropdownOverlay,
  type DropdownSurface,
  PANEL_CLASS,
  Slider,
  createDropdown,
  panelButton,
  selectInput,
} from "#ui/index.js";
import * as CONST from "#control/LayerControl/const.js";

/** What a body may use from the panel: translations, the owner write bridge,
 *  the panel's number formatters and the popup surface an open control portals
 *  onto (the same contract the style panel's dropdowns receive). */
type FilterBodyDeps = {
  T: (key: string) => string;
  write: (filter: LayerFilter | undefined) => void;
  /** Field-switch write channel (present only when the model offers fields). */
  selectField: (field: string) => void;
  formatCount: (n: number) => string;
  formatValue: (n: number) => string;
  surface: DropdownSurface;
  /** Overlay-registry hook (single Escape dispatcher) for the enum popup. */
  overlay: DropdownOverlay;
};

/** One rendered condition body. `dimension` is kept so the panel can decide
 *  between syncing and rebuilding without re-reading the model. */
type FilterBody = {
  root: HTMLElement;
  dimension: FilterDimension;
  /** Repaint the control from the owner's current model. */
  sync: (model: LayerFilterModel) => void;
  destroy: () => void;
};

/** One dimension row: a caption cell and a control cell. The caption is
 *  shared panel vocabulary ("Field", "Range", "Values"), never a raw field
 *  name or component-specific wording — a `range` body pairs one of these
 *  with the read-only field row, an `enum` body mounts its dropdown in the
 *  control cell. */
const buildDimensionRow = (
  label: string,
  ...children: HTMLElement[]
): {
  row: HTMLElement;
  control: HTMLElement;
} => {
  const control = dom.el(
    "div",
    { class: `${PANEL_CLASS.FORM_CONTROL} ${CONST.CLASSES.FILTER_FIELD}` },
    ...children,
  );
  const row = dom.el(
    "div",
    { class: PANEL_CLASS.FORM_ROW },
    dom.el("label", { class: PANEL_CLASS.FORM_LABEL }, label),
    control,
  );
  return { row, control };
};

/** The committed range clamped into the dimension's extent, or the full
 *  extent when no range filter is committed. */
const rangeValueOf = (
  dim: FilterRangeDimension,
  filter: LayerFilter | undefined,
): [number, number] => {
  if (filter?.kind !== FILTER_KIND.ATOM || !filter.range) {
    return [dim.range[0], dim.range[1]];
  }
  return [
    Math.max(dim.range[0], Math.min(dim.range[1], filter.range[0])),
    Math.max(dim.range[0], Math.min(dim.range[1], filter.range[1])),
  ];
};

/** The field row's read-only value: the dimension's field name in the style
 *  panel's read-only box frame — a form control's geometry with no chevron,
 *  focus ring or pointer affordance, so it lands on the same column edge as
 *  the select it sits beside and cannot be mistaken for something editable. */
const readOnlyField = (field: string): HTMLElement =>
  dom.el(
    "div",
    {
      class: [CONST.CLASSES.STYLE_FILL_READONLY, PANEL_CLASS.READONLY]
        .filter(Boolean)
        .join(" "),
      "aria-disabled": "true",
    },
    dom.el("span", { class: CONST.CLASSES.FILTER_FIELD_VALUE }, field),
  );

/** The shared field row: the caption plus either a field picker (a model
 *  offering fields) or the read-only field cell (an owner that does not —
 *  Heatmap, Measure). One row shape for both the range and enum bodies, so
 *  switching between a range and an enum field keeps the same field row and
 *  the bug where an enum body dropped it cannot recur. The control cell
 *  carries a stable data-* identity (`data-filter-field`) so the panel and
 *  tests address the row without class-name reach-around. */
const buildFieldRow = (
  dim: { field: string },
  model: LayerFilterModel,
  deps: FilterBodyDeps,
): { row: HTMLElement; dropdown?: Dropdown } => {
  // A model that offers fields gets a picker (select + shared dropdown, the
  // style panel's field-row recipe); the read-only cell is the fallback for
  // owners that do not (Heatmap, Measure), so their row is byte-identical to
  // today.
  const fields = model.fields ?? null;
  let fieldDropdown: Dropdown | undefined;
  const fieldControl = fields
    ? (() => {
        const select = selectInput({
          ariaLabel: deps.T("filter_field"),
          value: fields.some(f => f.value === dim.field)
            ? dim.field
            : (fields[0]?.value ?? ""),
          options: fields.map(f => ({ value: f.value, label: f.label })),
        });
        // listener-exempt: filter panel field-picker select handler on a panel-owned element
        select.onchange = () => deps.selectField(select.value);
        fieldDropdown = createDropdown({
          nativeSelect: select,
          ariaLabel: deps.T("filter_field"),
          ...deps.surface,
          overlay: deps.overlay,
        });
        return fieldDropdown.element;
      })()
    : readOnlyField(dim.field);
  const { row, control } = buildDimensionRow(deps.T("filter_field"), fieldControl);
  // The stable identity: the field row answers "which field", and the panel /
  // tests must reach it by data-* (not by the FILTER_FIELD class, which a
  // multi-condition tree could reuse).
  control.dataset.filterField = dim.field;
  return { row, dropdown: fieldDropdown };
};

/** Shared dual-thumb range body: the field row (caption + read-only field
 *  name) plus the condition row (caption + slider). Two different questions
 *  are being answered — which field is being filtered, and over what range.
 *  Both captions are shared panel vocabulary, so no two owners can drift
 *  apart. `core` refuses to print the raw field name as a caption. */
const renderRangeBody = (
  dim: FilterRangeDimension,
  model: LayerFilterModel,
  deps: FilterBodyDeps,
): FilterBody => {
  // The shared field row: picker when the model offers fields, read-only
  // cell otherwise. One row shape for both body kinds, so an enum body keeps
  // the field row the range body renders.
  const { row: fieldRow, dropdown: fieldDropdown } = buildFieldRow(dim, model, deps);
  // The condition row uses the same shared "Range" wording on both branches.
  const conditionLabel = deps.T("filter_range");
  const host = dom.el("div", { class: CONST.CLASSES.FILTER_SLIDER });
  // The stable value identity: the slider host answers "over what range".
  host.dataset.filterValue = FILTER_KIND.RANGE;
  const slider = new Slider(host, {
    min: dim.range[0],
    max: dim.range[1],
    step: dim.step,
    value: rangeValueOf(dim, model.filter),
    label: conditionLabel,
    labels: [deps.T("filter_range_min"), deps.T("filter_range_max")],
    // End labels always pin to the control's two edges (the slider's clamp
    // state), so a numeric and a text bound read the same way.
    values: {
      min: deps.formatValue(dim.range[0]),
      max: deps.formatValue(dim.range[1]),
    },
    format: deps.formatValue,
    // Same appearance as the visible-range slider: a limit dot at each rail
    // end, no middle "current value" dot (a filter has no current readout).
    marks: [
      { at: dim.range[0], tone: "limit" },
      { at: dim.range[1], tone: "limit" },
    ],
    // The filter's two end values stay visible at all times (not just during
    // a drag/focus). The shared bubble is portaled to the document body, so
    // opting in adds no panel layout; opacity/zoom-range do not opt in.
    alwaysVisible: true,
    disabled: dim.range[0] === dim.range[1],
    input: value => deps.write(atomOf(dim.field, value as [number, number])),
    change: value => deps.write(atomOf(dim.field, value as [number, number])),
  });
  const rangeRow = dom.el(
    "div",
    { class: PANEL_CLASS.FORM_ROW },
    dom.el("label", { class: PANEL_CLASS.FORM_LABEL }, conditionLabel),
    dom.el("div", { class: PANEL_CLASS.FORM_CONTROL }, host),
  );
  const root = dom.el("div", {}, fieldRow, rangeRow);

  const sync = (next: LayerFilterModel): void => {
    const stored = rangeValueOf(dim, next.filter);
    const current = slider.value;
    if (
      !Array.isArray(current) ||
      current[0] !== stored[0] ||
      current[1] !== stored[1]
    ) {
      slider.setValue(stored, { silent: true });
    }
  };

  return {
    root,
    dimension: dim,
    sync,
    destroy: () => {
      fieldDropdown?.destroy();
      slider.destroy();
    },
  };
};

/** The panel's range atom — the only range shape the body emits. */
const atomOf = (
  field: string,
  range: [number, number],
): {
  kind: typeof FILTER_KIND.ATOM;
  field: string;
  op: typeof FILTER_OP.BETWEEN;
  range: [number, number];
} => ({
  kind: FILTER_KIND.ATOM,
  field,
  op: FILTER_OP.BETWEEN,
  range,
});

/** The committed enum values for this dimension, in the owner's order. */
const enumValuesOf = (
  dim: FilterEnumDimension,
  filter: LayerFilter | undefined,
): readonly string[] =>
  filter?.kind === FILTER_KIND.ENUM && filter.field === dim.field ? filter.values : [];

/** Build the commit for a value set: no selected value means "no filter",
 *  never "hide everything". Values keep the owner's option order so the
 *  serialized filter is stable regardless of click order; values whose option
 *  disappeared from the owner's domain (a type with no measurement right now)
 *  are kept after it, so the filter cannot silently change under the user. */
const enumFilterOf = (
  dim: FilterEnumDimension,
  selected: ReadonlySet<string>,
): LayerFilter | undefined => {
  const values = dim.options
    .map(option => option.value)
    .filter(value => selected.has(value));
  for (const value of selected) {
    if (!values.includes(value)) values.push(value);
  }
  return values.length > 0
    ? { kind: FILTER_KIND.ENUM, field: dim.field, values }
    : undefined;
};

/** Value-set equality: the owner's order is the option order, so a local
 *  toggle must not read as a model change — a repaint while the popup is open
 *  would rebuild the rows and drop focus off the row the user just toggled. */
const sameValues = (a: readonly string[], b: readonly string[]): boolean => {
  if (a.length !== b.length) return false;
  const seen = new Set(a);
  return b.every(value => seen.has(value));
};

/** Enum body: the shared multiple dropdown. The trigger keeps the form-select
 *  chrome every other panel select uses, the popup is the shared menu shell,
 *  and one press toggles one option without closing the list. An empty
 *  selection commits `undefined`, so "nothing selected" always reads as "no
 *  filter" and the kept/total readout stays at 100%. */
const renderEnumBody = (
  dim: FilterEnumDimension,
  model: LayerFilterModel,
  deps: FilterBodyDeps,
): FilterBody => {
  // The enum mode names its condition with the same shared vocabulary the
  // range mode uses for its control, and exposes that name on both the group
  // and the trigger so a screen reader hears the condition, not a bare
  // button.
  // The field row must render in the enum body too: the user just picked this
  // field, and dropping it (the P1: field disappears after selecting an enum
  // field) made the panel look like it lost the "which field" question.
  const { row: fieldRow } = buildFieldRow(dim, model, deps);
  const conditionLabel = deps.T("filter_enum");
  const { row, control } = buildDimensionRow(conditionLabel);
  control.classList.add(CONST.CLASSES.FILTER_ENUM);
  control.dataset.filterValue = FILTER_KIND.ENUM;
  control.setAttribute("role", "group");
  control.setAttribute("aria-label", conditionLabel);

  // Escape ownership stays with the shared dropdown while its list is open:
  // ui/dropdown claims the key on window capture and stops it there, so one
  // press closes the popup and the next one reaches the LAYER_FILTER panel —
  // "popup first, panel second", with the registry as the only panel
  // dispatcher. If this body ever grows a bespoke portal/popup, register it as
  // LAYER_FILTER (or LAYER_PICKER_DROPDOWN) on the per-map overlay registry; never add
  // a document keydown of its own, because the registry's rank table is the
  // single Escape dispatcher.
  const dropdown = createDropdown({
    multiple: true,
    items: dim.options.map(option => ({
      value: option.value,
      label: option.label,
    })),
    values: enumValuesOf(dim, model.filter),
    placeholder: deps.T("filter_enum_any"),
    ariaLabel: conditionLabel,
    // The trigger answers "how many are picked"; the rows carry the check
    // slots and the listbox sets aria-multiselectable.
    selectedLabel: labels =>
      deps.T("filter_enum_count").replace("{n}", String(labels.length)),
    onChange: (_, values) => deps.write(enumFilterOf(dim, new Set(values))),
    ...deps.surface,
    overlay: deps.overlay,
  });
  // The owner declared no options: nothing to select, and an empty popup would
  // read as a broken control.
  dropdown.trigger.disabled = dim.options.length === 0;
  control.appendChild(dropdown.element);

  // A truncated domain is a display-layer policy only: the matching
  // semantics never change, so the hint tells the user the list is partial
  // without implying the hidden values cannot be selected.
  if (dim.truncated) {
    control.appendChild(
      dom.el(
        "div",
        { class: CONST.CLASSES.FILTER_ENUM_HINT },
        deps.T("filter_enum_truncated"),
      ),
    );
  }

  const sync = (next: LayerFilterModel): void => {
    const values = enumValuesOf(dim, next.filter);
    // Our own write lands here too, so only a real model change repaints.
    if (!sameValues(dropdown.getValues(), values)) dropdown.setValues(values);
  };

  // The field row precedes the condition row: the panel answers "which field"
  // first, then "what values". The root wraps both so the body owns them.
  const root = dom.el("div", {}, fieldRow, row);

  return {
    root,
    dimension: dim,
    sync,
    destroy: () => dropdown.destroy(),
  };
};

/** Dispatch a body for one dimension. */
const renderBody = (
  dimension: FilterDimension,
  model: LayerFilterModel,
  deps: FilterBodyDeps,
): FilterBody =>
  dimension.kind === FILTER_KIND.RANGE
    ? renderRangeBody(dimension, model, deps)
    : renderEnumBody(dimension, model, deps);

/** A stable signature of a dimension's rendered shape (kind, field, label and
 *  the kind's own payload). Two dimensions with the same key can share one
 *  mounted body; any difference needs a rebuild, not a readout refresh. */
const dimensionShapeKey = (dimension: FilterDimension): string =>
  JSON.stringify(dimension);

/** ── Multi-condition tree (v1 flat) ─────────────────────────────
 *  The panel may render several condition rows from one filter tree.
 *  v1 is a flat list: the top-level `and`/`or` connector applies to all
 *  leaves, and a nested group (deferred v2 grouping; the AST already
 *  supports it) is flattened on read so a legacy nested tree still renders
 *  as its leaves rather than disappearing.
 *
 *  AST write rules (stated once here, pinned by the dead-man tests):
 *  0 leaves -> undefined (no filter), 1 leaf -> the bare leaf (no wrapper),
 *  N>=2 -> { kind: and|or, children }.
 */

type FilterLeaf = Extract<
  LayerFilter,
  { kind: typeof FILTER_KIND.ATOM | typeof FILTER_KIND.ENUM }
>;
type ConnectorKind = "and" | "or";

/** The top-level connector of a committed tree, defaulting to AND. */
const connectorOf = (filter: LayerFilter): ConnectorKind =>
  filter?.kind === "or" ? "or" : "and";

/** The leaf expressions of a committed tree in display order. */
const leafAtoms = (filter: LayerFilter): FilterLeaf[] => {
  if (!filter) return [];
  if (filter.kind === "and" || filter.kind === "or") {
    const out: FilterLeaf[] = [];
    for (const child of filter.children) out.push(...leafAtoms(child));
    return out;
  }
  return [filter];
};

/** The dimension a leaf edits: its own field's dimension when the owner
 *  offers it, else the first dimension (a stale persisted field). */
const dimensionOfLeaf = (
  leaf: FilterLeaf,
  model: LayerFilterModel,
): FilterDimension =>
  model.dimensions.find(d => d.field === leaf.field) ?? model.dimensions[0];

/** The default condition for a dimension: full extent for a range, the
 *  first option for an enum. */
const defaultLeafFor = (dim: FilterDimension): FilterLeaf =>
  dim.kind === FILTER_KIND.RANGE
    ? {
        kind: FILTER_KIND.ATOM,
        field: dim.field,
        op: FILTER_OP.BETWEEN,
        range: [dim.range[0], dim.range[1]],
      }
    : {
        kind: FILTER_KIND.ENUM,
        field: dim.field,
        // Nothing selected reads as "all", matching the single-body panel.
        values: [],
      };

/** Write a leaf set back through the AST rules above. */
const writeLeaves = (
  deps: FilterBodyDeps,
  kind: ConnectorKind,
  leaves: FilterLeaf[],
): void => {
  if (leaves.length === 0) deps.write(undefined);
  else if (leaves.length === 1) deps.write(leaves[0]);
  else deps.write({ kind, children: leaves });
};

/** A stable signature of the tree's shape: the dimension set, the connector
 *  kind and each leaf's field + count. Values are excluded so a slider drag
 *  syncs instead of rebuilding (a rebuild would drop focus mid-drag). */
const conditionTreeShapeKey = (model: LayerFilterModel): string => {
  const leaves = leafAtoms(model.filter);
  return JSON.stringify({
    dims: model.dimensions.map(dimensionShapeKey),
    kind: connectorOf(model.filter),
    fields: leaves.map(l => l.field),
    count: leaves.length,
  });
};

/** The connector row between two conditions: a two-state AND/OR toggle with
 *  aria-pressed on the active side (the shared two-state pattern, no new UI
 *  primitive). Clicking the inactive side flips the whole tree. */
const buildConnector = (
  deps: FilterBodyDeps,
  kind: ConnectorKind,
  onToggle: () => void,
): HTMLElement => {
  const option = (val: ConnectorKind): HTMLButtonElement => {
    const b = dom.el(
      "button",
      {
        type: "button",
        class: CONST.CLASSES.FILTER_CONNECTOR,
        "aria-pressed": String(kind === val),
      },
      deps.T(val === "and" ? "filter_connector_and" : "filter_connector_or"),
    ) as HTMLButtonElement;
    b.onclick = () => {
      if (kind !== val) onToggle();
    };
    return b;
  };
  return dom.el(
    "div",
    { class: CONST.CLASSES.FILTER_CONNECTOR_ROW },
    option("and"),
    option("or"),
  );
};

/** One condition row: the dimension body plus its remove affordance. */
const buildConditionRow = (
  bodyRoot: HTMLElement,
  removeLabel: string,
  onRemove: () => void,
): HTMLElement => {
  const remove = dom.el(
    "button",
    {
      type: "button",
      class: CONST.CLASSES.FILTER_CONDITION_REMOVE,
      "aria-label": removeLabel,
    },
    "×",
  ) as HTMLButtonElement;
  remove.onclick = onRemove;
  return dom.el(
    "div",
    { class: CONST.CLASSES.FILTER_CONDITION },
    bodyRoot,
    remove,
  );
};

/** The multi-condition tree body. The panel mounts it instead of a single
 *  renderBody; each leaf is one condition row (reusing renderBody), the
 *  connector sits between rows, and an empty tree renders the no-conditions
 *  placeholder plus an add button. */
const renderConditionTree = (
  model: LayerFilterModel,
  deps: FilterBodyDeps,
): FilterBody => {
  let leaves = leafAtoms(model.filter);
  let kind = connectorOf(model.filter);
  const subs: FilterBody[] = [];
  const root = dom.el("div", {});

  /** Replace the leaf set and write it back through the AST rules. */
  const commit = (next: FilterLeaf[]): void => {
    leaves = next;
    writeLeaves(deps, kind, next);
  };

  const rebuild = (): void => {
    subs.forEach(s => s.destroy());
    subs.length = 0;
    root.replaceChildren();
    if (leaves.length === 0) {
      root.append(
        dom.el(
          "div",
          { class: CONST.CLASSES.FILTER_NO_CONDITIONS },
          deps.T("filter_no_conditions"),
        ),
      );
    } else {
      leaves.forEach((leaf, i) => {
        if (i > 0) {
          root.append(
            buildConnector(deps, kind, () => {
              kind = kind === "and" ? "or" : "and";
              writeLeaves(deps, kind, leaves);
            }),
          );
        }
        const dim = dimensionOfLeaf(leaf, model);
        // Each condition edits its own leaf: the sub-body's write and
        // field-switch channels rewrite the whole tree through this wrapper
        // (the leaf set is shared so a later write sees the latest leaves).
        const subDeps: FilterBodyDeps = {
          ...deps,
          write: next => {
            if (next === undefined) {
              commit(leaves.filter((_, j) => j !== i));
            } else if (next.kind === "and" || next.kind === "or") {
              // A leaf body never writes a tree; guard the shared channel.
              return;
            } else {
              const arr = leaves.slice();
              arr[i] = next;
              commit(arr);
            }
          },
          selectField: field => {
            // One condition: keep the single-body semantics (the owner clears
            // and the panel rebuilds on the chosen field).
            if (leaves.length === 1) {
              deps.selectField(field);
              return;
            }
            const d = model.dimensions.find(dd => dd.field === field);
            if (!d) return;
            const arr = leaves.slice();
            arr[i] = defaultLeafFor(d);
            commit(arr);
          },
        };
        const sub = renderBody(dim, { ...model, filter: leaf }, subDeps);
        subs.push(sub);
        root.append(
          buildConditionRow(
            sub.root,
            deps.T("filter_condition_remove"),
            () => commit(leaves.filter((_, j) => j !== i)),
          ),
        );
      });
    }
    const add = panelButton({
      label: deps.T("filter_add_condition"),
      className: CONST.CLASSES.FILTER_ADD,
    });
    add.onclick = () => commit([...leaves, defaultLeafFor(model.dimensions[0])]);
    // Not a buttonRow: the panel's footer owns the only .foliplus-btn-row action.
    root.append(add);
  };

  const sync = (next: LayerFilterModel): void => {
    const nl = leafAtoms(next.filter);
    subs.forEach((sub, i) => sub.sync({ ...next, filter: nl[i] }));
  };

  rebuild();
  return {
    root,
    dimension: model.dimensions[0],
    sync,
    destroy: () => subs.forEach(s => s.destroy()),
  };
};
export { conditionTreeShapeKey, defaultLeafFor, renderConditionTree };

export type { FilterBody, FilterBodyDeps };
