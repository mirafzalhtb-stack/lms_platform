import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import uz from "../locales/uz.json";
import ru from "../locales/ru.json";
import en from "../locales/en.json";

export type AppLanguage = "uz" | "ru" | "en";
export const SUPPORTED_LANGUAGES: AppLanguage[] = ["uz", "ru", "en"];
export const LANGUAGE_STORAGE_KEY = "lms_lang";

export function normalizeAppLanguage(raw: string | null | undefined): AppLanguage {
  if (!raw) return "uz";
  const base = raw.toLowerCase().split("-")[0];
  if (base === "ru" || base === "en" || base === "uz") return base;
  return "uz";
}

function getInitialLanguage(): AppLanguage {
  try {
    const saved = localStorage.getItem(LANGUAGE_STORAGE_KEY);
    if (saved) return normalizeAppLanguage(saved);
  } catch {
    // ignore storage errors
  }
  return "uz";
}

const initialLang = getInitialLanguage();

void i18n.use(initReactI18next).init({
  resources: {
    uz,
    ru,
    en,
  },
  lng: initialLang,
  fallbackLng: "uz",
  defaultNS: "common",
  ns: Object.keys(uz),
  interpolation: {
    escapeValue: false,
  },
});

if (typeof document !== "undefined") {
  document.documentElement.lang = initialLang;
}

i18n.on("languageChanged", (lng) => {
  const norm = normalizeAppLanguage(lng);
  if (typeof document !== "undefined") {
    document.documentElement.lang = norm;
  }
  try {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, norm);
  } catch {
    // ignore storage errors
  }
});

export function setAppLanguage(lang: AppLanguage): void {
  const norm = normalizeAppLanguage(lang);
  try {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, norm);
  } catch {
    // ignore
  }
  if (typeof document !== "undefined") {
    document.documentElement.lang = norm;
  }
  if (i18n.language !== norm) {
    void i18n.changeLanguage(norm);
  }
}

export default i18n;
