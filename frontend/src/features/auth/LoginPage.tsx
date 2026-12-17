import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, GraduationCap, KeyRound, Lock, Mail, ShieldCheck } from "lucide-react";
import { useTranslation } from "react-i18next";
import { getApiErrorMessage } from "../../api/client";
import { useAuth } from "../../app/AuthContext";
import { LanguageSwitcher } from "../../components/ui/LanguageSwitcher";
import type { AuthUser } from "../../types/lms";

export const LoginPage: React.FC = () => {
  const { login, completeMfaLogin } = useAuth();
  const { t } = useTranslation(["auth", "common"]);
  const navigate = useNavigate();
  const [email, setEmail] = useState("admin@lms.com");
  const [password, setPassword] = useState("");
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [useBackupCode, setUseBackupCode] = useState(false);
  const [mfaCode, setMfaCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const routeAfterAuth = (user: AuthUser) => {
    if (user.must_change_password) navigate("/change-password");
    else if (user.mfa_required && !user.mfa_enabled) navigate("/mfa-setup");
    else if (user.role === "super_admin" || user.role === "admin") navigate("/admin");
    else if (user.role === "teacher") navigate("/teacher");
    else navigate("/student");
  };

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const result = await login(email, password);
      if (result.mfaPendingToken) {
        setMfaToken(result.mfaPendingToken);
        setMfaCode("");
        setUseBackupCode(false);
        return;
      }
      if (result.user) {
        routeAfterAuth(result.user);
      }
    } catch (err) {
      setError(getApiErrorMessage(err, t("auth:login.invalidCredentials")));
    } finally {
      setSubmitting(false);
    }
  };

  const handleMfaSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mfaToken) return;
    setError(null);
    setSubmitting(true);
    try {
      const user = await completeMfaLogin(
        useBackupCode
          ? { mfa_token: mfaToken, backup_code: mfaCode.trim() }
          : { mfa_token: mfaToken, code: mfaCode.trim() }
      );
      routeAfterAuth(user);
    } catch (err) {
      setError(getApiErrorMessage(err, t("auth:login.invalidMfaCode")));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-100 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white rounded-2xl shadow-sm border border-slate-200 p-8">
        <div className="flex justify-end mb-4">
          <LanguageSwitcher />
        </div>

        <div className="flex items-center gap-3 mb-6">
          <div className="w-11 h-11 rounded-xl bg-indigo-600 text-white flex items-center justify-center">
            {mfaToken ? <ShieldCheck className="w-6 h-6" /> : <GraduationCap className="w-6 h-6" />}
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900">
              {mfaToken ? t("auth:login.mfaTitle") : t("auth:login.brandTitle")}
            </h1>
            <p className="text-sm text-slate-500">
              {mfaToken
                ? useBackupCode
                  ? t("auth:login.enterBackupCode")
                  : t("auth:login.enterTotpCode")
                : t("auth:login.subtitle")}
            </p>
          </div>
        </div>

        {error && (
          <div className="mb-4 rounded-lg bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-sm text-rose-700">
            {error}
          </div>
        )}

        {!mfaToken ? (
          <form onSubmit={handlePasswordSubmit} className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">
                {t("auth:login.emailLabel")}
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full pl-9 pr-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  placeholder={t("auth:login.emailPlaceholder")}
                />
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">
                {t("auth:login.passwordLabel")}
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full pl-9 pr-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  placeholder="••••••••"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white font-medium text-sm rounded-lg transition cursor-pointer"
            >
              {submitting ? t("auth:login.signingIn") : t("auth:login.signIn")}
            </button>

            <p className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-lg p-3 leading-relaxed">
              {t("auth:login.initialPasswordHint")}
            </p>
          </form>
        ) : (
          <form onSubmit={handleMfaSubmit} className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">
                {useBackupCode ? t("auth:login.backupCodeLabel") : t("auth:login.totpCodeLabel")}
              </label>
              <div className="relative">
                <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                <input
                  type="text"
                  required
                  autoFocus
                  autoComplete="one-time-code"
                  inputMode={useBackupCode ? "text" : "numeric"}
                  maxLength={useBackupCode ? 16 : 6}
                  value={mfaCode}
                  onChange={(e) =>
                    setMfaCode(
                      useBackupCode ? e.target.value.toUpperCase() : e.target.value.replace(/\D/g, "")
                    )
                  }
                  className="w-full pl-9 pr-3 py-2.5 border border-slate-300 rounded-lg text-base font-mono tracking-widest text-center focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  placeholder={useBackupCode ? "ABCD-EFGH" : "000000"}
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white font-medium text-sm rounded-lg transition cursor-pointer"
            >
              {submitting ? t("auth:login.verifying") : t("auth:login.verifyAndSignIn")}
            </button>

            <div className="flex items-center justify-between pt-1 text-xs">
              <button
                type="button"
                onClick={() => {
                  setMfaToken(null);
                  setMfaCode("");
                  setError(null);
                }}
                className="inline-flex items-center gap-1 text-slate-500 hover:text-slate-800 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> {t("common:back")}
              </button>
              <button
                type="button"
                onClick={() => {
                  setUseBackupCode((v) => !v);
                  setMfaCode("");
                  setError(null);
                }}
                className="text-indigo-600 hover:underline font-medium cursor-pointer"
              >
                {useBackupCode ? t("auth:login.useTotpCode") : t("auth:login.useBackupCode")}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
