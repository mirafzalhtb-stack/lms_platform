import React from "react";
import { Navigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useAuth } from "./AuthContext";
import type { UserRole } from "../types/lms";

interface RoleGuardProps {
  allowed: UserRole[];
  children: React.ReactNode;
}

export const RoleGuard: React.FC<RoleGuardProps> = ({ allowed, children }) => {
  const { user, loading } = useAuth();
  const { t } = useTranslation("common");

  if (loading) {
    return <div className="min-h-screen flex items-center justify-center text-sm text-slate-500">{t("loading")}</div>;
  }
  if (!user) return <Navigate to="/login" replace />;
  if (user.must_change_password) return <Navigate to="/change-password" replace />;
  if (user.mfa_required && !user.mfa_enabled) return <Navigate to="/mfa-setup" replace />;
  if (!allowed.includes(user.role)) {
    const fallback =
      user.role === "super_admin" || user.role === "admin"
        ? "/admin"
        : user.role === "teacher"
          ? "/teacher"
          : "/student";
    return <Navigate to={fallback} replace />;
  }
  return <>{children}</>;
};
