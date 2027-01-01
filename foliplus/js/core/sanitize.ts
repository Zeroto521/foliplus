// core/sanitize — SVG sanitisation: the single gate for every HTML sink that accepts SVG
// strings from a caller other than this bundle's own icon tables.
//
// Two sinks need it: LayerControl's type-icon column (opts.iconSvg from
// LayerApi.registerLayer / createLayers), and HintManager's registered hint
// icons. The two trust domains are disjoint (third-party API options, locale
// JSON), so the gate has to be an allowlist rather than a per-caller
// escape hatch.

const XHTML_NS = "http://www.w3.org/1999/xhtml";

/** Presentation attributes that cannot reach code execution or leave the
 *  SVG subtree. `href` is handled separately — only same-document `#fragment`
 *  refs (`<use>`) are allowed, anything else is dropped. */
/** Stored lowercased. `Set` is case-sensitive, so `viewBox` must be keyed as
 *  `viewbox` or `viewBox`/`viewbox` inputs would be rejected — but the
 *  serialised attribute name is never rewritten, so `viewBox` is preserved
 *  verbatim in the output. */
const ALLOWED_ATTRS = new Set(
  [
    "class",
    "color-interpolation",
    "cx",
    "cy",
    "d",
    "fill",
    "fill-opacity",
    "font-family",
    "font-size",
    "font-weight",
    "height",
    "opacity",
    "points",
    "r",
    "rx",
    "ry",
    "shape-rendering",
    "stroke",
    "stroke-dasharray",
    "stroke-linecap",
    "stroke-linejoin",
    "stroke-opacity",
    "stroke-width",
    "text-anchor",
    "transform",
    "viewBox",
    "width",
    "x",
    "x1",
    "x2",
    "y",
    "y1",
    "y2",
    "aria-label",
    "role",
  ].map(a => a.toLowerCase()),
);

/** Namespace declarations are metadata, not content, so they never join
 *  `ALLOWED_ATTRS`. This set exists only to make the drop explicit: isUrlValue
 *  treats any real namespace URI (e.g. `http://www.w3.org/…`) as a URL, so
 *  isAllowedAttr rejects these declarations and they are removed like any other
 *  disallowed attribute. A root `<svg xmlns=…>` still survives — not by a rule
 *  here, but because the SVG parser normalizes it to the element's default
 *  namespace and the serialiser re-emits it (see sanitize.test.ts round-trip
 *  case). What makes `<script>`/`<foreignObject>` inert is the tag blacklist
 *  below, not the namespace. */
const XMLNS_ATTRS = new Set(["xmlns", "xmlns:xlink"]);

/** Elements inside an SVG that can execute code or escape the SVG subtree.
 *  Parsing as `image/svg+xml` keeps them inert but still serialised, so they
 *  are dropped here rather than left for the downstream innerHTML sink.
 *
 *  Stored lowercased — the comparison at the call site lowercases the parsed
 *  `tagName`, which for `image/svg+xml` is the element's case-preserving
 *  serialised name (`foreignObject` → `foreignobject`), not the source casing.
 *  Uppercase entries here would never match and the tag rule would silently
 *  become dead code. */
const FORBIDDEN_TAGS = new Set(
  ["script", "foreignObject", "iframe", "object", "embed", "use"].map(t =>
    t.toLowerCase(),
  ),
);

/** A `<style>` inside an SVG must be pure CSS rules that cannot fetch.
 *
 *  A rule block may still reach the network through CSS: `url(…)` and
 *  `image-set(…)` load resources, `@import`/`@font-face` load stylesheets and
 *  fonts, and `expression(…)` executes in legacy engines. The gate therefore
 *  allows only a block of rules whose every function call is in
 *  STYLE_SAFE_FUNCTIONS; `url()` is never safe here, not even a local
 *  `url(#g)` (the allowlist keeps no `id`, so the reference would dangle).
 *  Repository icons legitimately use `fill:var(--…)`, so var() must survive. */
const STYLE_RULE_RE = /^[\s\S]*\{[\s\S]*\}$/;
/** An at-rule can fetch, and a backslash enables the CSS escapes that would
 *  hide a function name; an icon rule needs neither. */
