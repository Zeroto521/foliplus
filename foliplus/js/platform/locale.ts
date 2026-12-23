// platform/locale — Locale resolution for the foliplus runtime.
import type { LocaleTables } from "./type.js";

// Locale resolution for the foliplus runtime.
//
// Detects the browser language and selects a locale table from the
// component tables injected once per map (`window.foliplus.componentTables`).
// CONFIG.locale_tables carries only user-custom strings (from LocaleConfig.from_json).

/** The one URL-path language marker: /en/ or /zh/ in a path or referrer. */
const PATH_LANG_RE = /\/(en|zh)\//i;

/** The CONFIG fields locale resolution reads. Structural rather than the flat
 *  ComponentConfig: a generated Config<Name> carries these fields but not the
 *  flat index signature, so it must fit this contract without a cast. */
type LocaleConfig = {
  name?: string;
  locale_tables?: LocaleTables;
  locale_code?: string;
};

/** An own-key dictionary: a null-prototype copy of `source`.
 *
 *  Every table read in this module is keyed by a string that came from
 *  outside it (browser language, CONFIG code, an injected component table, a
 *  translation key), and a plain object answers inherited names such as
 *  "constructor" with an Object.prototype member. Copying at the boundary
 *  makes every read an own-key read, and merging through the same helper
 *  keeps object spread from reintroducing a plain prototype. Object.assign
 *  copies own enumerable keys only, so an inherited member reads as absent. */
const ownDict = <T>(source?: Record<string, T> | null): Record<string, T> =>
  Object.assign(Object.create(null) as Record<string, T>, source);

/**
 * Resolve the active language key by checking (in order): parent iframe path,
 * referrer URL, document URL path, HTML lang attribute, and browser language.
 * Defaults to `en` when no table matches.
 *
 * Returns the key, not the table: a built-in component table no longer repeats
 * the `locale.code` header (it lives in the common tables), so the language is
 * the key the table was injected under. An explicit CONFIG code is handled by
 * `resolveLocaleCode` before detection runs.
 */
const resolveLocaleKey = (tables: LocaleTables | null): string | null => {
  if (!tables) return null;
  const dict = ownDict(tables);
  let lang = "";

  // 1. Detect from parent context if inside an iframe
  if (!lang) {
    try {
      const parentWin = window.parent;
      if (parentWin && parentWin !== window) {
        const parentPath = parentWin.location.pathname;
        const m = parentPath.match(PATH_LANG_RE);
        if (m) lang = m[1].toLowerCase();

        if (!lang) {
          let pLang = parentWin.document.documentElement.lang || "";
          if (pLang) {
            pLang = pLang.split("-")[0].split("_")[0].toLowerCase();
            if (dict[pLang]) lang = pLang;
          }
        }
      }
    } catch {
      // Ignore cross-origin iframe security restrictions
    }
  }

  // 2. Detect from embedding referrer URL
  if (!lang && typeof document !== "undefined" && document.referrer) {
    const m = document.referrer.match(PATH_LANG_RE);
    if (m && dict[m[1].toLowerCase()]) lang = m[1].toLowerCase();
  }

  // 3. Detect from current window URL path
  if (!lang) {
    const path = window.location.pathname;
    const m = path.match(PATH_LANG_RE);
    if (m && dict[m[1].toLowerCase()]) lang = m[1].toLowerCase();
  }

  // 4. HTML lang attribute
  if (!lang || !dict[lang]) {
    let htmlLang = document.documentElement.lang || "";
    if (htmlLang) {
      htmlLang = htmlLang.split("-")[0].split("_")[0].toLowerCase();
      if (dict[htmlLang]) lang = htmlLang;
    }
  }

  // 5. Browser language
  if (!lang || !dict[lang]) {
    lang = (
      typeof navigator !== "undefined"
        ? (navigator.language ??
          (navigator as Navigator & { userLanguage?: string }).userLanguage ??
          "")
        : ""
    )
      .split("-")[0]
      .split("_")[0]
      .toLowerCase();
  }

  if (lang && dict[lang]) return lang;
  return dict["en"] ? "en" : null;
};

/**
 * BCP-47 tags for the Intl APIs (`Intl.NumberFormat`, `Date.prototype.toLocale*`).
 * A project short code is a valid tag for those, but `zh` carries no script
 * variant, so `dateStyle` + `timeStyle` can't pick one and ICU degrades to the
 * English fallback chain. Keep this separate from the table keys — `accept-
 * language` and `notation: "compact"` both take `zh` correctly.
 */
const INTL_LOCALES: Record<string, string> = ownDict({
  en: "en",
  zh: "zh-CN",
});

/** The Intl tag for a resolved locale code, or the code itself. */
const intlLocale = (code: string): string => INTL_LOCALES[code] ?? code;

/**
 * Resolve the active locale code from a component's CONFIG.
 * Uses explicit code when provided, otherwise auto-detects via URL/HTML/browser.
 * Mutates ``config.locale_code`` with the resolved code so subsequent calls
 * short-circuit without repeating the detection.
 */
const resolveLocaleCode = (config: LocaleConfig): string => {
  if (config.locale_code) return config.locale_code;
  const componentTablesByName = ownDict(window.foliplus.componentTables);
  const componentTables = ownDict(componentTablesByName[config.name ?? ""]);
  const tables = ownDict({ ...componentTables, ...config.locale_tables });
  config.locale_code = resolveLocaleKey(tables) ?? "en";
  return config.locale_code;
};

/**
 * Create a translator function for a component.
 * Merges common tables with component-specific tables (from the shared
 * ``window.foliplus.componentTables`` injection) and user-custom strings
 * (``config.locale_tables``).
 *
 * The common tables are an optional injection seam: pass them in to keep
 * the function pure, or omit them to fall back to the runtime global
 * (``window.foliplus.localeTables``).
 */
const createTranslator = (
  config: LocaleConfig,
  commonTables?: LocaleTables | null,
): ((key: string) => string) => {
  const name = config.name ?? "";
  const code = resolveLocaleCode(config);

  // Merge common + component built-in + custom tables
  const tables = ownDict(commonTables ?? window.foliplus.localeTables);
  const common = ownDict(tables[code]);
  const componentTables = ownDict(window.foliplus.componentTables);
  const componentTable = ownDict(componentTables[name]);
  const component = ownDict(componentTable[code] ?? componentTable["en"]);
  const custom = ownDict(ownDict(config.locale_tables)[code]);
  const table = ownDict({ ...common, ...component, ...custom });
  table["locale.code"] = code;

  return k => (table[k] !== undefined ? table[k] : k);
};

/**
 * Create a component-scoped translator that auto-prepends the component name
 * to every key. Callers write T("focus") instead of
 * _(`${CONFIG.name}.focus`).
 */
const createScopedTranslator = (
  config: LocaleConfig,
  base: (key: string) => string = createTranslator(config),
): ((key: string) => string) => {
  const name = config.name ?? "";
  return (k: string): string => base(`${name}.${k}`);
};

export { createTranslator, createScopedTranslator, intlLocale };
export type { LocaleTables };
