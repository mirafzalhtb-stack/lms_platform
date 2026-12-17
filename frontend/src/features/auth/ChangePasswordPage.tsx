import React, { useState } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { KeyRound, Lock, LogOut, ShieldAlert } from "lucide-react";
import { useTranslation } from "react-i18next";
import { getApiErrorMessage } from "../../api/client";
import { authApi } from "../../api/endpoints";
import { useAuth } from "../../app/AuthContext";
import { LanguageSwitcher } from "../../components/ui/LanguageSwitcher";

export const ChangePasswordPage: React.FC = () => {
  const { user, loading, refreshProfile, logout } = useAuth();
  const { t } = useTranslation(["auth", "common", "nav"]);
  const navigate = useNavigate();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center text-sm text-slate-500">
        {t("common:loading")}
      </div>
    );
  }
  if (!user) return <Navigate to="/login" replace />;
  if (!user.must_change_password) return <Navigate to="/" replace />;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (newPassword !== confirmPassword) {
      setError(t("auth:changePassword.mismatch"));
      return;
    }
    if (newPassword.length < 8) {
      setError(t("auth:changePassword.minLength"));
      return;
    }

    setSubmitting(true);
    try {
      await authApi.changePassword({
        current_password: currentPassword,
        new_password: newPassword,
        current_refresh_token: localStorage.getItem("lms_refresh_token"),
      });
      await refreshProfile();
      if (user.mfa_required && !user.mfa_enabled) navigate("/mfa-setup", { replace: true });
      else if (user.role === "super_admin" || user.role === "admin") navigate("/admin", { replace: true });
      else if (user.role === "teacher") navigate("/teacher", { replace: true });
      else navigate("/student", { replace: true });
    } catch (err) {
      setError(getApiErrorMessage(err, t("auth:changePassword.error")));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-100 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white rounded-2xl shadow-sm border border-slate-200 p-8 space-y-5">
        <div className="flex justify-end">
          <LanguageSwitcher />
        </div>

        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-amber-500 text-white flex items-center justify-center shrink-0">
              <KeyRound className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-xl font-bold text-slate-900">{t("auth:changePassword.title")}</h1>
              <p className="text-xs text-slate-500 mt-0.5">
                {t("auth:changePassword.subtitle")}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void logout()}
            className="p-2 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
            title={t("nav:logout")}
            aria-label={t("nav:logout")}
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>

        <div className="rounded-lg bg-slate-50 border border-slate-200 px-3.5 py-2.5 text-xs text-slate-600">
          {t("auth:changePassword.userLabel")}{" "}
          <strong className="text-slate-900">{user.full_name}</strong> ({user.email})
        </div>

        {error && (
          <div className="rounded-lg bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-sm text-rose-700 flex items-start gap-2">
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">
              {t("auth:changePassword.currentPassword")}
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
              <input
                type="password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="w-full pl-9 pr-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                placeholder={t("auth:changePassword.currentPasswordPlaceholder")}
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">
              {t("auth:changePassword.newPassword")}
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
              <input
                type="password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="w-full pl-9 pr-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                placeholder={t("auth:changePassword.newPasswordPlaceholder")}
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">
              {t("auth:changePassword.confirmPassword")}
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
              <input
                type="password"
                required
                minLength={8}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="w-full pl-9 pr-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                placeholder={t("auth:changePassword.confirmPasswordPlaceholder")}
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white font-medium text-sm rounded-lg transition cursor-pointer"
          >
            {submitting ? t("common:saving") : t("auth:changePassword.saveButton")}
          </button>
        </form>

        <div className="rounded-xl bg-amber-50 border border-amber-200 p-3.5 text-xs text-amber-900 space-y-1">
          <div className="font-semibold">{t("auth:changePassword.rulesTitle")}</div>
          <ul className="list-disc pl-4 space-y-0.5 text-amber-800">
            <li>{t("auth:changePassword.rules.minLength")}</li>
            <li>{t("auth:changePassword.rules.lettersAndNumbers")}</li>
            <li>{t("auth:changePassword.rules.notInitial")}</li>
            <li>{t("auth:changePassword.rules.noPhone")}</li>
          </ul>
        </div>
      </div>
    </div>
  );
};
