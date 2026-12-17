import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { CalendarCheck, CheckCheck, Download, Save, Sparkles } from "lucide-react";
import { getApiErrorMessage } from "../../api/client";
import {
  lmsApi,
  type AttendanceStatus,
  type GroupAttendanceRosterItem,
} from "../../api/endpoints";
import { useToast } from "../../components/ui/ToastContext";
import { formatDate } from "../../core/format";

function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function formatSessionDate(isoDate: string): string {
  return formatDate(`${isoDate}T12:00:00`);
}

const STATUS_OPTIONS: Array<{
  value: AttendanceStatus;
  activeCls: string;
}> = [
  { value: "present", activeCls: "bg-emerald-600 text-white border-emerald-600" },
  { value: "late", activeCls: "bg-amber-500 text-white border-amber-500" },
  { value: "excused", activeCls: "bg-blue-600 text-white border-blue-600" },
  { value: "absent", activeCls: "bg-rose-600 text-white border-rose-600" },
];

export const AttendanceTab: React.FC<{ groupId: string }> = ({ groupId }) => {
  const { t } = useTranslation("teacher");
  const { notify } = useToast();
  const [sessionDate, setSessionDate] = useState(todayIso());
  const [recordedDates, setRecordedDates] = useState<string[]>([]);
  const [roster, setRoster] = useState<GroupAttendanceRosterItem[]>([]);
  const [draftStatus, setDraftStatus] = useState<Record<string, AttendanceStatus>>({});
  const [draftActivity, setDraftActivity] = useState<Record<string, string>>({});
  const [draftNote, setDraftNote] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const load = async (targetDate = sessionDate) => {
    const data = await lmsApi.getGroupAttendance(groupId, targetDate);
    setRecordedDates(data.recorded_dates);
    setRoster(data.roster);

    const statusMap: Record<string, AttendanceStatus> = {};
    const actMap: Record<string, string> = {};
    const noteMap: Record<string, string> = {};
    for (const r of data.roster) {
      statusMap[r.student_id] = r.status ?? "present";
      actMap[r.student_id] =
        r.activity_score !== undefined && r.activity_score !== null ? String(r.activity_score) : "";
      noteMap[r.student_id] = r.note ?? "";
    }
    setDraftStatus(statusMap);
    setDraftActivity(actMap);
    setDraftNote(noteMap);
  };

  useEffect(() => {
    if (groupId) void load(sessionDate);
  }, [groupId, sessionDate]);

  const markAllPresent = () => {
    const next: Record<string, AttendanceStatus> = {};
    for (const r of roster) next[r.student_id] = "present";
    setDraftStatus(next);
  };

  const formattedSessionDate = formatSessionDate(sessionDate);

  const handleSave = async () => {
    if (roster.length === 0) return;
    setSaving(true);
    try {
      await lmsApi.saveGroupAttendance(groupId, {
        session_date: sessionDate,
        records: roster.map((r) => {
          const rawAct = (draftActivity[r.student_id] ?? "").trim();
          const parsedAct = rawAct === "" ? null : Math.min(100, Math.max(0, Math.round(Number(rawAct))));
          return {
            student_id: r.student_id,
            status: draftStatus[r.student_id] ?? "present",
            activity_score: Number.isNaN(parsedAct) ? null : parsedAct,
            note: draftNote[r.student_id] ?? "",
          };
        }),
      });
      notify(t("attendance.toast.saved", { date: formattedSessionDate }), "success");
      await load(sessionDate);
    } catch (err) {
      notify(getApiErrorMessage(err, t("attendance.toast.saveError")), "error");
    } finally {
      setSaving(false);
    }
  };

  const handleExportCsv = () => {
    if (roster.length === 0) return;
    const esc = (v: string | number | null | undefined) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const headers = [
      t("attendance.csv.number"),
      t("attendance.csv.fullName"),
      t("attendance.csv.email"),
      t("attendance.csv.status", { date: formattedSessionDate }),
      t("attendance.csv.activityScore", { date: formattedSessionDate }),
      t("attendance.csv.attendancePct"),
      t("attendance.csv.avgActivity"),
      t("attendance.csv.submittedAssignments"),
      t("attendance.csv.avgAssignmentScore"),
      t("attendance.csv.note"),
    ];
    const rows = roster.map((s, idx) => {
      const st = draftStatus[s.student_id] ?? s.status;
      return [
        idx + 1,
        s.full_name,
        s.email,
        st ? t(`attendance.status.${st}`) : "",
        draftActivity[s.student_id] ?? "",
        s.stats.attendance_rate_pct !== null ? `${s.stats.attendance_rate_pct}%` : "-",
        s.stats.avg_activity_score ?? "-",
        `${s.stats.assignments_submitted ?? 0}/${s.stats.assignments_total ?? 0}`,
        s.stats.avg_assignment_score ?? "-",
        draftNote[s.student_id] ?? "",
      ];
    });
    const csv = "\uFEFF" + [headers, ...rows].map((row) => row.map(esc).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `attendance-activity-${sessionDate}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <CalendarCheck className="w-4 h-4 text-blue-600" />
            <span>{t("attendance.sessionDate")}</span>
          </div>
          <input
            type="date"
            value={sessionDate}
            onChange={(e) => setSessionDate(e.target.value)}
            className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
          />
          {recordedDates.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-slate-400">{t("attendance.previousDates")}</span>
              {recordedDates.slice(0, 6).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setSessionDate(d)}
                  className={`px-2 py-0.5 rounded text-[11px] font-mono border cursor-pointer ${
                    d === sessionDate
                      ? "bg-blue-600 text-white border-blue-600"
                      : "bg-slate-50 text-slate-600 border-slate-200 hover:border-blue-300"
                  }`}
                >
                  {formatSessionDate(d)}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={markAllPresent}
            className="px-3 py-1.5 text-xs font-medium bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
          >
            <CheckCheck className="w-3.5 h-3.5" /> {t("attendance.markAllPresent")}
          </button>
          <button
            type="button"
            disabled={roster.length === 0}
            onClick={handleExportCsv}
            className="px-3 py-1.5 text-xs font-medium bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" /> {t("attendance.exportCsv")}
          </button>
          <button
            type="button"
            disabled={saving || roster.length === 0}
            onClick={() => void handleSave()}
            className="px-4 py-1.5 text-xs font-semibold bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />{" "}
            {saving ? t("attendance.saving") : t("attendance.save")}
          </button>
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-[11px] uppercase text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-3 py-3 w-10">{t("attendance.table.number")}</th>
                <th className="px-3 py-3">{t("attendance.table.student")}</th>
                <th className="px-3 py-3">
                  {t("attendance.table.attendance", { date: formattedSessionDate })}
                </th>
                <th className="px-3 py-3">
                  <span className="inline-flex items-center gap-1">
                    <Sparkles className="w-3.5 h-3.5 text-amber-500" /> {t("attendance.table.activity")}
                  </span>
                </th>
                <th className="px-3 py-3">{t("attendance.table.note")}</th>
                <th className="px-3 py-3 text-center">{t("attendance.table.assignments")}</th>
                <th className="px-3 py-3 text-right">{t("attendance.table.summary")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {roster.map((student, idx) => {
                const current = draftStatus[student.student_id] ?? "present";
                const actVal = draftActivity[student.student_id] ?? "";
                return (
                  <tr key={student.student_id} className="hover:bg-slate-50/70">
                    <td className="px-3 py-3 text-slate-400 font-medium">{idx + 1}</td>
                    <td className="px-3 py-3">
                      <div className="font-semibold text-slate-900">{student.full_name}</div>
                      <div className="text-[11px] text-slate-400">{student.email}</div>
                    </td>
                    <td className="px-3 py-3">
                      <div className="flex flex-wrap gap-1">
                        {STATUS_OPTIONS.map((opt) => (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() =>
                              setDraftStatus((prev) => ({ ...prev, [student.student_id]: opt.value }))
                            }
                            className={`px-2 py-1 rounded-md text-[11px] font-medium border cursor-pointer transition ${
                              current === opt.value
                                ? opt.activeCls
                                : "bg-white text-slate-600 border-slate-200 hover:bg-slate-100"
                            }`}
                          >
                            {t(`attendance.status.${opt.value}`)}
                          </button>
                        ))}
                      </div>
                    </td>
                    <td className="px-3 py-3">
                      <div className="flex items-center gap-1.5">
                        <div className="flex gap-0.5">
                          {[1, 2, 3, 4, 5].map((pts) => (
                            <button
                              key={pts}
                              type="button"
                              onClick={() =>
                                setDraftActivity((prev) => ({
                                  ...prev,
                                  [student.student_id]: String(pts),
                                }))
                              }
                              className={`w-6 h-6 rounded text-[11px] font-semibold border cursor-pointer transition ${
                                actVal === String(pts)
                                  ? "bg-amber-500 text-white border-amber-500"
                                  : "bg-white text-slate-600 border-slate-200 hover:border-amber-300"
                              }`}
                              title={t("attendance.pointsTitle", { points: pts })}
                            >
                              {pts}
                            </button>
                          ))}
                        </div>
                        <input
                          type="number"
                          min={0}
                          max={100}
                          placeholder={t("attendance.pointsPlaceholder")}
                          value={actVal}
                          onChange={(e) =>
                            setDraftActivity((prev) => ({
                              ...prev,
                              [student.student_id]: e.target.value,
                            }))
                          }
                          className="w-16 px-2 py-1 border border-slate-200 rounded-md text-xs text-center"
                        />
                      </div>
                    </td>
                    <td className="px-3 py-3">
                      <input
                        value={draftNote[student.student_id] ?? ""}
                        onChange={(e) =>
                          setDraftNote((prev) => ({ ...prev, [student.student_id]: e.target.value }))
                        }
                        placeholder={t("attendance.notePlaceholder")}
                        className="w-full min-w-[110px] px-2 py-1 border border-slate-200 rounded-md text-xs"
                      />
                    </td>
                    <td className="px-3 py-3 text-center whitespace-nowrap">
                      <span className="font-semibold text-indigo-700">
                        {student.stats.assignments_submitted ?? 0}/{student.stats.assignments_total ?? 0}
                      </span>
                      {student.stats.avg_assignment_score !== null &&
                        student.stats.avg_assignment_score !== undefined && (
                          <div className="text-[10px] text-emerald-700">
                            {t("attendance.avgScore", { score: student.stats.avg_assignment_score })}
                          </div>
                        )}
                    </td>
                    <td className="px-3 py-3 text-right whitespace-nowrap">
                      {student.stats.attendance_rate_pct !== null ? (
                        <div>
                          <span
                            className={`px-2 py-0.5 rounded-full font-semibold ${
                              student.stats.attendance_rate_pct >= 80
                                ? "bg-emerald-50 text-emerald-700"
                                : student.stats.attendance_rate_pct >= 60
                                  ? "bg-amber-50 text-amber-700"
                                  : "bg-rose-50 text-rose-700"
                            }`}
                          >
                            {student.stats.attendance_rate_pct}%
                          </span>
                          <div className="text-[10px] text-slate-400 mt-0.5">
                            {t("attendance.lessonsCount", {
                              attended: student.stats.present + student.stats.late,
                              total: student.stats.total,
                            })}
                            {student.stats.avg_activity_score !== null &&
                              student.stats.avg_activity_score !== undefined && (
                                <> • ⭐ {student.stats.avg_activity_score}</>
                              )}
                          </div>
                        </div>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
              {roster.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-slate-400">
                    {t("attendance.empty")}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
