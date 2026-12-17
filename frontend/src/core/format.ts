import i18n, { normalizeAppLanguage, type AppLanguage } from "./i18n";

const INTL_LOCALE_MAP: Record<AppLanguage, string> = {
  uz: "uz-UZ",
  ru: "ru-RU",
  en: "en-US",
};

export function getIntlLocale(lang?: string): string {
  return INTL_LOCALE_MAP[normalizeAppLanguage(lang ?? i18n.language)];
}

export function formatNumber(
  value: number | null | undefined,
  options?: Intl.NumberFormatOptions,
  lang?: string
): string {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num)) return "0";
  return new Intl.NumberFormat(getIntlLocale(lang), options).format(num);
}

/**
 * Formats UZS amounts using Intl.NumberFormat for active locale (uz-UZ / ru-RU / en-US)
 * with "so'm" currency suffix (e.g. "1 250 000 so'm").
 */
export function formatMoney(amount: number | null | undefined, lang?: string): string {
  const num = Number(amount ?? 0);
  if (!Number.isFinite(num)) return "0 so'm";
  const rounded = Math.round(num);
  const formatted = new Intl.NumberFormat(getIntlLocale(lang), {
    maximumFractionDigits: 0,
  })
    .format(rounded)
    .replace(/\u00A0|\u202F/g, " ");
  return `${formatted} so'm`;
}

export function formatDate(iso: string | Date | null | undefined, lang?: string): string {
  if (!iso) return "—";
  try {
    const d = iso instanceof Date ? iso : new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
    return new Intl.DateTimeFormat(getIntlLocale(lang), {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(d);
  } catch {
    return String(iso).slice(0, 10);
  }
}

export function formatDateTime(iso: string | Date | null | undefined, lang?: string): string {
  if (!iso) return "—";
  try {
    const d = iso instanceof Date ? iso : new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return new Intl.DateTimeFormat(getIntlLocale(lang), {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).format(d);
  } catch {
    return String(iso);
  }
}

export function formatTime(iso: string | Date | null | undefined, lang?: string): string {
  if (!iso) return "—";
  try {
    const d = iso instanceof Date ? iso : new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return new Intl.DateTimeFormat(getIntlLocale(lang), {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).format(d);
  } catch {
    return String(iso);
  }
}
