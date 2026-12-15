import React, { createContext, useContext, useEffect, useState } from "react";
import { authApi } from "../api/endpoints";
import type { AuthUser } from "../types/lms";

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<AuthUser>;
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

  const login = async (email: string, password: string) => {
    const tokens = await authApi.login(email, password);
    localStorage.setItem("lms_access_token", tokens.access_token);
    localStorage.setItem("lms_refresh_token", tokens.refresh_token);
    const me = await authApi.me();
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
    <AuthContext.Provider value={{ user, loading, login, logout, refreshProfile }}>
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
