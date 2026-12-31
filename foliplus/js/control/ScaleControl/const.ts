// control/ScaleControl/const — ScaleControl CSS class names
// ScaleControl constants — CSS class names for the scale shell.
import { identityOf } from "#core/lifecycle/index.js";

/** This component's identity tokens: the owner namespace is the capability
 *  authority. */
const IDENTITY = identityOf("scale");

const CLASSES = {
  /** The zoom readout label inside the scale control. */
  ZOOM_LABEL: "foliplus-scale-zoom-label",
} as const;

type ScaleControlClass = (typeof CLASSES)[keyof typeof CLASSES];

export { CLASSES, IDENTITY };
export type { ScaleControlClass };
