// control/LocateControl/const — LocateControl CSS class names
// LocateControl constants — CSS class names for the locate shell.
import { identityOf } from "#core/lifecycle/index.js";
import { STATE } from "#ui/index.js";

/** This component's identity tokens: the owner namespace is the capability
 *  authority. */
const IDENTITY = identityOf("locate");

const CLASSES = {
  /** The locate control button (the TOOL_BTN shell composite). */
  LOCATE_BTN: "foliplus-locate-btn",
  /** The button's transient locating state (spinner while geolocation resolves). */
  LOCATING: STATE.LOCATING,
} as const;

export { CLASSES, IDENTITY };
