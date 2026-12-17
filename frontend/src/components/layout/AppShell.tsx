import React, { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  BarChart3,
  Bell,
  BookCopy,
  BookMarked,
  BookOpen,
  CalendarDays,
  ChevronRight,
  ClipboardList,
  Code2,
  Database,
  FileClock,
  GraduationCap,
  LayoutDashboard,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  ShieldCheck,
  Trophy,
  Users,
  Wallet,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { centerApi } from "../../api/endpoints";
import { useAuth } from "../../app/AuthContext";
import { LanguageSwitcher } from "../ui/LanguageSwitcher";

const ROLE_COLORS = {
  super_admin: "text-purple-600",
  admin: "text-indigo-600",
  teacher: "text-blue-600",
  student: "text-emerald-600",
};

export const AppShell: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, logout } = useAuth();
  const { t } = useTranslation(["nav", "common"]);
  const location = useLocation();
  const navigate = useNavigate();
  const [unreadCount, setUnreadCount] = useState(0);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [desktopSidebarHidden, setDesktopSidebarHidden] = useState(false);

  useEffect(() => {
    setMobileMenuOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMobileMenuOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mobileMenuOpen]);

  useEffect(() => {
    if (!user || user.must_change_password) return;
    void centerApi
      .listAnnouncements()
      .then((res) => setUnreadCount(res.unread_count))
      .catch(() => undefined);
  }, [user?.id, location.pathname]);

  if (!user) return <>{children}</>;

  const navSections =
    user.role === "super_admin" || user.role === "admin"
      ? [
          {
            key: "adminPanel",
            heading: t("nav:headings.adminPanel"),
            items: [
              {
                to: "/admin",
                label:
                  user.role === "super_admin"
                    ? t("nav:items.superAdminPanel")
                    : t("nav:items.adminPanel"),
                icon: ShieldCheck,
              },
              { to: "/finance", label: t("nav:items.finance"), icon: Wallet },
              { to: "/requests", label: t("nav:items.requests"), icon: ClipboardList },
              { to: "/notifications", label: t("nav:items.notifications"), icon: Bell },
              { to: "/security", label: t("nav:items.security"), icon: ShieldCheck },
            ],
          },
          {
            key: "contentControl",
            heading: t("nav:headings.contentControl"),
            items: [
              { to: "/courses", label: t("nav:items.courses"), icon: BookCopy },
              { to: "/schedule", label: t("nav:items.schedule"), icon: CalendarDays },
              { to: "/analytics", label: t("nav:items.analytics"), icon: BarChart3 },
              ...(user.role === "super_admin"
                ? [
                    { to: "/quiz-bank", label: t("nav:items.quizBank"), icon: Database },
                    { to: "/templates", label: t("nav:items.templates"), icon: BookMarked },
                    { to: "/audit-logs", label: t("nav:items.auditLogs"), icon: FileClock },
                  ]
                : []),
            ],
          },
        ]
      : user.role === "teacher"
        ? [
            {
              key: "classes",
              heading: t("nav:headings.classes"),
              items: [
                { to: "/teacher", label: t("nav:items.myGroups"), icon: LayoutDashboard },
                { to: "/schedule", label: t("nav:items.schedule"), icon: CalendarDays },
                { to: "/analytics", label: t("nav:items.analytics"), icon: BarChart3 },
              ],
            },
            {
              key: "contentBase",
              heading: t("nav:headings.contentBase"),
              items: [
                { to: "/courses", label: t("nav:items.courses"), icon: BookCopy },
                { to: "/quiz-bank", label: t("nav:items.quizBank"), icon: Database },
                { to: "/templates", label: t("nav:items.templates"), icon: BookMarked },
              ],
            },
            {
              key: "communication",
              heading: t("nav:headings.communication"),
              items: [
                { to: "/requests", label: t("nav:items.requests"), icon: ClipboardList },
                { to: "/notifications", label: t("nav:items.notifications"), icon: Bell },
                { to: "/security", label: t("nav:items.security"), icon: ShieldCheck },
              ],
            },
          ]
        : [
            {
              key: "learning",
              heading: t("nav:headings.learning"),
              items: [
                { to: "/student", label: t("nav:items.myCourses"), icon: BookOpen },
                { to: "/student/leaderboard", label: t("nav:items.leaderboard"), icon: Trophy },
                { to: "/schedule", label: t("nav:items.schedule"), icon: CalendarDays },
              ],
            },
            {
              key: "requestsAnnouncements",
              heading: t("nav:headings.requestsAnnouncements"),
              items: [
                { to: "/requests", label: t("nav:items.myRequests"), icon: ClipboardList },
                { to: "/notifications", label: t("nav:items.notifications"), icon: Bell },
                { to: "/security", label: t("nav:items.security"), icon: ShieldCheck },
              ],
            },
          ];

  const roleMeta = {
    label: t(`nav:roles.${user.role}`),
    color: ROLE_COLORS[user.role],
  };

  const breadcrumbTitle = location.pathname.startsWith("/courses")
    ? t("nav:breadcrumbs.courses")
    : location.pathname.startsWith("/schedule")
      ? t("nav:breadcrumbs.schedule")
      : location.pathname.startsWith("/requests")
        ? t("nav:breadcrumbs.requests")
        : location.pathname.startsWith("/notifications")
          ? t("nav:breadcrumbs.notifications")
          : location.pathname.startsWith("/analytics")
            ? t("nav:breadcrumbs.analytics")
            : location.pathname.startsWith("/quiz-bank")
              ? t("nav:breadcrumbs.quizBank")
              : location.pathname.startsWith("/templates")
                ? t("nav:breadcrumbs.templates")
                : location.pathname.startsWith("/finance")
                  ? t("nav:breadcrumbs.finance")
                  : location.pathname.startsWith("/audit-logs")
                    ? t("nav:breadcrumbs.auditLogs")
                    : location.pathname.startsWith("/security")
                      ? t("nav:breadcrumbs.security")
                      : location.pathname.startsWith("/student/leaderboard")
                        ? t("nav:breadcrumbs.leaderboard")
                        : location.pathname.startsWith("/admin")
                          ? t("nav:breadcrumbs.admin")
                          : location.pathname.startsWith("/teacher")
                            ? t("nav:breadcrumbs.teacher")
                            : t("nav:breadcrumbs.student");

  return (
    <div className="min-h-screen flex bg-[#f6f8fc] text-slate-900">
      {/* Mobile Backdrop */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-950/50 backdrop-blur-[1px] lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Dark Navy Sidebar (off-canvas drawer on mobile, collapsible on desktop) */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 w-64 lg:w-60 bg-[#0b1120] text-slate-300 flex flex-col shrink-0 border-r border-slate-800/80 transition-transform duration-200 ease-out ${
          mobileMenuOpen ? "translate-x-0 shadow-2xl" : "-translate-x-full"
        } ${
          desktopSidebarHidden
            ? "lg:-translate-x-full lg:fixed"
            : "lg:static lg:translate-x-0"
        }`}
      >
        <div className="h-14 px-4 flex items-center justify-between gap-2 border-b border-slate-800/80">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-blue-600 text-white flex items-center justify-center shadow-sm shrink-0">
              <GraduationCap className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="font-semibold text-xs text-white truncate">{t("nav:brand.title")}</div>
              <div className="text-[10px] text-slate-400 truncate">{t("nav:brand.subtitle")}</div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="lg:hidden p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition cursor-pointer"
            aria-label={t("nav:closeMenu")}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <nav className="flex-1 p-3 space-y-5 overflow-y-auto">
          {navSections.map((sec) => (
            <div key={sec.key} className="space-y-1">
              <div className="px-2.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                {sec.heading}
              </div>
              {sec.items.map((item) => {
                const Icon = item.icon;
                const active =
                  item.to === "/student"
                    ? location.pathname === "/student" ||
                      location.pathname.startsWith("/student/groups") ||
                      location.pathname.startsWith("/student/assignments")
                    : location.pathname.startsWith(item.to);
                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    onClick={() => setMobileMenuOpen(false)}
                    className={`flex items-center gap-2.5 px-3 py-2.5 lg:py-2 rounded-lg text-xs font-medium transition ${
                      active
                        ? "bg-blue-600/20 text-blue-400 border border-blue-500/30"
                        : "text-slate-300 hover:bg-slate-800/70 hover:text-white"
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </Link>
                );
              })}
            </div>
          ))}

          {user.role === "teacher" && user.features && (
            <div className="pt-4 border-t border-slate-800/80 px-2.5 space-y-2">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                {t("nav:permittedModules.heading")}
              </div>
              <div className="space-y-1.5 text-[11px]">
                <div className="flex items-center justify-between text-slate-400">
                  <span className="flex items-center gap-1.5">
                    <Code2 className="w-3.5 h-3.5" /> {t("nav:permittedModules.python")}
                  </span>
                  <span className={user.features.python_compiler_enabled ? "text-emerald-400" : "text-slate-600"}>
                    {user.features.python_compiler_enabled
                      ? t("nav:permittedModules.on")
                      : t("nav:permittedModules.off")}
                  </span>
                </div>
                <div className="flex items-center justify-between text-slate-400">
                  <span className="flex items-center gap-1.5">
                    <BookOpen className="w-3.5 h-3.5" /> {t("nav:permittedModules.ielts")}
                  </span>
                  <span className={user.features.ielts_module_enabled ? "text-emerald-400" : "text-slate-600"}>
                    {user.features.ielts_module_enabled
                      ? t("nav:permittedModules.on")
                      : t("nav:permittedModules.off")}
                  </span>
                </div>
                <div className="flex items-center justify-between text-slate-400">
                  <span className="flex items-center gap-1.5">
                    <Users className="w-3.5 h-3.5" /> {t("nav:permittedModules.videoUpload")}
                  </span>
                  <span className={user.features.server_video_upload_enabled ? "text-emerald-400" : "text-slate-600"}>
                    {user.features.server_video_upload_enabled
                      ? t("nav:permittedModules.on")
                      : t("nav:permittedModules.off")}
                  </span>
                </div>
              </div>
            </div>
          )}
        </nav>

        <div className="p-3 border-t border-slate-800/80">
          <button
            onClick={async () => {
              setMobileMenuOpen(false);
              await logout();
              navigate("/login");
            }}
            className="w-full py-2 px-3 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 text-xs font-medium flex items-center justify-center gap-2 transition cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" /> {t("nav:logout")}
          </button>
        </div>
      </aside>

      {/* Main Content Area with Sticky White Topbar */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-30 h-14 bg-white border-b border-slate-200 px-3 sm:px-6 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            {/* Mobile drawer toggle */}
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              className="lg:hidden p-2 -ml-1 rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition cursor-pointer"
              aria-label={t("nav:openMenu")}
              aria-expanded={mobileMenuOpen}
            >
              <Menu className="w-5 h-5" />
            </button>

            {/* Desktop sidebar hide/show toggle */}
            <button
              type="button"
              onClick={() => setDesktopSidebarHidden((v) => !v)}
              className="hidden lg:inline-flex p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition cursor-pointer"
              title={desktopSidebarHidden ? t("nav:showSidebar") : t("nav:hideSidebar")}
              aria-label={desktopSidebarHidden ? t("nav:showSidebar") : t("nav:hideSidebar")}
            >
              {desktopSidebarHidden ? (
                <PanelLeftOpen className="w-4 h-4" />
              ) : (
                <PanelLeftClose className="w-4 h-4" />
              )}
            </button>

            <div className="flex items-center gap-1.5 text-xs text-slate-500 min-w-0">
              <span className="hidden sm:inline">{t("nav:brand.short")}</span>
              <ChevronRight className="w-3.5 h-3.5 text-slate-400 hidden sm:inline shrink-0" />
              <span className="font-semibold text-slate-800 truncate">{breadcrumbTitle}</span>
            </div>

            <div className="hidden md:flex items-center gap-2 ml-4 px-3 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-400 w-64">
              <Search className="w-3.5 h-3.5" />
              <span>{t("common:searchPlaceholder")}</span>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <LanguageSwitcher compact />
            <Link
              to="/notifications"
              className="relative p-2 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-slate-100 transition"
              title={t("nav:items.notifications")}
              aria-label={t("nav:items.notifications")}
            >
              <Bell className="w-4 h-4" />
              {unreadCount > 0 && (
                <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-rose-600 text-white text-[10px] font-bold flex items-center justify-center">
                  {unreadCount > 9 ? "9+" : unreadCount}
                </span>
              )}
            </Link>
            <div className="text-right hidden sm:block">
              <div className="text-xs font-semibold text-slate-900 leading-tight">{user.full_name}</div>
              <div className="text-[11px] flex items-center justify-end gap-1.5">
                <span className={roleMeta.color}>{roleMeta.label}</span>
                <span className="text-slate-300">•</span>
                <span className="text-emerald-600 font-medium">{t("nav:online")}</span>
              </div>
            </div>
            <div className="w-8 h-8 rounded-full bg-blue-100 text-blue-700 font-bold text-xs flex items-center justify-center shrink-0">
              {user.full_name.slice(0, 2).toUpperCase()}
            </div>
          </div>
        </header>

        <main className="flex-1 min-w-0 p-3 sm:p-5 lg:p-6 overflow-y-auto">{children}</main>
      </div>
    </div>
  );
};
