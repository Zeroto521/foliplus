// Tests for core/sanitize — the SVG allowlist gate feeding every icon sink.
//
// Dimension under test: presentation SVG survives; anything executable does not.
//
// Mounting note: parsing the cleaned output with `text/html` moves SVG markup
// into the HTML namespace, which is exactly what the downstream sinks (an
// innerHTML assignment) do. Tests that only assert on the serialised output
// are namespace-agnostic.
import { describe, expect, it } from "vitest";

const mod = await import("#core/sanitize.js");
const { parseSVG, safeSVG } = mod;

/** Re-parse through the same `innerHTML` sink the real callers use. */
const mount = (html: string): Element => {
  const host = document.createElement("div");
  host.innerHTML = html;
  return host;
};

/** Every element in `html` that carries an attribute with `name` (matched
 *  case-insensitively). */
const withAttr = (html: string, name: string): Element[] => {
  const host = mount(html);
  return [...host.querySelectorAll("*")].filter(el =>
    [...el.attributes].some(a => a.name.toLowerCase() === name),
  );
};

/** Decode CSS backslash escapes for the invariant scan only: the browser reads
 *  `url(\#g)` and `url(\23 g)` as `url(#g)`, so a raw-text scan would miss an
 *  escaped reference. This is deliberately a test-local approximation, not the
 *  production gate's decoder. */
const decodeCssEscapes = (value: string): string =>
  value.replace(
    /\\([0-9a-fA-F]{1,6})\s?|\\(.)/g,
    (raw: string, hex: string | undefined, ch: string | undefined) => {
      if (hex === undefined) return ch ?? raw;
      const cp = parseInt(hex, 16);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "\uFFFD";
    },
  );

describe("parseSVG — accepts presentation SVG", () => {
  it("keeps a rect icon with viewBox and fill", () => {
    const out = parseSVG(
      `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" width="16" height="16"><rect x="1" y="1" width="14" height="14" rx="2"/></svg>`,
    );
    const host = mount(out);
    const svg = host.querySelector("svg")!;
    expect(svg).not.toBeNull();
    expect(svg.getAttribute("viewBox")).toBe("0 0 16 16");
    expect(svg.querySelector("rect")!.getAttribute("rx")).toBe("2");
    expect(svg.hasAttribute("stroke")).toBe(true);
  });

  it("keeps a <style> block holding CSS rules, including var()", () => {
    const out = parseSVG(
      `<svg viewBox="0 0 10 10"><style>.a{fill:var(--icon-color)}</style><circle class="a" cx="5" cy="5" r="4"/></svg>`,
    );
    const host = mount(out);
    expect(host.querySelector("style")).not.toBeNull();
    expect(host.querySelector("style")!.textContent).toContain("var(--icon-color)");
  });

  it("keeps a stroke-dasharray + linecap marker", () => {
    const out = parseSVG(
      `<svg viewBox="0 0 12 12"><line x1="1" y1="11" x2="11" y2="1" stroke-width="2" stroke-linecap="round" stroke-dasharray="3 2"/></svg>`,
    );
    const line = mount(out).querySelector("line")!;
    expect(line.getAttribute("stroke-dasharray")).toBe("3 2");
    expect(line.getAttribute("stroke-linecap")).toBe("round");
  });

  it("keeps a path icon with its presentation attributes", () => {
    const out = parseSVG(
      `<svg viewBox="0 0 20 20" width="20" height="20"><path d="M2 18 L10 2 L18 18 Z" fill="#f00" stroke="#000" stroke-width="1"/></svg>`,
    );
    const path = mount(out).querySelector("path")!;
    expect(path.getAttribute("d")).toBe("M2 18 L10 2 L18 18 Z");
    expect(path.getAttribute("fill")).toBe("#f00");
    expect(
      path.getAttribute("stroke") === "#000" ||
        path.getAttribute("stroke") === "#000000",
    ).toBe(true);
    expect(path.getAttribute("stroke-width")).toBe("1");
  });
});

