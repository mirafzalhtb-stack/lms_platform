import React, { useEffect, useState } from "react";
import { CalendarCheck, CheckCheck, Save } from "lucide-react";
import { getApiErrorMessage } from "../../api/client";
import {
  lmsApi,
  type AttendanceStatus,
  type GroupAttendanceRosterItem,
} from "../../api/endpoints";
import { useToast } from "../../components/ui/ToastContext";

function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const STATUS_OPTIONS: Array<{
  value: AttendanceStatus;
  label: string;
  activeCls: string;
}> = [
  { value: "present", label: "Keldi", activeCls: "bg-emerald-600 text-white border-emerald-600" },
  { value: "late", label: "Kechikdi", activeCls: "bg-amber-500 text-white border-amber-500" },
  { value: "excused", label: "Sababli", activeCls: "bg-blue-600 text-white border-blue-600" },
  { value: "absent", label: "Kelmadi", activeCls: "bg-rose-600 text-white border-rose-600" },
];

export const AttendanceTab: React.FC<{ groupId: string }> = ({ groupId }) => {
  const { notify } = useToast();
  const [sessionDate, setSessionDate] = useState(todayIso());
  const [recordedDates, setRecordedDates] = useState<string[]>([]);
  const [roster, setRoster] = useState<GroupAttendanceRosterItem[]>([]);
  const [draftStatus, setDraftStatus] = useState<Record<string, AttendanceStatus>>({});
  const [draftNote, setDraftNote] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const load = async (targetDate = sessionDate) => {
    const data = await lmsApi.getGroupAttendance(groupId, targetDate);
    setRecordedDates(data.recorded_dates);
    setRoster(data.roster);

    const statusMap: Record<string, AttendanceStatus> = {};
    const noteMap: Record<string, string> = {};
    for (const r of data.roster) {
      statusMap[r.student_id] = r.status ?? "present";
      noteMap[r.student_id] = r.note ?? "";
    }
    setDraftStatus(statusMap);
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

  const handleSave = async () => {
    if (roster.length === 0) return;
    setSaving(true);
    try {
      await lmsApi.saveGroupAttendance(groupId, {
        session_date: sessionDate,
        records: roster.map((r) => ({
          student_id: r.student_id,
          status: draftStatus[r.student_id] ?? "present",
          note: draftNote[r.student_id] ?? "",
        })),
      });
      notify(`${sessionDate} sanasi uchun davomat saqlandi.`, "success");
      await load(sessionDate);
    } catch (err) {
      notify(getApiErrorMessage(err, "Davomatni saqlab bo'lmadi."), "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <CalendarCheck className="w-4 h-4 text-blue-600" />
            <span>Dars sanasi:</span>
          </div>
          <input
            type="date"
            value={sessionDate}
            onChange={(e) => setSessionDate(e.target.value)}
            className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
          />
          {recordedDates.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-slate-400">Oldingi sanalar:</span>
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
                  {d}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={markAllPresent}
            className="px-3 py-1.5 text-xs font-medium bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
          >
            <CheckCheck className="w-3.5 h-3.5" /> Barchasini keldi belgilash
          </button>
          <button
            type="button"
            disabled={saving || roster.length === 0}
            onClick={() => void handleSave()}
            className="px-4 py-1.5 text-xs font-semibold bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" /> {saving ? "Saqlanmoqda..." : "Davomatni saqlash"}
          </button>
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-[11px] uppercase text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-4 py-3 w-10">№</th>
                <th className="px-4 py-3">Talaba</th>
                <th className="px-4 py-3">Holat ({sessionDate})</th>
                <th className="px-4 py-3">Izoh</th>
                <th className="px-4 py-3 text-right">Umumiy davomat</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {roster.map((student, idx) => {
                const current = draftStatus[student.student_id] ?? "present";
                return (
                  <tr key={student.student_id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3 text-slate-400 font-medium">{idx + 1}</td>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900">{student.full_name}</div>
                      <div className="text-[11px] text-slate-400">{student.email}</div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1.5">
                        {STATUS_OPTIONS.map((opt) => (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() =>
                              setDraftStatus((prev) => ({ ...prev, [student.student_id]: opt.value }))
                            }
                            className={`px-2.5 py-1 rounded-md text-[11px] font-medium border cursor-pointer transition ${
                              current === opt.value
                                ? opt.activeCls
                                : "bg-white text-slate-600 border-slate-200 hover:bg-slate-100"
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <input
                        value={draftNote[student.student_id] ?? ""}
                        onChange={(e) =>
                          setDraftNote((prev) => ({ ...prev, [student.student_id]: e.target.value }))
                        }
                        placeholder="Ixtiyoriy izoh..."
                        className="w-full min-w-[140px] px-2.5 py-1 border border-slate-200 rounded-md text-xs"
                      />
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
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
                            {student.stats.present + student.stats.late}/{student.stats.total} dars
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
                  <td colSpan={5} className="px-4 py-10 text-center text-slate-400">
                    Ushbu guruhda hali biriktirilgan talabalar yo&apos;q.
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
