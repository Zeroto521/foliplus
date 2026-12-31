// control/LayerControl/declared/face — the icon / marker face declarations: one
// normalisation point for their sub-keys.
//
// A face is the part of an icon / marker declaration the panel exposes: the icon
// glyph / color / alpha and the marker chassis alpha. Their sub-key vocabulary
// (glyph / color / colorOpacity) is normalized by a single spelling map before
// the per-key validators run, so both faces and both consumers agree on
// canonical camelCase keys and an unknown sub-key warns instead of passing
// silently.
//
// One canonical per stack, two wire spellings on the JS side: the author writes
// the raw Python dict (snake `color_opacity`), which is what the live Python
// object carries and what the Python declaration side normalizes to. But folium's
// HTML serialization (`tojavascript`) writes the wire form this reader sees, and
// the wire spelling is VERSION-DEPENDENT: 0.16+ recursively camelizes every dict
// key (nested included) to `colorOpacity`, while 0.15.x keeps the nested keys
// snake (`color_opacity`). So the JS reader accepts BOTH — the camel canonical
// first, then the snake wire form — and normalizes both to the internal camel
// `colorOpacity`; the Python side reads the author's live dict and accepts the
// single snake spelling. The cross-stack contract is the snake → camel mapping
// folium makes, with the JS side additionally tolerating the older snake wire.
// A hand-built namespace that spells the compound sub-key camel `colorOpacity`
// or snake `color_opacity` is accepted; only an unknown sub-key warns. This
// module is the JS half of that table (the Python half is
// foliplus/_declaration/face.py).
//
// The read/cache/warn-once skeleton lives in {@link readDeclaredKey}; this
// module owns the face parses and their readers. Public API names are unchanged
// (readDeclaredIcon / readDeclaredMarker / readDeclaredIconColorOpacity /
// readDeclaredMarkerColorOpacity).
import { DECLARED_KEY } from "./const.js";
import type { DeclaredKey } from "./const.js";
import { type RejectFn, readDeclaredKey } from "./key.js";
import { trimDeclaredString } from "./trim.js";
import { isHexColor, normalizeHexColor } from "#platform/color.js";
import { asObject } from "#platform/object.js";

/** The declared icon face after normalisation (canonical camelCase keys, only
 *  the sub-keys the author actually declared). */
type DeclaredIconFace = {
  glyph?: string;
  color?: string;
  colorOpacity?: number;
};

/** The declared marker face after normalisation (the chassis alpha only). */
type DeclaredMarkerFace = { colorOpacity?: number };

/** One sub-key of a face declaration: the canonical camelCase name it
 *  normalizes to, the wire spellings that resolve to it (canonical first — the
 *  camel canonical, plus the snake form old folium writes, so both wire shapes
 *  reach the same canonical key across folium versions), and the validator that
 *  turns the raw value into the canonical value or a rejection message. */
type FaceKeySpec = {
  readonly spellings: readonly string[];
  readonly validate: (raw: unknown) => FaceKeyRead;
};

type FaceKeyRead =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly invalid: string };

/** The sub-keys the `icon` face recognises. One map, one vocabulary: a key not
 *  listed here is an unknown sub-key and warns (P1-2), and the spellings list is
 *  the ONLY place a wire spelling is translated (the camel canonical plus the
 *  snake form old folium writes). */
const ICON_FACE_KEYS: Readonly<Record<string, FaceKeySpec>> = {
  glyph: {
    spellings: ["glyph"],
    validate: raw => {
      // Trim before the shape check and store the trimmed value: Python's
      // normaliser strips the author's string first, so " star " is the same
      // declared glyph there. Storing the raw padded string here would make
      // the glyph lookup miss a name the declaration guide calls accepted.
      const glyph = typeof raw === "string" ? trimDeclaredString(raw) : null;
      return glyph !== null && glyph !== ""
        ? { ok: true, value: glyph }
        : {
            ok: false,
            invalid: `an empty or non-string icon glyph ${JSON.stringify(raw)} (expected a non-empty string)`,
          };
    },
  },
  color: {
    spellings: ["color"],
    validate: raw => {
      // Trim before the shape check: Python's _declared_hex strips the string
      // before its hex regex, so a padded "#ff0000" is accepted there. Both
      // sides must accept the same spelling and store the same expanded
      // lowercase hex, or one stack paints a color the other rejects.
      const color = typeof raw === "string" ? trimDeclaredString(raw) : raw;
      return typeof color === "string" && isHexColor(color)
        ? { ok: true, value: normalizeHexColor(color).toLowerCase() }
        : {
            ok: false,
            invalid: `a non-hex icon color ${JSON.stringify(raw)} (expected a CSS hex such as "#ff0000")`,
          };
    },
  },
  colorOpacity: {
    spellings: ["colorOpacity", "color_opacity"],
    validate: raw =>
      typeof raw === "number" && Number.isInteger(raw) && raw >= 0 && raw <= 100
        ? { ok: true, value: raw }
        : {
            ok: false,
            invalid: `a non-integer or out-of-range colorOpacity ${JSON.stringify(raw)} (expected a whole number from 0 to 100)`,
          },
  },
};

