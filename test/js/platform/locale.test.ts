import { asInvalidInput } from "#test/fixture.js";
import { beforeEach, describe, expect, it } from "vitest";
import {
  createScopedTranslator,
  createTranslator,
  intlLocale,
  resolveLocaleCode,
} from "#platform/locale.js";

describe("intlLocale", () => {
  it("maps the short project codes to full BCP-47 tags", () => {
    expect(intlLocale("en")).toBe("en");
    expect(intlLocale("zh")).toBe("zh-CN");
  });

  it("passes through codes with no mapping", () => {
    // Full tags and third-party languages from a custom LocaleConfig keep
    // their own spelling — Intl understands them better than a remap would.
    expect(intlLocale("zh-Hant")).toBe("zh-Hant");
    expect(intlLocale("fr")).toBe("fr");
    expect(intlLocale("ja")).toBe("ja");
    expect(intlLocale("")).toBe("");
  });

  it("reads an inherited Object.prototype name as an unmapped code", () => {
    // The code comes from CONFIG / detection, so it is external. A plain
    // table answers these names with Object.prototype members (a function or
    // an object), not with the string the return type promises.
    for (const code of ["constructor", "toString", "__proto__", "valueOf"]) {
      const mapped = intlLocale(code);
      expect(mapped, code).toBe(code);
      expect(typeof mapped, code).toBe("string");
    }
  });
});

describe("resolveLocaleCode", () => {
  /** Run fn with navigator.language pinned, restoring the real accessor. */
  const withLanguage = (language: string, fn: () => void) => {
    const original = navigator.language;
    Object.defineProperty(navigator, "language", {
      configurable: true,
      get: () => language,
    });
    try {
      fn();
    } finally {
      Object.defineProperty(navigator, "language", {
        configurable: true,
        get: () => original,
      });
    }
  };

  it("returns an explicit code without probing", () => {
    withLanguage("zh-CN", () => {
      expect(resolveLocaleCode({ localeCode: "fr" })).toBe("fr");
    });
  });

  it("probes an empty code and writes the resolved code back", () => {
    withLanguage("zh-CN", () => {
      const config = {
        localeCode: "",
        localeTables: { zh: { "locale.code": "zh" } },
      };
      expect(resolveLocaleCode(config)).toBe("zh");
      expect(config.localeCode).toBe("zh");
    });
  });

  it("probes an absent code", () => {
    withLanguage("zh-CN", () => {
      const config = { localeTables: { zh: { "locale.code": "zh" } } };
      expect(resolveLocaleCode(config)).toBe("zh");
    });
  });

  it("treats a runtime null code like an absent one", () => {
    // The generated schema types localeCode as optional string, but a CONF
    // round-trip can carry null; the shared rule reads it as "not resolved".
    withLanguage("zh-CN", () => {
      const config = {
        localeCode: asInvalidInput<string>(null),
        localeTables: { zh: { "locale.code": "zh" } },
      };
      expect(resolveLocaleCode(config)).toBe("zh");
    });
  });

  it("falls back to en when the probed language has no table", () => {
    withLanguage("fr-FR", () => {
      expect(resolveLocaleCode({ localeCode: "" })).toBe("en");
    });
  });

  it("prefers config localeTables over the component table for the probed language", () => {
    withLanguage("zh-CN", () => {
      const saved = window.foliplus.componentTables;
      window.foliplus.componentTables = {
        Probe: { zh: { "locale.code": "zh" } },
      };
      try {
        const config = {
          name: "Probe",
          localeCode: "",
          localeTables: { zh: { "locale.code": "custom" } },
        };
        expect(resolveLocaleCode(config)).toBe("custom");
      } finally {
        window.foliplus.componentTables = saved;
      }
    });
  });
});

