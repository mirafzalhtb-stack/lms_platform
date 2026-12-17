import React, { createContext, useContext, useEffect, useState } from "react";
import { authApi } from "../api/endpoints";
import i18n, { normalizeAppLanguage, setAppLanguage } from "../core/i18n";
import type { AuthUser } from "../types/lms";

export interface LoginResult {
  user?: AuthUser;
  mfaPendingToken?: string;
}

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<LoginResult>;
  completeMfaLogin: (payload: { mfa_token: string; code?: string; backup_code?: string }) => Promise<AuthUser>;
  logout: () => Promise<void>;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshProfile = async () => {
    const token = localStorage.getItem("lms_access_token");
    if (!token) {
      setUser(null);
      setLoading(false);
      return;
    }
    try {
      const me = await authApi.me();
      if (me.preferred_language) {
        setAppLanguage(normalizeAppLanguage(me.preferred_language));
      }
      setUser(me);
    } catch {
      localStorage.removeItem("lms_access_token");
      localStorage.removeItem("lms_refresh_token");
      setUser(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refreshProfile();
  }, []);

  const login = async (email: string, password: string): Promise<LoginResult> => {
    const tokens = await authApi.login(email, password);
    if (tokens.mfa_required && tokens.mfa_token) {
      return { mfaPendingToken: tokens.mfa_token };
    }
    if (!tokens.access_token || !tokens.refresh_token) {
      throw new Error(i18n.t("errors:UNAUTHORIZED"));
    }
    localStorage.setItem("lms_access_token", tokens.access_token);
    localStorage.setItem("lms_refresh_token", tokens.refresh_token);
    const me = await authApi.me();
    if (me.preferred_language) {
      setAppLanguage(normalizeAppLanguage(me.preferred_language));
    }
    setUser(me);
    return { user: me };
  };

  const completeMfaLogin = async (payload: {
    mfa_token: string;
    code?: string;
    backup_code?: string;
  }): Promise<AuthUser> => {
    const tokens = await authApi.mfaVerify(payload);
    localStorage.setItem("lms_access_token", tokens.access_token);
    localStorage.setItem("lms_refresh_token", tokens.refresh_token);
    const me = await authApi.me();
    if (me.preferred_language) {
      setAppLanguage(normalizeAppLanguage(me.preferred_language));
    }
    setUser(me);
    return me;
  };

  const logout = async () => {
    const refresh = localStorage.getItem("lms_refresh_token");
    if (refresh) {
      await authApi.logout(refresh).catch(() => undefined);
    }
    localStorage.removeItem("lms_access_token");
    localStorage.removeItem("lms_refresh_token");
    setUser(null);
  };

  return (
    <AuthContext.Provider value={{ user, loading, login, completeMfaLogin, logout, refreshProfile }}>
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside AuthProvider");
  }
  return ctx;
}