describe("parseSVG — strips executable content", () => {
  it("drops the whole fragment when there is no SVG at all", () => {
    expect(parseSVG("<img src=x onerror=alert(1)>")).toBe("");
    expect(parseSVG("<script>alert(1)</script>")).toBe("");
    expect(parseSVG("plain text")).toBe("");
  });

  it("drops a <script> nested inside an SVG", () => {
    const out = parseSVG(
      '<svg viewBox="0 0 10 10"><script>alert(1)</script><rect width="4" height="4"/></svg>',
    );
    const host = mount(out);
    expect(host.querySelector("script")).toBeNull();
    expect(host.querySelector("rect")).not.toBeNull();
  });

  it("drops on* event-handler attributes", () => {
    const out = parseSVG(
      `<svg viewBox="0 0 10 10"><rect onmouseover="alert(1)" onclick="x" width="4" height="4" fill="#000"/></svg>`,
    );
    const rect = mount(out).querySelector("rect")!;
    expect(rect.hasAttribute("onmouseover")).toBe(false);
    expect(rect.hasAttribute("onclick")).toBe(false);
    expect(rect.getAttribute("fill")).toBe("#000");
  });

  it("rejects a namespace declaration carrying a scheme", () => {
    // `xmlns` is structural and always kept, so a hostile value there must not
    // get through either. Match by attribute name rather than `hasAttribute` —
    // that only sees the element's own default namespace.
    const out = parseSVG(
      '<svg viewBox="0 0 4 4" xmlns="http://x"><rect width="2" height="2" xmlns:xlink="javascript:alert(1)"/></svg>',
    );
    expect(out).toContain("http://x");
    expect(withAttr(out, "xmlns:xlink")).toHaveLength(0);
  });

  it("keeps a namespace declaration the serializer needs to round-trip SVG", () => {
    // Dropping `xmlns` was the latent defect in this gate: Chromium's `outerHTML`
    // redeclares the SVG namespace on every element when the declaration is
    // missing, which turns a `class` into an SVG-namespace attr no CSS selector
    // can match. There is no security payoff to dropping it, so keep it and pin
    // the round trip here — jsdom serialises both shapes identically, so only a
    // real browser can see this, and only the declaration count in the output
    // string is observable (not `hasAttribute`, which sees just the element's own
    // default namespace).
    const src = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><g xmlns="http://www.w3.org/2000/svg"><rect width="2" height="2"/></g></svg>`;
    const out = parseSVG(src);
    expect(out).toContain("http://www.w3.org/2000/svg");
    // The parser normalizes both declarations to the element's default
    // namespace, so an explicit one becomes inert and is dropped. Only the
    // root's survives — the serialiser's single point of truth.
    expect(withAttr(out, "xmlns")).toHaveLength(1);
    expect(out.match(/xmlns/g)).toHaveLength(1);
  });

  it("drops a style block that is not pure CSS rules", () => {
    const out = parseSVG(
      `<svg viewBox="0 0 10 10"><style>/* not a rule */</style><rect width="4" height="4"/></svg>`,
    );
    expect(mount(out).querySelector("style")).toBeNull();
  });

  it("drops a style block that can fetch (url / @import / @font-face / image-set)", () => {
    // Every one of these makes the browser issue a network request when the
    // sanitized SVG reaches an innerHTML sink; the allowlist gate must not let
    // a CSS fetch channel through. `url(#g)` is included: a local paint
    // reference has no surviving target (id is not allowed), so it is the
    // same dangling-reference defect as the attribute case below.
    for (const css of [
      "a{background:url(https://evil.example/x.png)}",
      "a{fill:url(#g)}",
      "@font-face{src:url(https://evil.example/f.woff)}",
      "@import url(https://evil.example/x.css); a{fill:red}",
      "a{background-image:image-set('https://evil.example/x.png' 1x)}",
      "a{width:expression(alert(1))}",
    ]) {
      const out = parseSVG(
        `<svg viewBox="0 0 10 10"><style>${css}</style><rect width="4" height="4"/></svg>`,
      );
      expect(mount(out).querySelector("style"), css).toBeNull();
      expect(mount(out).querySelector("rect"), css).not.toBeNull();
    }
  });

  it("keeps a style block built from non-fetching CSS functions", () => {
    const out = parseSVG(
      `<svg viewBox="0 0 10 10"><style>.a{fill:var(--icon-color);stroke:rgba(0,0,0,.5);width:calc(100% - 2px)}</style><rect class="a" width="4" height="4"/></svg>`,
    );
    expect(mount(out).querySelector("style")).not.toBeNull();
  });

  it("drops <foreignObject> and any nested HTML content", () => {
    const out = parseSVG(
      `<svg viewBox="0 0 10 10"><foreignObject><div>x</div></foreignObject><rect width="4" height="4"/></svg>`,
    );
    const host = mount(out);
    expect(host.querySelector("foreignobject")).toBeNull();
    expect(host.querySelector("rect")).not.toBeNull();
  });

  it("drops <use> — its href is an external fetch / paint-server channel", () => {
    const out = parseSVG(
      '<svg viewBox="0 0 8 8"><use href="#dot"/><rect width="3" height="3"/></svg>',
    );
    const host = mount(out);
    expect(host.querySelector("use")).toBeNull();
    expect(host.querySelector("rect")).not.toBeNull();
  });

  it("refuses a document with more than one root — that is not an icon", () => {
    // A second root is not "extra markup" the parser tolerates: `image/svg+xml`
    // is well-formed-only, so jsdom returns a `<parsererror>` document and the
    // whole fragment is unusable. Return "" rather than emit that error node.
    const out = parseSVG(
      `<svg viewBox="0 0 1 1"><rect width="1" height="1"/></svg><img src=x onerror=alert(1)><svg viewBox="0 0 2 2"><rect width="2" height="2"/></svg>`,
    );
    expect(out).toBe("");
  });
});

describe("parseSVG — drops non-presentation attributes", () => {
  it("drops attribute names outside the allowlist", () => {
    const out = parseSVG(
      `<svg viewBox="0 0 10 10" class="icon" id="leak" data-x="1"><rect width="4" height="4" class="hit"/></svg>`,
    );
    const host = mount(out);
    const root = host.querySelector("svg")!;
    expect(root.getAttribute("class")).toBe("icon");
    expect(root.hasAttribute("id")).toBe(false);
    expect(root.hasAttribute("data-x")).toBe(false);
    expect(host.querySelector("rect")!.getAttribute("class")).toBe("hit");
  });

  it("drops a URL-valued presentation attribute (external paint server)", () => {
    const out = parseSVG(
      '<svg viewBox="0 0 10 10"><rect width="4" height="4" fill="url(http://x)"/></svg>',
    );
    expect(mount(out).querySelector("rect")!.hasAttribute("fill")).toBe(false);
  });

  it("drops a local paint reference whose target cannot survive the allowlist", () => {
    // `id` is not allowlisted, so keeping `url(#g)` would leave a dangling
    // reference that can resolve against an unrelated page element. The gate
    // therefore drops the reference too (gradients are not supported; see the
    // module comment).
    const out = parseSVG(
      `<svg viewBox="0 0 10 10"><defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/></linearGradient></defs><rect width="4" height="4" fill="url(#g)" stroke="url(#g)"/></svg>`,
    );
    const rect = mount(out).querySelector("rect")!;
    expect(rect.hasAttribute("fill")).toBe(false);
    expect(rect.hasAttribute("stroke")).toBe(false);
    // Invariant, not just the two attributes above: every url(#id) that
    // survives must have a matching id target in the same output. The value is
    // decoded first: the browser reads `url(\#g)` / `url(\23 g)` as `url(#g)`,
    // so scanning the raw text would let an escaped reference through unseen.
    const host = mount(out);
    const ids = new Set([...host.querySelectorAll("[id]")].map(el => el.id));
    for (const el of host.querySelectorAll("*")) {
      for (const attr of [...el.attributes]) {
        for (const m of decodeCssEscapes(attr.value).matchAll(/url\(\s*#([^)]+)\)/g)) {
          expect(ids.has(m[1]), `${attr.name}=url(#${m[1]}) has no target`).toBe(true);
        }
      }
    }
  });

  it("keeps every non-URL value that merely contains a colon", () => {
    // CSS keyword, currentColor, hex, var(), and unprefixed local refs all
    // contain `:` and are not URLs. Dropping them would blank the icon set.
    const out = parseSVG(
      `<svg viewBox="0 0 10 10"><rect width="4" height="4" fill="none" stroke="currentColor" opacity="0.8" style="fill:#fff;color:red" fill-opacity="1" /><text x="0" y="10" font-size="10" fill="var(--c)">t</text></svg>`,
    );
    const host = mount(out);
    const rect = host.querySelector("rect")!;
    expect(rect.getAttribute("fill")).toBe("none");
    expect(rect.getAttribute("stroke")).toBe("currentColor");
    expect(rect.getAttribute("opacity")).toBe("0.8");
    expect(rect.getAttribute("fill-opacity")).toBe("1");
    expect(host.querySelector("text")!.getAttribute("fill")).toBe("var(--c)");
  });

  it("drops protocol-relative and data: refs in url()", () => {
    for (const val of [
      'fill="url(//evil/evil.svg#f)"',
      'fill="url(data:image/svg+xml;base64,AAAA)"',
    ]) {
      const out = parseSVG(
        `<svg viewBox="0 0 4 4"><rect width="2" height="2" ${val}/></svg>`,
      );
      expect(mount(out).querySelector("rect")!.hasAttribute("fill")).toBe(false);
    }
  });
});

describe("parseSVG — style content is text only", () => {
  it("strips attributes and element children from a kept <style>", () => {
    // Serialized forms the review proved executable in Chromium:
    // <style onload>, <style><image onerror>, <style><animate onbegin>.
    // The CSS text itself is safe, so the gate must keep the style while
    // neutralising everything that is not text.
    for (const payload of [
      `<style onload="alert(1)">.a{fill:red}</style>`,
      `<style>.a{fill:red}<image href="x" onerror="alert(1)"/></style>`,
      `<style>.a{fill:red}<animate onbegin="alert(1)"/></style>`,
    ]) {
      const out = parseSVG(
        `<svg viewBox="0 0 4 4">${payload}<rect class="a" width="2" height="2"/></svg>`,
      );
      const host = mount(out);
      const style = host.querySelector("style");
      expect(style, payload).not.toBeNull();
      expect(style!.attributes.length, payload).toBe(0);
      expect(style!.children.length, payload).toBe(0);
      expect(host.querySelector("image, animate"), payload).toBeNull();
      for (const el of host.querySelectorAll("*")) {
        for (const attr of [...el.attributes]) {
          expect(
            attr.name.toLowerCase().startsWith("on"),
            `${payload} ${attr.name}`,
          ).toBe(false);
        }
      }
    }
  });
});

describe("parseSVG — CSS escapes cannot hide a reference", () => {
  it("drops an escaped local paint reference and the style id it would resolve to", () => {
    const out = parseSVG(
      `<svg viewBox="0 0 4 4"><style id="g">.a{fill:red}</style><rect class="a" width="2" height="2" fill="url(\\#g)" stroke="url(\\23 g)"/></svg>`,
    );
    const host = mount(out);
    const rect = host.querySelector("rect")!;
    expect(rect.hasAttribute("fill")).toBe(false);
    expect(rect.hasAttribute("stroke")).toBe(false);
    expect(host.querySelector("style")!.hasAttribute("id")).toBe(false);
  });

  it("drops a scheme or url() hidden behind a CSS escape", () => {
    for (const val of [
      'fill="h\\74 tp://evil/x"',
      'fill="\\75 rl(http://evil/x)"',
      'stroke="u\\72 l(#g)"',
    ]) {
      const out = parseSVG(
        `<svg viewBox="0 0 4 4"><rect width="2" height="2" ${val}/></svg>`,
      );
      const rect = mount(out).querySelector("rect")!;
      expect(rect.hasAttribute("fill"), val).toBe(false);
      expect(rect.hasAttribute("stroke"), val).toBe(false);
    }
  });

  it("drops a value ending in a malformed escape", () => {
    // A trailing backslash is not a complete escape, so the decoder leaves it
    // in place; the gate must treat the residue as unsafe rather than judge a
    // half-decoded value.
    const out = parseSVG(
      '<svg viewBox="0 0 4 4"><rect width="2" height="2" fill="url(#g)\\"/></svg>',
    );
    expect(mount(out).querySelector("rect")!.hasAttribute("fill")).toBe(false);
  });

  it("keeps a value whose escape decodes to a replacement character", () => {
    // \d800 (surrogate), \0 (NUL) and \110000 (out of range) all decode to
    // U+FFFD; \e000 (private use) decodes to a real character. None is a URL,
    // so the attribute keeps its raw text.
    for (const val of ["\\d800", "\\0", "\\110000", "\\e000"]) {
      const out = parseSVG(
        `<svg viewBox="0 0 4 4"><rect width="2" height="2" fill="${val}"/></svg>`,
      );
      expect(mount(out).querySelector("rect")!.getAttribute("fill"), val).toBe(val);
    }
  });
});

describe("safeSVG", () => {
  it("returns the fallback when the input holds no SVG", () => {
    expect(safeSVG(null)).toBe("");
    expect(safeSVG("")).toBe("");
    expect(safeSVG("<img src=x>", "FALLBACK")).toBe("FALLBACK");
  });

  it("returns the cleaned SVG when the input is usable", () => {
    const out = safeSVG('<svg viewBox="0 0 4 4"><rect width="2" height="2"/></svg>');
    expect(out).toContain("viewBox");
    expect(out).toContain("rect");
  });

  it("returns the fallback for empty or degenerate SVG", () => {
    expect(safeSVG("<svg></svg>")).toBe("");
    expect(safeSVG("<svg/>", "FB")).toBe("FB");
  });

  it("returns the fallback when the entire document is executable", () => {
    // A payload where every element is dropped is "nothing to show", so the
    // caller's fallback wins instead of an empty string — the difference is
    // visible: a fallback glyph beats a blank icon cell.
    expect(safeSVG("<script>alert(1)</script>", "FB")).toBe("FB");
    expect(safeSVG('<object data="x"></object>', "FB")).toBe("FB");
    expect(safeSVG("<iframe src='x'></iframe>", "FB")).toBe("FB");
  });
});
