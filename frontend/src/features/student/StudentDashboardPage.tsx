import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  CalendarCheck,
  CheckCircle2,
  Clock,
  Lock,
  MessageSquareQuote,
  Receipt,
  Trash2,
} from "lucide-react";
import {
  lmsApi,
  type StudentAttendanceResponse,
  type StudentVideoQuestionOverview,
} from "../../api/endpoints";
import type { StudyGroup } from "../../types/lms";
import { PaymentSubmitModal } from "./PaymentSubmitModal";

function fmtTime(sec: number | null): string {
  if (sec === null) return "General";
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export const StudentDashboardPage: React.FC = () => {
  const [groups, setGroups] = useState<StudyGroup[]>([]);
  const [questions, setQuestions] = useState<StudentVideoQuestionOverview[]>([]);
  const [attendance, setAttendance] = useState<StudentAttendanceResponse | null>(null);
  const [showPaymentModal, setShowPaymentModal] = useState(false);

  const load = async () => {
    const [g, q, att] = await Promise.all([
      lmsApi.listMyGroups(),
      lmsApi.listAllStudentVideoQuestions().catch(() => []),
      lmsApi.getMyAttendance().catch(() => null),
    ]);
    setGroups(g);
    setQuestions(q);
    setAttendance(att);
  };

  useEffect(() => {
    void load();
  }, []);

  const toggleResolved = async (item: StudentVideoQuestionOverview) => {
    await lmsApi.toggleVideoQuestionResolved(item.id, !item.is_resolved);
    setQuestions((prev) =>
      prev.map((q) => (q.id === item.id ? { ...q, is_resolved: !item.is_resolved } : q))
    );
  };

  const deleteQuestion = async (id: string) => {
    await lmsApi.deleteVideoQuestion(id);
    setQuestions((prev) => prev.filter((q) => q.id !== id));
  };

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">My Enrolled Courses</h1>
          <p className="text-sm text-slate-500">
            Open a study group to explore interactive lessons, save video reminder questions, and complete assignments.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowPaymentModal(true)}
          className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 shadow-xs cursor-pointer"
        >
          <Receipt className="w-4 h-4" /> To&apos;lov cheki yuborish
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-5 h-fit">
          {groups.map((g) => {
            const pay = g.payment_access;
            const isBlocked = Boolean(pay?.is_blocked);
            const showWarning = !isBlocked && pay && pay.days_until_block !== null;
            return (
              <Link
                key={g.id}
                to={`/student/groups/${g.id}`}
                className={`bg-white border rounded-xl p-5 flex flex-col justify-between transition group ${
                  isBlocked
                    ? "border-rose-300 bg-rose-50/30"
                    : "border-slate-200 hover:border-indigo-300"
                }`}
              >
                <div>
                  <div className="flex items-center justify-between">
                    <div
                      className={`w-9 h-9 rounded-lg flex items-center justify-center ${
                        isBlocked ? "bg-rose-100 text-rose-600" : "bg-indigo-50 text-indigo-600"
                      }`}
                    >
                      {isBlocked ? <Lock className="w-5 h-5" /> : <BookOpen className="w-5 h-5" />}
                    </div>
                    <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-indigo-600 transition" />
                  </div>
                  <h2 className="font-semibold text-slate-900 mt-4">{g.name}</h2>
                  <p className="text-xs text-slate-500 mt-1">{g.subject || g.code}</p>
                  {g.module_title && (
                    <span className="inline-block mt-2 text-[11px] px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 font-medium">
                      {g.course_title ? `${g.course_title} → ` : ""}
                      {g.module_title}
                    </span>
                  )}

                  {isBlocked && (
                    <div className="mt-3 p-2.5 rounded-lg bg-rose-100/80 text-rose-800 text-xs leading-snug">
                      {pay?.reason || "To'lov qilinmagani sababli darsliklar bloklangan."}
                    </div>
                  )}
                  {!isBlocked && pay?.is_in_grace_period && (
                    <div className="mt-3 p-2 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] flex items-center gap-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        Yangi talaba haftasi: {pay.grace_period_ends_at} gacha darslar ochiq (
                        {pay.days_until_block} kun qoldi)
                      </span>
                    </div>
                  )}
                  {showWarning && !pay?.is_in_grace_period && (
                    <div className="mt-3 p-2 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-[11px] flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        To&apos;lov muddati: {pay.due_day}-sanagacha ({pay.days_until_block} kun qoldi)
                      </span>
                    </div>
                  )}
                </div>
                <div
                  className={`mt-4 pt-3 border-t border-slate-100 text-xs font-medium ${
                    isBlocked ? "text-rose-600" : "text-indigo-600"
                  }`}
                >
                  {isBlocked ? "Bloklangan — Ma'muriyatga murojaat qiling" : "Open Lessons & Assignments"}
                </div>
              </Link>
            );
          })}

          {groups.length === 0 && (
            <div className="sm:col-span-2 bg-white border border-dashed border-slate-300 rounded-xl p-10 text-center text-sm text-slate-500">
              You are not enrolled in any study groups yet.
            </div>
          )}
        </div>

        <div className="space-y-5">
          {attendance && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <div className="flex items-center justify-between pb-2.5 border-b border-slate-100">
                <div className="flex items-center gap-2">
                  <CalendarCheck className="w-4 h-4 text-emerald-600" />
                  <h2 className="font-semibold text-sm text-slate-900">Mening davomatim</h2>
                </div>
                {attendance.summary.attendance_rate_pct !== null && (
                  <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700">
                    {attendance.summary.attendance_rate_pct}%
                  </span>
                )}
              </div>
              <div className="grid grid-cols-4 gap-1.5 text-center text-[11px]">
                <div className="p-2 rounded-lg bg-emerald-50 text-emerald-700">
                  <div className="font-bold text-sm">{attendance.summary.present}</div>
                  <div>Keldi</div>
                </div>
                <div className="p-2 rounded-lg bg-amber-50 text-amber-700">
                  <div className="font-bold text-sm">{attendance.summary.late}</div>
                  <div>Kech</div>
                </div>
                <div className="p-2 rounded-lg bg-blue-50 text-blue-700">
                  <div className="font-bold text-sm">{attendance.summary.excused}</div>
                  <div>Sababli</div>
                </div>
                <div className="p-2 rounded-lg bg-rose-50 text-rose-700">
                  <div className="font-bold text-sm">{attendance.summary.absent}</div>
                  <div>Kelmadi</div>
                </div>
              </div>
              {attendance.records.length > 0 && (
                <div className="space-y-1.5 max-h-36 overflow-y-auto pt-1">
                  {attendance.records.slice(0, 6).map((r) => (
                    <div key={r.id} className="flex items-center justify-between text-xs py-1 border-b border-slate-50">
                      <span className="text-slate-600 truncate">
                        {r.session_date} • {r.group_name}
                      </span>
                      <span className="font-medium uppercase text-[10px] text-slate-700">{r.status}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 h-fit">
          <div className="flex items-center gap-2 pb-2.5 border-b border-slate-100">
            <MessageSquareQuote className="w-4 h-4 text-amber-600" />
            <div>
              <h2 className="font-semibold text-sm text-slate-900">Questions to Ask in Class</h2>
              <p className="text-xs text-slate-500">All timestamped notes across your videos</p>
            </div>
          </div>

          <div className="space-y-2.5 max-h-[420px] overflow-y-auto">
            {questions.map((q) => (
              <div
                key={q.id}
                className={`p-3 rounded-lg border text-xs ${
                  q.is_resolved ? "bg-slate-50 border-slate-200 opacity-65" : "bg-amber-50/50 border-amber-200"
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-1">
                  <Link
                    to={`/student/groups/${q.group_id}?materialId=${q.material_id}`}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-700 font-mono text-[11px]"
                  >
                    <Clock className="w-3 h-3" /> {fmtTime(q.timestamp_seconds)}
                  </Link>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void toggleResolved(q)}
                      className="text-slate-400 hover:text-emerald-600 cursor-pointer"
                      title="Toggle asked"
                    >
                      <CheckCircle2 className={`w-4 h-4 ${q.is_resolved ? "text-emerald-600" : ""}`} />
                    </button>
                    <button
                      type="button"
                      onClick={() => void deleteQuestion(q.id)}
                      className="text-slate-400 hover:text-rose-600 cursor-pointer"
                      title="Delete"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                <p className={`text-slate-800 ${q.is_resolved ? "line-through" : ""}`}>{q.question_text}</p>
                <div className="text-[11px] text-slate-400 mt-1 truncate">
                  {q.lesson_title} • {q.material_title}
                </div>
              </div>
            ))}
            {questions.length === 0 && (
              <p className="text-xs text-slate-400 text-center py-6">
                No saved video questions yet.
              </p>
            )}
          </div>
        </div>
        </div>
      </div>

      {showPaymentModal && (
        <PaymentSubmitModal
          groups={groups}
          onClose={() => setShowPaymentModal(false)}
          onSubmitted={() => void load()}
        />
      )}
    </div>
  );
};