/** The sub-keys the `marker` face recognises. The marker chassis carries the
 *  alpha only; the glyph and the chassis color are the icon face's and the
 *  marker_color declaration's business (they warn here as unknown sub-keys). */
const MARKER_FACE_KEYS: Readonly<Record<string, FaceKeySpec>> = {
  colorOpacity: ICON_FACE_KEYS.colorOpacity,
};

/** One line naming the layer a face warning is about. The reader only knows
 *  the registry id — the author-facing layer name is a Python-side fact — so
 *  the id is the locator the panel and the console share. */
const warningTarget = (layerId: string | undefined): string =>
  `on layer "${layerId ?? "<unregistered>"}"`;

/** Normalize one declared face's sub-keys and validate their values.
 *
 *  This is the single convergence point for a face's spelling vocabulary: the
 *  caller supplies the accepted keys and gets canonical camelCase names back,
 *  so no reader writes its own if-chain and both faces (icon, marker) agree on
 *  exactly one output spelling. Each accepted
 *  spelling maps to one canonical key; the FIRST occurrence decides — a
 *  duplicate always warns and is dropped, even when the first value was
 *  unusable (the Python normaliser marks the canonical key seen before it
 *  validates, and this reader follows the same one-way rule, so the two stacks
 *  never disagree on which spelling won); an unknown sub-key warns and is
 *  dropped without touching its siblings; a malformed value is rejected alone.
 *  Every warning names the layer id, so a console line locates the authoring
 *  layer the same way the Python warning names it. */
const normalizeFaceKeys = (
  face: Record<string, unknown>,
  spec: Readonly<Record<string, FaceKeySpec>>,
  faceName: string,
  layerId: string | undefined,
  reject: RejectFn,
): { values: Record<string, unknown>; invalid: string[] } => {
  const values: Record<string, unknown> = {};
  const invalid: string[] = [];
  const canonicalOf = new Map<string, string>();
  const accepted: string[] = [];
  for (const [canonical, keySpec] of Object.entries(spec)) {
    for (const spelling of keySpec.spellings) {
      canonicalOf.set(spelling, canonical);
      accepted.push(spelling);
    }
  }
  const target = warningTarget(layerId);
  const rejectOne = (scope: string, message: string): void => {
    reject(`face.${scope}`, message);
    invalid.push(message);
  };
  const seen = new Set<string>();
  for (const [key, raw] of Object.entries(face)) {
    const canonical = canonicalOf.get(key);
    if (canonical === undefined) {
      rejectOne(
        key,
        `declared ${faceName}: ignoring unknown sub-key "${key}" ${target} (accepted: ${accepted.join(", ")})`,
      );
      continue;
    }
    if (seen.has(canonical)) {
      rejectOne(
        key,
        `declared ${faceName}: ignoring duplicate sub-key "${key}" ${target} (the canonical key "${canonical}" is already declared; the first spelling wins)`,
      );
      continue;
    }
    seen.add(canonical);
    const read = spec[canonical].validate(raw);
    if (read.ok) {
      values[canonical] = read.value;
    } else {
      rejectOne(canonical, `declared ${faceName}: ignoring ${read.invalid} ${target}`);
    }
  }
  return { values, invalid };
};

/** Parse the raw `icon` face declaration into its normalized default.
 *
 *  A non-mapping face is rejected with a shape warning — the one shape case the
 *  Python collection gate also reports, and the JS side keeps the two in step
 *  rather than trusting a silent read. An empty (or fully rejected) face reads
 *  as "not declared" so the panel keeps its author-derived default. */
const parseIconFace = (
  raw: unknown,
  layerId: string | undefined,
  reject: RejectFn,
): { declared?: DeclaredIconFace; invalid: string[] } => {
  if (raw === undefined || raw === null) return { invalid: [] };
  const face = asObject(raw);
  if (face === null) {
    const message = `declared icon: ignoring a non-mapping icon face ${JSON.stringify(raw)} ${warningTarget(layerId)} (expected an object with glyph / color / colorOpacity)`;
    reject("shape", message);
    return { invalid: [message] };
  }
  const { values, invalid } = normalizeFaceKeys(
    face,
    ICON_FACE_KEYS,
    DECLARED_KEY.ICON satisfies DeclaredKey,
    layerId,
    reject,
  );
  return Object.keys(values).length === 0
    ? { invalid }
    : { declared: values as DeclaredIconFace, invalid };
};

