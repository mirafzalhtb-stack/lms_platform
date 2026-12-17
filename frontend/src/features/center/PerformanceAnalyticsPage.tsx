import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, BarChart3, Download, Trophy, Users } from "lucide-react";
import {
  centerApi,
  type GroupGradebookResponse,
  type PerformanceOverviewResponse,
} from "../../api/endpoints";
import { formatNumber } from "../../core/format";

export const PerformanceAnalyticsPage: React.FC = () => {
  const { t } = useTranslation("center");
  const [overview, setOverview] = useState<PerformanceOverviewResponse | null>(null);
  const [selectedGroupId, setSelectedGroupId] = useState<string>("");
  const [gradebook, setGradebook] = useState<GroupGradebookResponse | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    void centerApi
      .getPerformanceOverview()
      .then((res) => {
        setOverview(res);
        if (res.groups.length > 0) {
          setSelectedGroupId(res.groups[0].group_id);
        }
      })
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!selectedGroupId) return;
    void centerApi.getGroupGradebook(selectedGroupId).then(setGradebook).catch(() => setGradebook(null));
  }, [selectedGroupId]);

  const handleExportGradebookCsv = () => {
    if (!gradebook) return;
    const esc = (v: string | number | null | undefined) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const headers = [
      t("analytics.gradebook.csv.rank"),
      t("analytics.gradebook.csv.fullName"),
      t("analytics.gradebook.csv.email"),
      ...gradebook.assignments.map((a) =>
        t("analytics.gradebook.csv.assignmentHeader", { title: a.title, max: a.max_score })
      ),
      t("analytics.gradebook.csv.assignmentsTotal"),
      t("analytics.gradebook.csv.activityPoints"),
      t("analytics.gradebook.csv.totalPoints"),
      t("analytics.gradebook.csv.attendancePct"),
      t("analytics.gradebook.csv.riskStatus"),
    ];
    const rows = gradebook.students.map((s) => [
      s.rank,
      s.full_name,
      s.email,
      ...gradebook.assignments.map((a) => {
        const confirmed = s.assignment_scores[a.id];
        if (confirmed !== null && confirmed !== undefined) return confirmed;
        const pending = s.pending_confirmations?.[a.id];
        return pending
          ? t("analytics.gradebook.csv.pendingCell", { score: pending.provisional_score })
          : "";
      }),
      s.assignment_points,
      s.activity_points,
      s.total_points,
      s.attendance_rate_pct !== null ? `${s.attendance_rate_pct}%` : "-",
      s.risk_reasons.join("; "),
    ]);
    const csv = "\uFEFF" + [headers, ...rows].map((r) => r.map(esc).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `gradebook-${gradebook.group.code}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  if (loading || !overview) {
    return <div className="p-10 text-center text-sm text-slate-400">{t("analytics.loading")}</div>;
  }

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
          <BarChart3 className="w-6 h-6 text-indigo-600" />
          {t("analytics.title")}
        </h1>
        <p className="text-xs text-slate-500 mt-0.5">{t("analytics.subtitle")}</p>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">{t("analytics.kpi.activeGroups")}</div>
          <div className="text-2xl font-bold text-slate-900 mt-1">
            {formatNumber(overview.summary.total_groups)}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">{t("analytics.kpi.totalEnrollments")}</div>
          <div className="text-2xl font-bold text-indigo-700 mt-1">
            {formatNumber(overview.summary.total_enrollments)}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">{t("analytics.kpi.avgAttendance")}</div>
          <div className="text-2xl font-bold text-emerald-700 mt-1">
            {overview.summary.avg_attendance_pct !== null ? `${overview.summary.avg_attendance_pct}%` : "—"}
          </div>
        </div>
        <div className="bg-white border border-rose-200 rounded-xl p-4 bg-rose-50/40">
          <div className="text-xs text-rose-700 font-medium">{t("analytics.kpi.atRiskStudents")}</div>
          <div className="text-2xl font-bold text-rose-700 mt-1">
            {formatNumber(overview.summary.at_risk_count)}
          </div>
        </div>
      </div>

      {/* At-risk + Top performers */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="bg-white border border-rose-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-rose-200 bg-rose-50/60 font-semibold text-sm text-rose-900 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-600" />
            {t("analytics.atRisk.heading", { count: overview.at_risk_students.length })}
          </div>
          <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
            {overview.at_risk_students.map((st) => (
              <div key={`${st.group_id}-${st.student_id}`} className="p-3.5 text-xs space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-900">{st.full_name}</span>
                  <span className="text-[11px] px-2 py-0.5 rounded bg-slate-100 text-slate-700">
                    {st.group_name}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {st.risk_reasons.map((reason) => (
                    <span
                      key={reason}
                      className="text-[10px] px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 font-medium"
                    >
                      {reason}
                    </span>
                  ))}
                </div>
              </div>
            ))}
            {overview.at_risk_students.length === 0 && (
              <div className="p-8 text-center text-xs text-emerald-700">
                {t("analytics.atRisk.empty")}
              </div>
            )}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 bg-amber-50/50 font-semibold text-sm text-slate-900 flex items-center gap-2">
            <Trophy className="w-4 h-4 text-amber-500" />
            {t("analytics.top.heading", { count: overview.top_students.length })}
          </div>
          <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
            {overview.top_students.map((st, idx) => (
              <div
                key={`${st.group_id}-${st.student_id}`}
                className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="w-6 h-6 rounded-full bg-amber-100 text-amber-800 font-bold flex items-center justify-center shrink-0">
                    {idx + 1}
                  </span>
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-900 truncate">{st.full_name}</div>
                    <div className="text-[11px] text-slate-400">{st.group_name}</div>
                  </div>
                </div>
                <span className="px-2.5 py-0.5 rounded-full bg-indigo-100 text-indigo-800 font-bold shrink-0">
                  {t("analytics.top.points", { count: formatNumber(st.total_points) })}
                </span>
              </div>
            ))}
            {overview.top_students.length === 0 && (
              <div className="p-8 text-center text-xs text-slate-400">{t("analytics.top.empty")}</div>
            )}
          </div>
        </div>
      </div>

      {/* Group Gradebook (Nazorat qaydnomasi) */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="font-semibold text-sm text-slate-900 flex items-center gap-2">
            <Users className="w-4 h-4 text-indigo-600" />
            {t("analytics.gradebook.heading")}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={selectedGroupId}
              onChange={(e) => setSelectedGroupId(e.target.value)}
              className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
            >
              {overview.groups.map((g) => (
                <option key={g.group_id} value={g.group_id}>
                  {t("analytics.gradebook.groupOption", { name: g.group_name, count: g.student_count })}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={!gradebook}
              onClick={handleExportGradebookCsv}
              className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" /> {t("analytics.gradebook.exportCsv")}
            </button>
          </div>
        </div>

        {gradebook && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-[11px] uppercase text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="px-3 py-2.5 w-12">{t("analytics.gradebook.colRank")}</th>
                  <th className="px-3 py-2.5 min-w-[160px]">{t("analytics.gradebook.colStudent")}</th>
                  {gradebook.assignments.map((a) => (
                    <th key={a.id} className="px-3 py-2.5 text-center whitespace-nowrap">
                      <div className="max-w-[110px] truncate" title={a.title}>
                        {a.title}
                      </div>
                      <div className="text-[10px] font-normal text-slate-400">
                        {t("analytics.gradebook.maxScore", { score: a.max_score })}
                      </div>
                    </th>
                  ))}
                  <th className="px-3 py-2.5 text-center">{t("analytics.gradebook.colActivity")}</th>
                  <th className="px-3 py-2.5 text-center">{t("analytics.gradebook.colAttendance")}</th>
                  <th className="px-3 py-2.5 text-right">{t("analytics.gradebook.colTotal")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {gradebook.students.map((s) => (
                  <tr key={s.student_id} className={s.at_risk ? "bg-rose-50/40" : "hover:bg-slate-50/70"}>
                    <td className="px-3 py-2.5 font-bold text-slate-700">#{s.rank}</td>
                    <td className="px-3 py-2.5">
                      <div className="font-semibold text-slate-900">{s.full_name}</div>
                      {s.at_risk && (
                        <div className="text-[10px] text-rose-600">{s.risk_reasons[0]}</div>
                      )}
                    </td>
                    {gradebook.assignments.map((a) => {
                      const val = s.assignment_scores[a.id];
                      const pending = s.pending_confirmations?.[a.id];
                      return (
                        <td key={a.id} className="px-3 py-2.5 text-center">
                          {val !== null && val !== undefined ? (
                            <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 font-semibold">
                              {val}
                            </span>
                          ) : pending ? (
                            <span
                              className="inline-flex flex-col items-center px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-800 font-semibold"
                              title={t("analytics.gradebook.pendingConfirmationTitle")}
                            >
                              <span>{pending.provisional_score}</span>
                              <span className="text-[9px] font-medium text-amber-600">
                                {t("analytics.gradebook.pendingConfirmation")}
                              </span>
                            </span>
                          ) : (
                            <span className="text-slate-300">—</span>
                          )}
                        </td>
                      );
                    })}
                    <td className="px-3 py-2.5 text-center font-medium text-amber-700">
                      {formatNumber(s.activity_points)}
                    </td>
                    <td className="px-3 py-2.5 text-center">
                      {s.attendance_rate_pct !== null ? `${s.attendance_rate_pct}%` : "—"}
                    </td>
                    <td className="px-3 py-2.5 text-right font-bold text-indigo-700">
                      {formatNumber(s.total_points)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
