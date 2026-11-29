// core/leaflet/deliconClassName — delete-icon class vocabulary.
//
// The token is written/read inside delicon.ts (a scanner-blind module), so it
// lives in a *ClassName.ts owner file that class-owner --include-core can see.
const DEL_ICON_CLASS = "foliplus-del-icon";
/** Transient visibility state written on the delete-icon span. */
const DEL_ICON_VISIBLE = "visible";

export { DEL_ICON_CLASS, DEL_ICON_VISIBLE };
