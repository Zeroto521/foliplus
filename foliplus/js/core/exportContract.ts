// core/exportContract — the cross-control export-marker attribute and its closed values.
//
// A control that puts internal UI inside a layer pane marks it so the exporter
// can drop it (exclude) or paint it as text (label). Both the attribute name and
// its value set are protocol values shared by controls, core helpers and the
// Python documentation; one owner keeps every writer and selector in step.
const EXPORT_ATTR = "data-foliplus-export";

const EXPORT_VALUE = {
  EXCLUDE: "exclude",
  LABEL: "label",
} as const;

type ExportValue = (typeof EXPORT_VALUE)[keyof typeof EXPORT_VALUE];

const EXPORT_LABEL_SELECTOR = `[${EXPORT_ATTR}='${EXPORT_VALUE.LABEL}']`;
const EXPORT_EXCLUDE_SELECTOR = `[${EXPORT_ATTR}="${EXPORT_VALUE.EXCLUDE}"]`;

export { EXPORT_ATTR, EXPORT_EXCLUDE_SELECTOR, EXPORT_LABEL_SELECTOR, EXPORT_VALUE };
export type { ExportValue };