describe("createTranslator", () => {
  beforeEach(() => {
    // Common tables injected into the runtime global. No locale.code: the
    // language is the table key, and createTranslator stamps the code.
    window.foliplus.localeTables = {
      en: { ok: "OK", greeting: "Hello" },
      zh: { ok: "确定", greeting: "你好" },
    };
    // Component tables injected once per map. A component table carries no
    // locale.code: its language is the key it is injected under, and the
    // header is declared once in the common tables.
    window.foliplus.componentTables = {
      HeatmapControl: {
        en: { "HeatmapControl.title": "Hexbin" },
        zh: { "HeatmapControl.title": "网格聚合" },
      },
    };
  });

  it("uses explicit locale code from config", () => {
    const config = {
      localeCode: "zh",
      localeTables: { zh: { ok: "确定" } },
    };
    const t = createTranslator(config);
    expect(config.localeCode).toBe("zh");
    expect(t("ok")).toBe("确定");
    expect(t("greeting")).toBe("你好");
  });

  it("merges component tables over common tables", () => {
    const config = {
      localeCode: "en",
      localeTables: { en: { ok: "YES" } },
    };
    const t = createTranslator(config);
    expect(t("ok")).toBe("YES"); // component overrides common
    expect(t("greeting")).toBe("Hello"); // common still available
  });

  it("returns the key when missing from the table", () => {
    const config = { localeCode: "en", localeTables: {} };
    const t = createTranslator(config);
    expect(t("missing.key")).toBe("missing.key");
  });

  it("returns the key for an inherited Object.prototype name", () => {
    // Translation keys are external. The merged table is a plain object, so
    // an unguarded read hands back Object.prototype members instead of the
    // key the caller asked for.
    const t = createTranslator({ localeCode: "en", localeTables: {} });
    for (const key of ["constructor", "toString", "__proto__", "valueOf"]) {
      expect(t(key), key).toBe(key);
    }
  });

  it("still serves an own translation whose key is an inherited name", () => {
    // Own-key rejection must not become a blacklist: a table that really
    // defines "constructor" keeps working.
    const t = createTranslator({
      localeCode: "en",
      localeTables: { en: { constructor: "C" } },
    });
    expect(t("constructor")).toBe("C");
  });

  it("auto-detects locale from navigator.language", () => {
    const original = navigator.language;
    Object.defineProperty(navigator, "language", {
      configurable: true,
      get: () => "zh-CN",
    });
    try {
      const config = {
        localeCode: "",
        localeTables: { zh: { ok: "确定", "locale.code": "zh" } },
      };
      const t = createTranslator(config);
      expect(config.localeCode).toBe("zh");
      expect(t("ok")).toBe("确定");
    } finally {
      Object.defineProperty(navigator, "language", {
        configurable: true,
        get: () => original,
      });
    }
  });

  it("falls back to en when locale unsupported", () => {
    const original = navigator.language;
    Object.defineProperty(navigator, "language", {
      configurable: true,
      get: () => "fr-FR",
    });
    try {
      const config = {
        localeCode: "",
        localeTables: { en: { ok: "OK", "locale.code": "en" } },
      };
      const t = createTranslator(config);
      expect(config.localeCode).toBe("en");
      expect(t("ok")).toBe("OK");
    } finally {
      Object.defineProperty(navigator, "language", {
        configurable: true,
        get: () => original,
      });
    }
  });

  it("handles missing common tables", () => {
    delete window.foliplus.localeTables;
    const config = { localeCode: "en", localeTables: { en: { ok: "OK" } } };
    const t = createTranslator(config);
    expect(t("ok")).toBe("OK");
  });

  it("handles a config with no localeTables of its own", () => {
    // localeTables is optional in ComponentConfig -- a CONFIG written before
    // BaseControl learned to inject it, or by a hand-authored page, omits the
    // key entirely. The translator must fall back to the common tables.
    const config = { localeCode: "en" };
    const t = createTranslator(config);
    expect(t("ok")).toBe("OK");
    expect(t("greeting")).toBe("Hello");
  });

  it("returns no table when the locale tables global is absent", () => {
    const saved = window.foliplus.localeTables;
    delete window.foliplus.localeTables;
    try {
      const config: any = { localeCode: "en" };
      const t = createTranslator(config);
      expect(config.localeCode).toBe("en");
      expect(t("anything")).toBe("anything");
    } finally {
      window.foliplus.localeTables = saved;
    }
  });

  it("defaults to en when the browser locale has no table", () => {
    const original = navigator.language;
    Object.defineProperty(navigator, "language", {
      configurable: true,
      get: () => "fr-FR",
    });
    try {
      // No localeCode and no tables at all -- the auto-detect chain finds no
      // table for the browser language, so the code settles on en.
      const config: any = {};
      const t = createTranslator(config);
      expect(config.localeCode).toBe("en");
      expect(t("locale.code")).toBe("en");
    } finally {
      Object.defineProperty(navigator, "language", {
        configurable: true,
        get: () => original,
      });
    }
  });

  it("keeps an explicit locale code and does not re-detect", () => {
    const original = navigator.language;
    Object.defineProperty(navigator, "language", {
      configurable: true,
      get: () => "zh-CN",
    });
    try {
      const config = { localeCode: "en", localeTables: { en: { ok: "OK" } } };
      const t = createTranslator(config);
      expect(config.localeCode).toBe("en");
      expect(t("ok")).toBe("OK");
    } finally {
      Object.defineProperty(navigator, "language", {
        configurable: true,
        get: () => original,
      });
    }
  });

  it("detects locale from parent iframe path", () => {
    Object.defineProperty(window, "parent", {
      configurable: true,
      value: {
        location: { pathname: "/zh/embed/map" },
        document: { documentElement: { lang: "" } },
      },
    });
    try {
      const config = {
        localeCode: "",
        localeTables: { zh: { ok: "确定", "locale.code": "zh" } },
      };
      const t = createTranslator(config);
      expect(config.localeCode).toBe("zh");
      expect(t("ok")).toBe("确定");
    } finally {
      Reflect.deleteProperty(window, "parent");
    }
  });

  it("detects locale from parent iframe html lang attribute", () => {
    Object.defineProperty(window, "parent", {
      configurable: true,
      value: {
        location: { pathname: "/embed/map" },
        document: { documentElement: { lang: "zh-CN" } },
      },
    });
    try {
      const config = {
        localeCode: "",
        localeTables: { zh: { ok: "确定", "locale.code": "zh" } },
      };
      createTranslator(config);
      expect(config.localeCode).toBe("zh");
    } finally {
      Reflect.deleteProperty(window, "parent");
    }
  });

  it("ignores cross-origin parent iframe errors", () => {
    Object.defineProperty(window, "parent", {
      configurable: true,
      get: () => window, // accessing location may throw in some envs
    });
    try {
      const config = {
        localeCode: "",
        localeTables: { en: { ok: "OK", "locale.code": "en" } },
      };
      createTranslator(config);
      expect(config.localeCode).toBe("en");
    } finally {
      Reflect.deleteProperty(window, "parent");
    }
  });

  it("detects locale from window URL path when no iframe", () => {
    const original = window.location.pathname;
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { pathname: "/zh/map" },
    });
    try {
      const config = {
        localeCode: "",
        localeTables: { zh: { ok: "确定", "locale.code": "zh" } },
      };
      createTranslator(config);
      expect(config.localeCode).toBe("zh");
    } finally {
      Object.defineProperty(window, "location", {
        configurable: true,
        value: { pathname: original },
      });
    }
  });

  it("detects locale from document referrer", () => {
    const original = document.referrer;
    Object.defineProperty(document, "referrer", {
      configurable: true,
      get: () => "https://example.com/zh/page",
    });
    try {
      const config = {
        localeCode: "",
        localeTables: { zh: { ok: "确定", "locale.code": "zh" } },
      };
      createTranslator(config);
      expect(config.localeCode).toBe("zh");
    } finally {
      Object.defineProperty(document, "referrer", {
        configurable: true,
        get: () => original,
      });
    }
  });

  it("detects locale from html lang attribute", () => {
    const original = document.documentElement.lang;
    document.documentElement.lang = "zh-CN";
    try {
      const config = {
        localeCode: "",
        localeTables: { zh: { ok: "确定", "locale.code": "zh" } },
      };
      createTranslator(config);
      expect(config.localeCode).toBe("zh");
    } finally {
      document.documentElement.lang = original;
    }
  });

  it("skips parent html lang when there is no table for it", () => {
    // The parent iframe's html lang points to a language the component does
    // not ship a table for — the resolver must not pick it and must fall
    // through to the lower-priority signals (en here).
    Object.defineProperty(window, "parent", {
      configurable: true,
      value: {
        location: { pathname: "/embed/map" },
        document: { documentElement: { lang: "ja" } },
      },
    });
    try {
      const config = {
        localeCode: "",
        localeTables: { en: { ok: "OK", "locale.code": "en" } },
      };
      createTranslator(config);
      expect(config.localeCode).toBe("en");
    } finally {
      Reflect.deleteProperty(window, "parent");
    }
  });

  it("ignores document referrer when the URL has no locale path", () => {
    // The referrer URL does not contain /en/ or /zh/ — the resolver must
    // treat the referrer as a non-signal rather than guessing a language.
    Object.defineProperty(document, "referrer", {
      configurable: true,
      get: () => "https://example.com/embed/map",
    });
    try {
      const config = {
        localeCode: "",
        localeTables: { en: { ok: "OK", "locale.code": "en" } },
      };
      createTranslator(config);
      expect(config.localeCode).toBe("en");
    } finally {
      Reflect.deleteProperty(document, "referrer");
    }
  });

  it("keeps document lang fallback when the html lang has no table", () => {
    // document.documentElement.lang names a language the component does not
    // ship a table for — the resolver must not pick it and must fall
    // through to the browser-language signal.
    const original = document.documentElement.lang;
    document.documentElement.lang = "fr";
    try {
      const config = {
        localeCode: "",
        localeTables: { en: { ok: "OK", "locale.code": "en" } },
      };
      createTranslator(config);
      expect(config.localeCode).toBe("en");
    } finally {
      document.documentElement.lang = original;
    }
  });

  it("handles navigator.language and userLanguage both missing", () => {
    // Some legacy browsers and older test environments expose neither
    // navigator.language nor the IE-only navigator.userLanguage — the
    // resolver must not blow up and must fall through to the en default.
    const originalDescriptor = Object.getOwnPropertyDescriptor(navigator, "language");
    Object.defineProperty(navigator, "language", {
      configurable: true,
      get: () => undefined,
    });
    Object.defineProperty(navigator, "userLanguage", {
      configurable: true,
      get: () => undefined,
    });
    try {
      const config = {
        localeCode: "",
        localeTables: { en: { ok: "OK", "locale.code": "en" } },
      };
      createTranslator(config);
      expect(config.localeCode).toBe("en");
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(navigator, "language", originalDescriptor);
      }
      delete (navigator as Navigator & { userLanguage?: string }).userLanguage;
    }
  });

  it("auto-detects zh from componentTables when localeTables is empty", () => {
    // Reproduces the user's scenario: locale=None (auto-detect), browser
    // is zh-CN, and componentTables has zh. The translator must pick zh.
    const original = navigator.language;
    Object.defineProperty(navigator, "language", {
      configurable: true,
      get: () => "zh-CN",
    });
    try {
      const config = {
        name: "HeatmapControl",
        localeCode: "",
        localeTables: {},
      };
      const t = createTranslator(config);
      expect(config.localeCode).toBe("zh");
      expect(t("HeatmapControl.title")).toBe("网格聚合");
    } finally {
      Object.defineProperty(navigator, "language", {
        configurable: true,
        get: () => original,
      });
    }
  });

  it("defaults to en when no tables are injected at all", () => {
    // Nothing to detect a language in: the resolver settles on en rather than
    // leaving the code empty (the null branch of the key resolution).
    delete window.foliplus.componentTables;
    const config: any = {};
    createTranslator(config);
    expect(config.localeCode).toBe("en");
  });

  it("custom strings override component built-in tables", () => {
    window.foliplus.componentTables = {
      HeatmapControl: {
        en: { "HeatmapControl.title": "Hexbin" },
        zh: { "HeatmapControl.title": "网格聚合" },
      },
    };
    const config = {
      name: "HeatmapControl",
      localeCode: "zh",
      localeTables: { zh: { "HeatmapControl.title": "自定义" } },
    };
    const t = createTranslator(config);
    expect(t("HeatmapControl.title")).toBe("自定义"); // custom overrides zh
  });

  it("falls back to config.localeTables when componentTables is absent", () => {
    // Backward compat: old foliplus without componentTables injection.
    delete window.foliplus.componentTables;
    const config = {
      name: "HeatmapControl",
      localeCode: "zh",
      localeTables: { zh: { "HeatmapControl.title": "网格聚合" } },
    };
    const t = createTranslator(config);
    expect(t("HeatmapControl.title")).toBe("网格聚合");
  });

  it("falls back to en component table when code has no built-in", () => {
    // Custom language (ja) with no built-in table: custom strings win,
    // other keys fall back to en component table.
    window.foliplus.componentTables = {
      HeatmapControl: {
        en: {
          "HeatmapControl.title": "Hexbin",
          "HeatmapControl.layer": "Layer",
        },
      },
    };
    const config = {
      name: "HeatmapControl",
      localeCode: "ja",
      localeTables: { ja: { "HeatmapControl.title": "こんにちは" } },
    };
    const t = createTranslator(config);
    expect(t("HeatmapControl.title")).toBe("こんにちは"); // custom wins
    expect(t("HeatmapControl.layer")).toBe("Layer"); // en fallback
  });
});

