// ScaleControl constants — CSS class names for the scale shell.
/** This component's identity tokens: the owner namespace is the capability
 *  authority. */
const IDENTITY = { namespace: "foliplus.scale" } as const;

const CLASSES = {
  /** The zoom readout label inside the scale control. */
  ZOOM_LABEL: "foliplus-scale-zoom-label",
} as const;

export { CLASSES, IDENTITY };
