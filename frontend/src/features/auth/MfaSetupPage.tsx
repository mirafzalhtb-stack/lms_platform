import React, { useState } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import {
  CheckCircle2,
  Copy,
  Download,
  KeyRound,
  Lock,
  LogOut,
  Printer,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { getApiErrorMessage } from "../../api/client";
import { authApi } from "../../api/endpoints";
import { useAuth } from "../../app/AuthContext";
import { LanguageSwitcher } from "../../components/ui/LanguageSwitcher";
import { useToast } from "../../components/ui/ToastContext";
import { formatDateTime } from "../../core/format";

interface MfaSetupPageProps {
  /** When true, renders full-screen mandatory onboarding without AppShell (for admins without MFA). */
  standalone?: boolean;
}

export const MfaSetupPage: React.FC<MfaSetupPageProps> = ({ standalone = false }) => {
  const { user, loading, refreshProfile, logout } = useAuth();
  const { t } = useTranslation(["auth", "common", "nav"]);
  const { notify } = useToast();
  const navigate = useNavigate();

  const [setupData, setSetupData] = useState<{
    otpauth_uri: string;
    qr_data_url: string;
    manual_key: string;
  } | null>(null);
  const [verifyCode, setVerifyCode] = useState("");
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null);
  const [savedConfirmed, setSavedConfirmed] = useState(false);

  const [disablePassword, setDisablePassword] = useState("");
  const [disableCode, setDisableCode] = useState("");

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center text-sm text-slate-500">
        {t("common:loading")}
      </div>
    );
  }
  if (!user) return <Navigate to="/login" replace />;
  if (standalone && user.must_change_password) return <Navigate to="/change-password" replace />;
  if (standalone && user.mfa_enabled && !backupCodes) return <Navigate to="/" replace />;

  const startSetup = async () => {
    setError(null);
    setBusy(true);
    try {
      const res = await authApi.mfaSetup();
      setSetupData(res);
      setVerifyCode("");
    } catch (err) {
      setError(getApiErrorMessage(err, t("auth:mfa.setupStartError")));
    } finally {
      setBusy(false);
    }
  };

  const handleEnable = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await authApi.mfaEnable(
        verifyCode.trim(),
        localStorage.getItem("lms_refresh_token")
      );
      setBackupCodes(res.backup_codes);
      setSavedConfirmed(false);
      await refreshProfile();
      notify(t("auth:mfa.enabledToast"), "success");
    } catch (err) {
      setError(getApiErrorMessage(err, t("auth:login.invalidMfaCode")));
    } finally {
      setBusy(false);
    }
  };

  const handleDisable = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await authApi.mfaDisable({ password: disablePassword, code: disableCode.trim() });
      setDisablePassword("");
      setDisableCode("");
      setSetupData(null);
      setBackupCodes(null);
      await refreshProfile();
      notify(t("auth:mfa.disabledToast"), "success");
    } catch (err) {
      setError(getApiErrorMessage(err, t("auth:mfa.disableError")));
    } finally {
      setBusy(false);
    }
  };

  const handleCopyKey = async () => {
    if (!setupData) return;
    await navigator.clipboard.writeText(setupData.manual_key);
    notify(t("auth:mfa.keyCopied"), "success");
  };

  const handleDownloadCodes = () => {
    if (!backupCodes) return;
    const text = [
      t("auth:mfa.downloadHeader"),
      t("auth:mfa.downloadUser", { name: user.full_name, email: user.email }),
      t("auth:mfa.downloadDate", { date: formatDateTime(new Date()) }),
      "",
      ...backupCodes.map((c, i) => `${i + 1}. ${c}`),
      "",
      t("auth:mfa.downloadWarning"),
    ].join("\n");
    const blob = new Blob([text], { type: "text/plain;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `lms-mfa-backup-codes-${user.email.split("@")[0]}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleFinishAfterBackupCodes = () => {
    setBackupCodes(null);
    setSetupData(null);
    if (user.role === "super_admin" || user.role === "admin") navigate("/admin", { replace: true });
    else if (user.role === "teacher") navigate("/teacher", { replace: true });
    else navigate("/student", { replace: true });
  };

  const card = (
    <div className="w-full max-w-xl bg-white rounded-2xl shadow-sm border border-slate-200 p-6 sm:p-8 space-y-5">
      {standalone && (
        <div className="flex justify-end">
          <LanguageSwitcher />
        </div>
      )}

      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900">
              {t("auth:mfa.title")}
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              {t("auth:mfa.subtitle")}
            </p>
          </div>
        </div>
        {standalone && (
          <button
            type="button"
            onClick={() => void logout()}
            className="p-2 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
            title={t("nav:logout")}
            aria-label={t("nav:logout")}
          >
            <LogOut className="w-4 h-4" />
          </button>
        )}
      </div>

      {user.mfa_required && !user.mfa_enabled && (
        <div className="rounded-xl bg-amber-50 border border-amber-200 p-3.5 text-xs text-amber-900 flex items-start gap-2.5">
          <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <b>{t("auth:mfa.mandatoryLabel")}</b> {t("auth:mfa.mandatoryDesc")}
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-lg bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-sm text-rose-700">
          {error}
        </div>
      )}

      {/* Stage 3: Backup codes shown ONCE right after enabling */}
      {backupCodes ? (
        <div className="space-y-4">
          <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-4 text-xs text-emerald-900 space-y-1">
            <div className="font-bold flex items-center gap-1.5 text-sm">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              {t("auth:mfa.enabledBannerTitle")}
            </div>
            <p>{t("auth:mfa.backupCodesNotice")}</p>
          </div>

          <div className="grid grid-cols-2 gap-2 p-4 bg-slate-50 border border-slate-200 rounded-xl font-mono text-sm text-center">
            {backupCodes.map((code) => (
              <div
                key={code}
                className="py-1.5 px-2 bg-white rounded-lg border border-slate-200 font-bold text-slate-800 tracking-wider"
              >
                {code}
              </div>
            ))}
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleDownloadCodes}
              className="flex-1 py-2 px-3 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" /> {t("auth:mfa.downloadTxt")}
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="flex-1 py-2 px-3 bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" /> {t("auth:mfa.print")}
            </button>
          </div>

          <label className="flex items-start gap-2.5 p-3 rounded-xl border border-indigo-200 bg-indigo-50/60 text-xs text-slate-800 cursor-pointer">
            <input
              type="checkbox"
              checked={savedConfirmed}
              onChange={(e) => setSavedConfirmed(e.target.checked)}
              className="mt-0.5 rounded border-slate-300 text-indigo-600"
            />
            <span>
              <b>{t("auth:mfa.confirmSavedBold")}</b> {t("auth:mfa.confirmSavedRest")}
            </span>
          </label>

          <button
            type="button"
            disabled={!savedConfirmed}
            onClick={handleFinishAfterBackupCodes}
            className="w-full py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white rounded-lg text-sm font-semibold cursor-pointer"
          >
            {t("auth:mfa.continue")}
          </button>
        </div>
      ) : user.mfa_enabled ? (
        /* Already enabled view */
        <div className="space-y-5">
          <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-4 flex items-center gap-3 text-sm text-emerald-900">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
            <div>
              <div className="font-bold">{t("auth:mfa.activeTitle")}</div>
              <div className="text-xs text-emerald-800 mt-0.5">
                {t("auth:mfa.activeDesc")}
              </div>
            </div>
          </div>

          {user.mfa_required ? (
            <p className="text-xs text-slate-500">
              {t("auth:mfa.mandatoryResetHint")}
            </p>
          ) : (
            <form onSubmit={handleDisable} className="space-y-3 pt-2 border-t border-slate-200">
              <h2 className="text-sm font-bold text-slate-900">{t("auth:mfa.disableTitle")}</h2>
              <p className="text-xs text-slate-500">
                {t("auth:mfa.disableDesc")}
              </p>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t("auth:changePassword.currentPassword")}
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                  <input
                    type="password"
                    required
                    value={disablePassword}
                    onChange={(e) => setDisablePassword(e.target.value)}
                    className="w-full pl-9 pr-3 py-2 border border-slate-300 rounded-lg text-sm"
                    placeholder="••••••••"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {t("auth:mfa.currentCodeLabel")}
                </label>
                <div className="relative">
                  <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                  <input
                    type="text"
                    required
                    inputMode="numeric"
                    maxLength={6}
                    value={disableCode}
                    onChange={(e) => setDisableCode(e.target.value.replace(/\D/g, ""))}
                    className="w-full pl-9 pr-3 py-2 border border-slate-300 rounded-lg text-sm font-mono tracking-widest"
                    placeholder="000000"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white rounded-lg text-xs font-semibold cursor-pointer"
              >
                {busy ? t("auth:mfa.disabling") : t("auth:mfa.disableButton")}
              </button>
            </form>
          )}
        </div>
      ) : !setupData ? (
        /* Stage 1: Ready to generate QR */
        <div className="space-y-4">
          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600 space-y-2">
            <div className="font-semibold text-slate-800 flex items-center gap-1.5">
              <Smartphone className="w-4 h-4 text-indigo-600" /> {t("auth:mfa.howToConnect")}
            </div>
            <ol className="list-decimal list-inside space-y-1">
              <li>{t("auth:mfa.step1")}</li>
              <li>{t("auth:mfa.step2")}</li>
              <li>{t("auth:mfa.step3")}</li>
            </ol>
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={() => void startSetup()}
            className="w-full py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-lg text-sm font-semibold cursor-pointer"
          >
            {busy ? t("auth:mfa.generatingQr") : t("auth:mfa.startSetup")}
          </button>
        </div>
      ) : (
        /* Stage 2: Scan QR + verify 6-digit code */
        <form onSubmit={handleEnable} className="space-y-4">
          <div className="flex flex-col items-center p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-3">
            <img
              src={setupData.qr_data_url}
              alt={t("auth:mfa.qrAlt")}
              className="w-48 h-48 rounded-lg border border-slate-200 bg-white p-2"
            />
            <div className="w-full">
              <div className="text-[11px] text-slate-500 mb-1 text-center">
                {t("auth:mfa.manualKeyHint")}
              </div>
              <div className="flex items-center gap-2 bg-white border border-slate-300 rounded-lg px-3 py-2">
                <code className="flex-1 text-xs font-mono text-slate-800 break-all select-all">
                  {setupData.manual_key}
                </code>
                <button
                  type="button"
                  onClick={() => void handleCopyKey()}
                  className="p-1.5 rounded text-slate-500 hover:text-indigo-600 hover:bg-slate-100 cursor-pointer"
                  title={t("common:copy")}
                  aria-label={t("common:copy")}
                >
                  <Copy className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">
              {t("auth:mfa.verifyCodeLabel")}
            </label>
            <input
              type="text"
              required
              autoFocus
              inputMode="numeric"
              maxLength={6}
              value={verifyCode}
              onChange={(e) => setVerifyCode(e.target.value.replace(/\D/g, ""))}
              className="w-full px-3 py-2.5 border border-slate-300 rounded-lg text-base font-mono tracking-widest text-center focus:outline-none focus:ring-2 focus:ring-indigo-500"
              placeholder="000000"
            />
          </div>

          <button
            type="submit"
            disabled={busy || verifyCode.length !== 6}
            className="w-full py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-lg text-sm font-semibold cursor-pointer"
          >
            {busy ? t("auth:login.verifying") : t("auth:mfa.verifyAndEnable")}
          </button>
        </form>
      )}
    </div>
  );

  if (standalone) {
    return (
      <div className="min-h-screen bg-slate-100 flex items-center justify-center p-4">{card}</div>
    );
  }
  return <div className="flex justify-center py-4">{card}</div>;
};