const STYLE_BAD_RE = /[@\\<>]|javascript:/i;
/** The only functions an icon's style block may call: color construction and
 *  arithmetic. Anything else (url, image-set, expression, …) is rejected. */
const STYLE_SAFE_FUNCTIONS = new Set([
  "calc",
  "clamp",
  "hsl",
  "hsla",
  "max",
  "min",
  "rgb",
  "rgba",
  "var",
]);
const STYLE_FN_RE = /([a-z-]+)\s*\(/gi;

/** Whether a style element's text is a rule block with no fetch channel. */
const styleIsSafe = (text: string): boolean =>
  STYLE_RULE_RE.test(text) &&
  !STYLE_BAD_RE.test(text) &&
  [...text.matchAll(STYLE_FN_RE)].every(m =>
    STYLE_SAFE_FUNCTIONS.has(m[1].toLowerCase()),
  );

/** Decode CSS backslash escapes so a value is judged the way the browser reads
 *  it: `url(\#g)` is `url(#g)` and `h\74 tp:` is `http:`. Escapes are the one
 *  syntax layer between the raw attribute text and the URL the consumer sees,
 *  so skipping them would hide a scheme or a local reference from the checks
 *  below. Invalid code points become U+FFFD (the CSS replacement rule). */
/** Decode one hex-escape match (`\<hex>` plus the whitespace CSS consumes
 *  after it). NUL, surrogates and out-of-range code points become U+FFFD, the
 *  CSS rule for an escape that names no character. */
const decodeHexEscape = (matched: string): string => {
  const cp = parseInt(matched.slice(1).trimEnd(), 16);
  return cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff)
    ? String.fromCodePoint(cp)
    : "\uFFFD";
};

/** Decode CSS backslash escapes in two passes.
 *
 *  Pass 1 decodes hex escapes (`\41` → `A`); pass 2 removes the remaining
 *  single-character escapes (`\#` → `#`, `\"` → `"`). The second pass also
 *  removes a backslash that pass 1 itself produced: a hex escape such as
 *  `\5c` decodes to a literal backslash, which pass 2 then drops. That is a
 *  deliberate over-decode — the safe direction for a sanitizer is to reject
 *  more than the browser accepts, not less — and it is why `\5c\41` ends up
 *  `A` here while a browser (which decodes escapes once) reads `\A`. */
const unescapeCss = (value: string): string =>
  value
    .replace(/\\([0-9a-fA-F]{1,6})[ \n\r\t\f]?/g, decodeHexEscape)
    .replace(/\\([^\n\r\f])/g, "$1");

/** An attribute value carrying a URL: a `url(…)` wrapper, a bare scheme
 *  (`fill="http://…"`, `data:`), or a protocol-relative ref.
 *
 *  Deliberately narrow. Anything with a colon that is NOT a URL must keep
 *  working — `fill="none"`, `stroke="currentColor"`, `fill="#fff"`, `var()`.
 *  Those have colons because the CSS value grammar is not a URL, not because
 *  they fetch. A `url(#id)` local paint reference counts as a URL too: the
 *  allowlist keeps no `id`, so it can only dangle (or resolve against an
 *  unrelated page element), and gradients/defs are not supported. */
