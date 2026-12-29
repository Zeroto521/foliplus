// platform/locale — Locale resolution for the foliplus runtime.
import { ownDict } from "./protoSafe.js";
import type { LocaleTables } from "./type.js";

// Locale resolution for the foliplus runtime.
//
// Detects the browser language and selects a locale table from the
// component tables injected once per map (`window.foliplus.componentTables`).
// CONFIG.localeTables carries only user-custom strings (from LocaleConfig.from_json).

/** The one URL-path language marker: /en/ or /zh/ in a path or referrer. */
const PATH_LANG_RE = /\/(en|zh)\//i;

/** The CONFIG fields locale resolution reads. Structural rather than the flat
 *  ComponentConfig: a generated Config<Name> carries these fields but not the
 *  flat index signature, so it must fit this contract without a cast. */
type LocaleConfig = {
  name?: string;
  localeTables?: LocaleTables;
  localeCode?: string;
};

/**
 * Resolve the active language key by checking (in order): parent iframe path,
 * referrer URL, document URL path, HTML lang attribute, and browser language.
 * Defaults to `en` when no table matches.
 *
 * Returns the key, not the table: no built-in table carries a `locale.code`
 * header, so the language is the key the table was injected under. An explicit
 * CONFIG code is handled by `resolveLocaleCode` before detection runs.
 *
 * Internal to this module: only `createTranslator`'s key parsing uses it, so
 * it stays unexported and does not widen the public locale surface.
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
 * Mutates ``config.localeCode`` with the resolved code so subsequent calls
 * short-circuit without repeating the detection.
 */
const resolveLocaleCode = (config: LocaleConfig): string => {
  if (config.localeCode) return config.localeCode;
  const componentTablesByName = ownDict(window.foliplus.componentTables);
  const componentTables = ownDict(componentTablesByName[config.name ?? ""]);
  const custom = ownDict(config.localeTables);
  const tables = ownDict({ ...componentTables, ...custom });
  const key = resolveLocaleKey(tables);
  // A built-in component table carries no header, so its injected key is the
  // language. A custom table is external data with no filename convention:
  // its own locale.code stays its identity, and it wins for the probed key.
  const customCode = key === null ? undefined : ownDict(custom[key])["locale.code"];
  config.localeCode = customCode ?? key ?? "en";
  return config.localeCode;
};

/**
 * Create a translator function for a component.
 * Merges common tables with component-specific tables (from the shared
 * ``window.foliplus.componentTables`` injection) and user-custom strings
 * (``config.localeTables``).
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
  const custom = ownDict(ownDict(config.localeTables)[code]);
  const table = ownDict({ ...common, ...component, ...custom });
  table["locale.code"] = code;

  return k => (table[k] !== undefined ? table[k] : k);
};

/**
 * Create a component-scoped translator that auto-prepends the component name
 * to every key. Callers write translate("focus") instead of
 * _(`${CONFIG.name}.focus`).
 */
const createScopedTranslator = (
  config: LocaleConfig,
  base: (key: string) => string = createTranslator(config),
): ((key: string) => string) => {
  const name = config.name ?? "";
  return (k: string): string => base(`${name}.${k}`);
};

export { createTranslator, createScopedTranslator, intlLocale, resolveLocaleCode };
export type { LocaleTables };