describe("createScopedTranslator", () => {
  beforeEach(() => {
    window.foliplus.localeTables = {
      en: { ok: "OK" },
    };
  });

  it("prepends config.name to the key", () => {
    const config = {
      name: "LayerControl",
      localeCode: "en",
      localeTables: { en: { "LayerControl.focus": "Focus layer" } },
    };
    const translate = createScopedTranslator(config);
    expect(translate("focus")).toBe("Focus layer");
    expect(translate("missing")).toBe("LayerControl.missing");
  });

  it("falls back to the prefixed key when translation is absent", () => {
    const config = {
      name: "SearchControl",
      localeCode: "en",
      localeTables: { en: {} },
    };
    const translate = createScopedTranslator(config);
    expect(translate("bar")).toBe("SearchControl.bar");
  });

  it("uses the shared common table for missing component keys", () => {
    window.foliplus.localeTables = {
      en: {
        ok: "OK",
        "LayerControl.ok": "Layer OK",
      },
    };
    const config = {
      name: "LayerControl",
      localeCode: "en",
      localeTables: { en: {} },
    };
    const translate = createScopedTranslator(config);
    expect(translate("ok")).toBe("Layer OK");
  });

  it("uses component table over common for same prefixed key", () => {
    window.foliplus.localeTables = {
      en: { "LayerControl.ok": "Layer OK" },
    };
    const config = {
      name: "LayerControl",
      localeCode: "en",
      localeTables: { en: { "LayerControl.ok": "Layer Override" } },
    };
    const translate = createScopedTranslator(config);
    expect(translate("ok")).toBe("Layer Override");
  });
});