const isUrlValue = (v: string): boolean => {
  // Judge the value as the browser will read it: CSS escapes are decoded
  // before the value is used, so `url(\#g)` is `url(#g)` and `h\74 tp:` is
  // `http:`. A malformed escape leaves a backslash behind; treat it as unsafe.
  const s = unescapeCss(v).trim().toLowerCase();
  if (s.includes("\\")) return true;
  if (s.startsWith("url(")) {
    const inner = s
      .slice(4, s.length - 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    return isUrlRef(inner) || inner.startsWith("#");
  }
  return isUrlRef(s);
};

const isUrlRef = (v: string): boolean =>
  v.startsWith("//") || v.startsWith("data:") || /^(?!#)[a-z][a-z0-9+.-]*:/.test(v);

/** Keep only the first SVG in `html`, with active content stripped.
 *  Returns "" when the fragment holds no SVG or no SVG content worth keeping.
 *
 *  Parsing must be `image/svg+xml`, not `text/html`: the SVG namespace is
 *  what makes `<foreignObject>`/HTML breakout inert, and it keeps attribute
 *  case intact. A `text/html` parse silently moves SVG markup into the HTML
 *  namespace, which both defeats the namespace check and normalizes
 *  `viewBox` to `viewbox`. */
const parseSvg = (html: string): string => {
  if (!html) return "";

  const doc = new DOMParser().parseFromString(html, "image/svg+xml");
  const svg = doc.documentElement;
  if (!svg?.nodeName || svg.nodeName !== "svg") return "";
  // A well-formed SVG document has exactly one root. Extra roots make the
  // parser error out (jsdom yields a `parsererror` element, which the
  // namespace check above rejects) — report that as "no icon" rather than
  // trying to salvage a tree the parser refused to build.
  if (doc.childNodes.length > 1) return "";
  if (!svg.hasChildNodes()) return "";

  // The root svg's own attributes count — `parseFromString` puts them on the
  // documentElement, which the child walk below never visits.
  stripAttrs(svg);
  sanitizeSubtree(svg);
  return svg.hasChildNodes() ? svg.outerHTML : "";
};

const stripAttrs = (el: Element): void => {
  for (const attr of [...el.attributes]) {
    if (
      !isAllowedAttr(attr.name, attr.value, XMLNS_ATTRS.has(attr.name.toLowerCase()))
    ) {
      el.removeAttribute(attr.name);
    }
  }
};

/** Walk a subtree, dropping non-SVG elements, forbidden tags, and
 *  non-allowlisted attributes. */
const sanitizeSubtree = (node: Element): void => {
  for (const el of [...node.children]) {
    const lower = el.tagName.toLowerCase();
    if (el.namespaceURI === XHTML_NS || FORBIDDEN_TAGS.has(lower)) {
      el.remove();
      continue;
    }
    if (lower === "style") {
      // A <style> is a text container: attributes and element children are not
      // CSS. They are active content, though (<style onload>, <style><image
      // onerror>, <style><animate onbegin>), so strip both before judging the
      // text that remains. Only then is textContent the whole content.
      stripAttrs(el);
      for (const child of [...el.children]) child.remove();
      // For an element node textContent is always a string (null is only
      // Document / DocumentType), so there is no null case to branch on.
      if (!styleIsSafe(el.textContent as string)) el.remove();
      continue;
    }
    stripAttrs(el);
    sanitizeSubtree(el);
  }
};

const isAllowedAttr = (
  name: string,
  value: string,
  isNamespaceDecl = false,
): boolean => {
  const lower = name.toLowerCase();
  if (lower.startsWith("on")) return false;
  // A namespace declaration is metadata, not content. Keeping it is a
  // no-op for safety — script inertness comes from the tag blacklist — and a
  // no-op for behavior: without it the browser still puts the children back
  // in the SVG namespace and `class="foliplus-spin"` still matches. It is kept
  // only so an incoming declaration survives verbatim. No scheme.
  if (isNamespaceDecl) return !isUrlValue(value);
  if (lower === "href") {
    // Only a same-document fragment — `#dot`, never a scheme or `#//evil`.
    const v = value.trim();
    return v.startsWith("#") && v.length > 1 && !v.slice(1).includes("//");
  }
  if (!ALLOWED_ATTRS.has(lower)) return false;
  // Presentation attributes must not carry a URL. An external paint server
  // (`fill="url(http://…)"`) is a network fetch and an exfiltration channel;
  // a local ref (`fill="url(#g)"`) is dropped too because its `id` target is
  // not allowlisted (see isUrlValue).
  if (isUrlValue(value)) return false;
  return true;
};

/** `iconSvg` helper: only a non-empty result survives, otherwise fall back. */
const safeSvg = (html: string | null | undefined, fallback = ""): string =>
  html ? parseSvg(html) || fallback : fallback;

export { parseSvg, safeSvg };
