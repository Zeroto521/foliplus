// LocateControl constants — CSS class names for the locate shell.
/** This component's identity tokens: the owner namespace is the capability
 *  authority. */
const IDENTITY = { namespace: "foliplus.locate" } as const;

const CLASSES = {
  /** The locate control button (the TOOL_BTN shell composite). */
  LOCATE_BTN: "foliplus-locate-btn",
  /** The button's transient locating state (spinner while geolocation resolves). */
  LOADING: "loading",
} as const;

export { CLASSES, IDENTITY };
