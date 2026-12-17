import React from "react";
import { Globe } from "lucide-react";
import { useTranslation } from "react-i18next";
import { authApi } from "../../api/endpoints";
import { useAuth } from "../../app/AuthContext";
import {
  normalizeAppLanguage,
  setAppLanguage,
  type AppLanguage,
} from "../../core/i18n";

interface LanguageSwitcherProps {
  compact?: boolean;
}

const OPTIONS: Array<{ code: AppLanguage; short: string; label: string }> = [
  { code: "uz", short: "UZ", label: "O'zbek" },
  { code: "ru", short: "RU", label: "Русский" },
  { code: "en", short: "EN", label: "English" },
];

export const LanguageSwitcher: React.FC<LanguageSwitcherProps> = ({ compact = false }) => {
  const { i18n, t } = useTranslation("common");
  const auth = (() => {
    try {
      return useAuth();
    } catch {
      return null;
    }
  })();

  const active = normalizeAppLanguage(i18n.language);

  const handleChange = async (code: AppLanguage) => {
    setAppLanguage(code);
    if (auth?.user) {
      try {
        await authApi.updatePreferences(code);
      } catch {
        // local preference already applied
      }
    }
  };

  return (
    <div
      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 p-0.5"
      role="group"
      aria-label={t("language")}
    >
      <Globe className="w-3.5 h-3.5 text-slate-400 ml-1.5 mr-0.5 shrink-0" />
      {OPTIONS.map((opt) => {
        const isSelected = active === opt.code;
        return (
          <button
            key={opt.code}
            type="button"
            onClick={() => void handleChange(opt.code)}
            title={opt.label}
            className={`px-2 py-1 rounded-md text-[11px] font-semibold transition cursor-pointer ${
              isSelected
                ? "bg-white text-indigo-700 shadow-xs border border-slate-200/80"
                : "text-slate-500 hover:text-slate-800"
            }`}
          >
            {compact ? opt.short : opt.label}
          </button>
        );
      })}
    </div>
  );
};
