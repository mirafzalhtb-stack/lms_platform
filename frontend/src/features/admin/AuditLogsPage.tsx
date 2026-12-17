import React, { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  FileClock,
  Filter,
  RefreshCw,
  Search,
  ShieldAlert,
  X,
} from "lucide-react";
import {
  auditApi,
  type AuditLogFilters,
  type AuditLogItem,
  type AuditLogListResponse,
} from "../../api/endpoints";
import { useToast } from "../../components/ui/ToastContext";
import { formatDateTime, formatNumber } from "../../core/format";

const ACTION_OPTION_KEYS = [
  { value: "", key: "actions.all" },
  { value: "user", key: "actions.user" },
  { value: "user.create", key: "actions.user_create" },
  { value: "user.update", key: "actions.user_update" },
  { value: "user.activate", key: "actions.user_activate" },
  { value: "user.deactivate", key: "actions.user_deactivate" },
  { value: "user.role_change", key: "actions.user_role_change" },
  { value: "user.password_reset", key: "actions.user_password_reset" },
  { value: "auth", key: "actions.auth" },
  { value: "auth.admin_login_success", key: "actions.auth_admin_login_success" },
  { value: "auth.admin_login_failed", key: "actions.auth_admin_login_failed" },
  { value: "group", key: "actions.group" },
  { value: "enrollment.access_override", key: "actions.enrollment_access_override" },
  { value: "payment", key: "actions.payment" },
  { value: "grade", key: "actions.grade" },
  { value: "request", key: "actions.request" },
  { value: "announcement", key: "actions.announcement" },
  { value: "crm.import", key: "actions.crm_import" },
  { value: "course.delete", key: "actions.course_delete" },
  { value: "lesson.delete", key: "actions.lesson_delete" },
  { value: "material.delete", key: "actions.material_delete" },
  { value: "audit.export", key: "actions.audit_export" },
] as const;

const TARGET_TYPE_OPTION_KEYS = [
  { value: "", key: "targets.all" },
  { value: "user", key: "targets.user" },
  { value: "study_group", key: "targets.study_group" },
  { value: "group_enrollment", key: "targets.group_enrollment" },
  { value: "student_payment", key: "targets.student_payment" },
  { value: "payment_submission", key: "targets.payment_submission" },
  { value: "payment_settings", key: "targets.payment_settings" },
  { value: "submission", key: "targets.submission" },
  { value: "assignment", key: "targets.assignment" },
  { value: "student_request", key: "targets.student_request" },
  { value: "announcement", key: "targets.announcement" },
  { value: "course", key: "targets.course" },
  { value: "lesson", key: "targets.lesson" },
  { value: "lesson_material", key: "targets.lesson_material" },
  { value: "crm_sync", key: "targets.crm_sync" },
  { value: "audit_logs", key: "targets.audit_logs" },
] as const;

const ROLE_BADGE: Record<string, string> = {
  super_admin: "bg-purple-100 text-purple-800",
  admin: "bg-indigo-100 text-indigo-800",
  teacher: "bg-blue-100 text-blue-800",
  student: "bg-emerald-100 text-emerald-800",
  system: "bg-slate-200 text-slate-700",
};

function formatDiffVal(val: unknown): string {
  if (val === null || val === undefined) return "—";
  if (typeof val === "boolean") return val ? "true" : "false";
  if (typeof val === "object") return JSON.stringify(val);
  return String(val);
}

