import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

export type Language = "en" | "zh-CN" | "zh-TW";
export type LanguagePreference = Language | "auto";
export const LANGUAGE_NAMES: Record<Language, string> = { en: "English", "zh-CN": "简体中文", "zh-TW": "繁體中文" };

const STORAGE_KEY = "rove.language";
// English text is the key. A missing entry simply shows the English text.
// Translations load only for someone who uses them, so the English panel never parses them.
const dictionaries: Partial<Record<Language, Record<string, string>>> = { en: {} };
const loaders: Record<Exclude<Language, "en">, () => Promise<{ default: Record<string, string> }>> = {
  "zh-CN": () => import("./locales/zh-CN"),
  "zh-TW": () => import("./locales/zh-TW"),
};
export async function loadLanguage(language: Language) {
  if (!dictionaries[language] && language !== "en") dictionaries[language] = (await loaders[language]()).default;
}

export function readPreference(): LanguagePreference {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved === "en" || saved === "zh-CN" || saved === "zh-TW" ? saved : "auto";
  } catch {
    return "auto";
  }
}
export function resolveLanguage(preference: LanguagePreference, browser = typeof navigator === "undefined" ? "en" : navigator.language): Language {
  if (preference !== "auto") return preference;
  const lower = browser.toLowerCase();
  if (/^zh-(tw|hk|mo|hant)/.test(lower)) return "zh-TW";
  return lower.startsWith("zh") ? "zh-CN" : "en";
}

export function translate(language: Language, text: string, vars?: Record<string, string | number>): string {
  const template = dictionaries[language]?.[text] ?? text;
  return vars ? template.replace(/\{(\w+)\}/g, (match, name) => (name in vars ? String(vars[name]) : match)) : template;
}

type Value = { language: Language; preference: LanguagePreference; setPreference: (preference: LanguagePreference) => void };
const I18nContext = createContext<Value>({ language: "en", preference: "auto", setPreference: () => {} });

export function I18nProvider({ children }: { children: ReactNode }) {
  const [preference, setPreferenceState] = useState<LanguagePreference>(readPreference);
  const wanted = resolveLanguage(preference);
  // The language on screen: the wanted one once its translation is loaded. A switch keeps the page
  // (and where you are in it) in the old language for the moment the new one takes to load.
  const [language, setLanguage] = useState<Language | undefined>(() => (dictionaries[wanted] ? wanted : undefined));
  useEffect(() => {
    if (dictionaries[wanted]) return setLanguage(wanted);
    let live = true;
    const show = () => live && setLanguage(wanted);
    void loadLanguage(wanted).then(show, show);
    return () => {
      live = false;
    };
  }, [wanted]);
  useEffect(() => {
    if (language) document.documentElement.lang = language;
  }, [language]);
  const value = useMemo<Value>(
    () => ({
      language: language ?? "en",
      preference,
      setPreference: (next) => {
        try {
          localStorage.setItem(STORAGE_KEY, next);
        } catch {
          /* The choice still applies for this session. */
        }
        setPreferenceState(next);
      },
    }),
    [language, preference],
  );
  // At start-up, wait the moment it takes to read the translation rather than flash English first.
  return language ? <I18nContext.Provider value={value}>{children}</I18nContext.Provider> : null;
}

/** `const t = useT(); t("Back to chat"); t("{count} actions", { count })` */
export function useT() {
  const { language } = useContext(I18nContext);
  return useMemo(() => (text: string, vars?: Record<string, string | number>) => translate(language, text, vars), [language]);
}
export function useLanguage() {
  return useContext(I18nContext);
}
