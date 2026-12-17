import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, GraduationCap, KeyRound, Lock, Mail, ShieldCheck } from "lucide-react";
import { getApiErrorMessage } from "../../api/client";
import { useAuth } from "../../app/AuthContext";
import type { AuthUser } from "../../types/lms";

export const LoginPage: React.FC = () => {
  const { login, completeMfaLogin } = useAuth();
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
      setError(getApiErrorMessage(err, "Invalid email or password."));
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
      setError(getApiErrorMessage(err, "Tasdiqlash kodi noto'g'ri."));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-100 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white rounded-2xl shadow-sm border border-slate-200 p-8">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-11 h-11 rounded-xl bg-indigo-600 text-white flex items-center justify-center">
            {mfaToken ? <ShieldCheck className="w-6 h-6" /> : <GraduationCap className="w-6 h-6" />}
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900">
              {mfaToken ? "Ikki bosqichli tasdiqlash" : "LMS Platform"}
            </h1>
            <p className="text-sm text-slate-500">
              {mfaToken
                ? useBackupCode
                  ? "Bir martalik zaxira kodni kiriting"
                  : "Authenticator ilovasidagi 6 xonali kodni kiriting"
                : "Sign in to your role workspace"}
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
              <label className="block text-sm font-medium text-slate-700 mb-1">Email</label>
              <div className="relative">
                <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full pl-9 pr-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  placeholder="you@lms.com"
                />
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Password</label>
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
              {submitting ? "Signing in..." : "Sign in"}
            </button>

            <p className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-lg p-3 leading-relaxed">
              Boshlang&apos;ich parol: Familiya va ism bosh harflari + telefon raqamingizning oxirgi 9
              raqami (masalan: Ks901234567)
            </p>
          </form>
        ) : (
          <form onSubmit={handleMfaSubmit} className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">
                {useBackupCode ? "Zaxira kod (Backup code)" : "6 xonali tasdiqlash kodi"}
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
              {submitting ? "Tekshirilmoqda..." : "Tasdiqlash va kirish"}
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
                <ArrowLeft className="w-3.5 h-3.5" /> Orqaga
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
                {useBackupCode ? "Authenticator kodi orqali kirish" : "Zaxira koddan foydalanish"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