export const AuditLogsPage: React.FC = () => {
  const { t } = useTranslation("audit");
  const { notify } = useToast();
  const [data, setData] = useState<AuditLogListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [selected, setSelected] = useState<AuditLogItem | null>(null);

  const [filters, setFilters] = useState<AuditLogFilters>({
    date_from: "",
    date_to: "",
    actor_search: "",
    action: "",
    target_type: "",
    search: "",
    page: 1,
    page_size: 50,
  });

  const formatRoleLabel = (role: string): string => {
    const known = ["super_admin", "admin", "teacher", "student", "system"];
    return known.includes(role) ? t(`roles.${role}`) : role;
  };

  const loadLogs = useCallback(async (f: AuditLogFilters) => {
    setLoading(true);
    try {
      const apiParams: AuditLogFilters = {
        ...f,
        date_from: f.date_from ? new Date(`${f.date_from}T00:00:00Z`).toISOString() : undefined,
        date_to: f.date_to ? new Date(`${f.date_to}T23:59:59Z`).toISOString() : undefined,
      };
      const res = await auditApi.list(apiParams);
      setData(res);
    } catch {
      notify(t("toasts.loadError"), "error");
    } finally {
      setLoading(false);
    }
  }, [notify, t]);

  useEffect(() => {
    void loadLogs(filters);
  }, [filters, loadLogs]);

  const handleExport = async () => {
    setExporting(true);
    try {
      await auditApi.exportCsv({
        date_from: filters.date_from ? new Date(`${filters.date_from}T00:00:00Z`).toISOString() : undefined,
        date_to: filters.date_to ? new Date(`${filters.date_to}T23:59:59Z`).toISOString() : undefined,
        actor_search: filters.actor_search || undefined,
        action: filters.action || undefined,
        target_type: filters.target_type || undefined,
        search: filters.search || undefined,
      });
      notify(t("toasts.exportSuccess"), "success");
      void loadLogs(filters);
    } catch {
      notify(t("toasts.exportError"), "error");
    } finally {
      setExporting(false);
    }
  };

  const resetFilters = () => {
    setFilters({
      date_from: "",
      date_to: "",
      actor_search: "",
      action: "",
      target_type: "",
      search: "",
      page: 1,
      page_size: 50,
    });
  };

  return (
    <div className="max-w-7xl mx-auto space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
            <FileClock className="w-6 h-6 text-purple-600" />
            {t("title")}
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">{t("subtitle")}</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadLogs(filters)}
            className="px-3 py-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} /> {t("refresh")}
          </button>
          <button
            type="button"
            disabled={exporting}
            onClick={() => void handleExport()}
            className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            {exporting ? t("exporting") : t("exportCsv")}
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
            <Filter className="w-3.5 h-3.5 text-slate-400" /> {t("filters")}
          </span>
          <button
            type="button"
            onClick={resetFilters}
            className="text-[11px] text-indigo-600 hover:underline cursor-pointer"
          >
            {t("clearFilters")}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
          <div className="relative lg:col-span-2">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={filters.search ?? ""}
              onChange={(e) => setFilters((f) => ({ ...f, search: e.target.value, page: 1 }))}
              placeholder={t("searchPlaceholder")}
              className="w-full pl-8 pr-3 py-2 text-xs border border-slate-300 rounded-lg"
            />
          </div>

          <input
            type="text"
            value={filters.actor_search ?? ""}
            onChange={(e) => setFilters((f) => ({ ...f, actor_search: e.target.value, page: 1 }))}
            placeholder={t("actorPlaceholder")}
            className="px-3 py-2 text-xs border border-slate-300 rounded-lg"
          />

          <select
            value={filters.action ?? ""}
            onChange={(e) => setFilters((f) => ({ ...f, action: e.target.value, page: 1 }))}
            className="px-2.5 py-2 text-xs border border-slate-300 rounded-lg bg-white"
          >
            {ACTION_OPTION_KEYS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {t(opt.key)}
              </option>
            ))}
          </select>

          <select
            value={filters.target_type ?? ""}
            onChange={(e) => setFilters((f) => ({ ...f, target_type: e.target.value, page: 1 }))}
            className="px-2.5 py-2 text-xs border border-slate-300 rounded-lg bg-white"
          >
            {TARGET_TYPE_OPTION_KEYS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {t(opt.key)}
              </option>
            ))}
          </select>

          <div className="flex items-center gap-1.5">
            <input
              type="date"
              value={filters.date_from ?? ""}
              onChange={(e) => setFilters((f) => ({ ...f, date_from: e.target.value, page: 1 }))}
              className="w-1/2 px-2 py-2 text-[11px] border border-slate-300 rounded-lg"
              title={t("dateFromTitle")}
            />
            <input
              type="date"
              value={filters.date_to ?? ""}
              onChange={(e) => setFilters((f) => ({ ...f, date_to: e.target.value, page: 1 }))}
              className="w-1/2 px-2 py-2 text-[11px] border border-slate-300 rounded-lg"
              title={t("dateToTitle")}
            />
          </div>
        </div>
      </div>

      {/* Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-[11px] uppercase text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-4 py-3 whitespace-nowrap">{t("columns.time")}</th>
                <th className="px-4 py-3 whitespace-nowrap">{t("columns.actor")}</th>
                <th className="px-4 py-3 whitespace-nowrap">{t("columns.role")}</th>
                <th className="px-4 py-3 whitespace-nowrap">{t("columns.action")}</th>
                <th className="px-4 py-3">{t("columns.summary")}</th>
                <th className="px-4 py-3 text-right">{t("columns.details")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading && !data ? (
                <tr>
                  <td colSpan={6} className="px-4 py-12 text-center text-slate-400">
                    {t("loading")}
                  </td>
                </tr>
              ) : data && data.items.length > 0 ? (
                data.items.map((row) => (
                  <tr
                    key={row.id}
                    onClick={() => setSelected(row)}
                    className="hover:bg-slate-50 cursor-pointer transition"
                  >
                    <td className="px-4 py-2.5 text-slate-500 whitespace-nowrap font-mono text-[11px]">
                      {formatDateTime(row.created_at)}
                    </td>
                    <td className="px-4 py-2.5 font-semibold text-slate-900 whitespace-nowrap">
                      {row.actor_name}
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                          ROLE_BADGE[row.actor_role] ?? "bg-slate-100 text-slate-700"
                        }`}
                      >
                        {formatRoleLabel(row.actor_role)}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <code className="px-2 py-0.5 rounded bg-slate-100 text-slate-800 text-[11px]">
                        {row.action}
                      </code>
                    </td>
                    <td className="px-4 py-2.5 text-slate-700 max-w-md truncate" title={row.summary}>
                      {row.summary}
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelected(row);
                        }}
                        title={t("viewDetailsTitle")}
                        aria-label={t("viewDetailsTitle")}
                        className="p-1.5 rounded-lg text-indigo-600 hover:bg-indigo-50 inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={6} className="px-4 py-12 text-center text-slate-400">
                    {t("empty")}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {data && (
          <div className="px-4 py-3 border-t border-slate-200 bg-slate-50/70 flex items-center justify-between text-xs text-slate-600">
            <span>
              {t("pagination", {
                total: formatNumber(data.total),
                page: formatNumber(data.page),
                totalPages: formatNumber(data.total_pages),
              })}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={data.page <= 1}
                onClick={() => setFilters((f) => ({ ...f, page: Math.max(1, (f.page ?? 1) - 1) }))}
                className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" /> {t("prev")}
              </button>
              <button
                type="button"
                disabled={data.page >= data.total_pages}
                onClick={() =>
                  setFilters((f) => ({ ...f, page: Math.min(data.total_pages, (f.page ?? 1) + 1) }))
                }
                className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
              >
                {t("next")} <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Details Slide-Over Drawer */}
      {selected && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div
            className="fixed inset-0 bg-slate-950/40 backdrop-blur-[1px]"
            onClick={() => setSelected(null)}
          />
          <div className="relative z-10 w-full max-w-lg bg-white h-full shadow-2xl border-l border-slate-200 flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldAlert className="w-5 h-5 text-purple-600" />
                <div>
                  <h2 className="text-sm font-bold text-slate-900">{t("drawer.title")}</h2>
                  <code className="text-[11px] text-slate-500">{selected.action}</code>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelected(null)}
                title={t("drawer.close")}
                aria-label={t("drawer.close")}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-800 leading-relaxed">
                {selected.summary}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <div className="text-[10px] uppercase text-slate-400">{t("drawer.time")}</div>
                  <div className="font-mono text-slate-800 mt-0.5">{formatDateTime(selected.created_at)}</div>
                </div>
                <div>
                  <div className="text-[10px] uppercase text-slate-400">{t("drawer.actorRole")}</div>
                  <div className="font-semibold text-slate-800 mt-0.5">
                    {selected.actor_name} ({formatRoleLabel(selected.actor_role)})
                  </div>
                </div>
                <div>
                  <div className="text-[10px] uppercase text-slate-400">{t("drawer.target")}</div>
                  <div className="font-mono text-slate-700 mt-0.5 break-all">
                    {selected.target_type}
                    {selected.target_id ? ` / ${selected.target_id}` : ""}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] uppercase text-slate-400">{t("drawer.ipAddress")}</div>
                  <div className="font-mono text-slate-700 mt-0.5">{selected.ip_address ?? "—"}</div>
                </div>
                <div className="col-span-2">
                  <div className="text-[10px] uppercase text-slate-400">{t("drawer.requestId")}</div>
                  <div className="font-mono text-slate-700 mt-0.5">{selected.request_id ?? "—"}</div>
                </div>
                <div className="col-span-2">
                  <div className="text-[10px] uppercase text-slate-400">{t("drawer.userAgent")}</div>
                  <div className="text-slate-600 mt-0.5 break-all text-[11px]">
                    {selected.user_agent ?? "—"}
                  </div>
                </div>
              </div>

              <div>
                <h3 className="text-xs font-bold text-slate-900 mb-2">{t("drawer.changesTitle")}</h3>
                {Object.keys(selected.changes || {}).length > 0 ? (
                  <div className="border border-slate-200 rounded-xl overflow-hidden">
                    <table className="w-full text-left text-[11px]">
                      <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                        <tr>
                          <th className="px-3 py-2">{t("drawer.field")}</th>
                          <th className="px-3 py-2">{t("drawer.oldValue")}</th>
                          <th className="px-3 py-2">{t("drawer.newValue")}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {Object.entries(selected.changes).map(([field, diff]) => {
                          const isPair =
                            diff !== null &&
                            typeof diff === "object" &&
                            ("old" in (diff as Record<string, unknown>) ||
                              "new" in (diff as Record<string, unknown>));
                          const oldVal = isPair ? (diff as { old?: unknown }).old : undefined;
                          const newVal = isPair ? (diff as { new?: unknown }).new : diff;
                          return (
                            <tr key={field}>
                              <td className="px-3 py-2 font-mono font-semibold text-slate-800">
                                {field}
                              </td>
                              <td className="px-3 py-2 font-mono text-rose-700 bg-rose-50/40 break-all">
                                {formatDiffVal(oldVal)}
                              </td>
                              <td className="px-3 py-2 font-mono text-emerald-700 bg-emerald-50/40 break-all">
                                {formatDiffVal(newVal)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="text-slate-400 italic">{t("drawer.noChanges")}</div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