/** Parse the raw `marker` face declaration (chassis alpha only). Mirrors the
 *  icon face: one normalisation point, one canonical output. */
const parseMarkerFace = (
  raw: unknown,
  layerId: string | undefined,
  reject: RejectFn,
): { declared?: DeclaredMarkerFace; invalid: string[] } => {
  if (raw === undefined || raw === null) return { invalid: [] };
  const face = asObject(raw);
  if (face === null) {
    const message = `declared marker: ignoring a non-mapping marker face ${JSON.stringify(raw)} ${warningTarget(layerId)} (expected an object with colorOpacity)`;
    reject("shape", message);
    return { invalid: [message] };
  }
  const { values, invalid } = normalizeFaceKeys(
    face,
    MARKER_FACE_KEYS,
    DECLARED_KEY.MARKER,
    layerId,
    reject,
  );
  return Object.keys(values).length === 0
    ? { invalid }
    : { declared: values as DeclaredMarkerFace, invalid };
};

/** Read (and cache) the icon face the panel's glyph / color / alpha
 *  dimensions default to (`foliplus={"icon": {"glyph": "star", "color":
 *  "#ff0000", "colorOpacity": 60}}` — the wire form folium 0.16+ writes; the
 *  author spells the compound sub-key snake `color_opacity` in Python, and old
 *  folium keeps that snake spelling in the wire).
 *
 *  The face is a read-time default, not a paint instruction: it feeds the
 *  panel row and every re-derivation, so a glyph/color write carries it and
 *  Reset returns to it. The compound sub-key has two wire spellings (the camel
 *  ``colorOpacity`` newer folium writes and the snake ``color_opacity`` older
 *  folium writes), both normalized to the canonical camel key here; neither is
 *  rejected, because the wire shape depends on the folium version. An unknown
 *  sub-key warns once and is dropped (P1-2) so a typo cannot pass silently on
 *  the JS side. */
const readDeclaredIcon = (
  layer: unknown,
  layerId?: string,
  warn?: (message: string) => void,
): { declared?: DeclaredIconFace; invalid: string[] } =>
  typeof layer === "object" && layer !== null
    ? readDeclaredKey<DeclaredIconFace, string>(
        layer,
        layerId,
        DECLARED_KEY.ICON,
        parseIconFace,
        warn,
      )
    : { invalid: [] };

/** Read (and cache) the marker face (chassis alpha only). Mirrors
 *  {@link readDeclaredIcon} — same normalisation point, same warn-once scope. */
const readDeclaredMarker = (
  layer: unknown,
  layerId?: string,
  warn?: (message: string) => void,
): { declared?: DeclaredMarkerFace; invalid: string[] } =>
  typeof layer === "object" && layer !== null
    ? readDeclaredKey<DeclaredMarkerFace, string>(
        layer,
        layerId,
        DECLARED_KEY.MARKER,
        parseMarkerFace,
        warn,
      )
    : { invalid: [] };

/** Read (and cache) the icon glyph alpha declared on one layer
 *  (`foliplus={"icon": {"colorOpacity": 60}}` — the wire form folium 0.16+
 *  writes; the author spells it `color_opacity` in Python, and old folium keeps
 *  that snake spelling in the wire), 0-100 integer percent.
 *
 *  A thin projection of {@link readDeclaredIcon}: the face reader owns the
 *  normalisation, this facade keeps the narrow alpha-only shape its callers
 *  (the controller snapshot and the row default) already consume. */
const readDeclaredIconColorOpacity = (
  layer: unknown,
  layerId?: string,
  warn?: (message: string) => void,
): { declared?: number; invalid: string[] } => {
  const read = readDeclaredIcon(layer, layerId, warn);
  return read.declared?.colorOpacity === undefined
    ? { invalid: read.invalid }
    : { declared: read.declared.colorOpacity, invalid: read.invalid };
};

/** Read (and cache) the marker chassis alpha declared on one layer. Mirrors
 *  {@link readDeclaredIconColorOpacity}. */
const readDeclaredMarkerColorOpacity = (
  layer: unknown,
  layerId?: string,
  warn?: (message: string) => void,
): { declared?: number; invalid: string[] } => {
  const read = readDeclaredMarker(layer, layerId, warn);
  return read.declared?.colorOpacity === undefined
    ? { invalid: read.invalid }
    : { declared: read.declared.colorOpacity, invalid: read.invalid };
};

export {
  readDeclaredIcon,
  readDeclaredIconColorOpacity,
  readDeclaredMarkerColorOpacity,
};
export type { DeclaredIconFace };
