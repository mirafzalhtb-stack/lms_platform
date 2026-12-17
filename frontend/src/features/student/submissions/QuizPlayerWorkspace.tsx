import React, { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Award,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Eye,
  Play,
  Save,
  Send,
  XCircle,
} from "lucide-react";
import { getApiErrorMessage } from "../../../api/client";
import {
  quizApi,
  type AssignmentDetail,
  type QuizAttemptQuestionDTO,
  type QuizAttemptResponse,
  type QuizSummaryResponse,
} from "../../../api/endpoints";
import { useToast } from "../../../components/ui/ToastContext";

interface QuizPlayerWorkspaceProps {
  assignment: AssignmentDetail;
  onSubmitted?: () => void;
}

function formatTimer(seconds: number | null): string {
  if (seconds === null) return "Cheklanmagan";
  const s = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function isAnswered(ans: unknown): boolean {
  if (!ans || typeof ans !== "object") return false;
  const obj = ans as Record<string, unknown>;
  if (typeof obj.key === "string" && obj.key.trim()) return true;
  if (Array.isArray(obj.keys) && obj.keys.length > 0) return true;
  if (typeof obj.value === "boolean") return true;
  if (typeof obj.value === "number" && !Number.isNaN(obj.value)) return true;
  if (typeof obj.value === "string" && obj.value.trim() !== "") return true;
  if (typeof obj.text === "string" && obj.text.trim() !== "") return true;
  return false;
}

function formatCorrectAnswerForReview(q: QuizAttemptQuestionDTO): string {
  const ca = q.correct_answer;
  if (!ca) return "";
  if (q.question_type === "single_choice") return String(ca.key ?? "");
  if (q.question_type === "multiple_choice") {
    return Array.isArray(ca.keys) ? ca.keys.join(", ") : "";
  }
  if (q.question_type === "true_false") return ca.value ? "To'g'ri (True)" : "Noto'g'ri (False)";
  if (q.question_type === "short_answer") {
    return Array.isArray(ca.accepted) ? ca.accepted.join(" / ") : "";
  }
  if (q.question_type === "numeric") {
    const tol = Number(ca.tolerance ?? 0);
    return `${String(ca.value ?? "")}${tol > 0 ? ` (±${tol})` : ""}`;
  }
  return "";
}

export const QuizPlayerWorkspace: React.FC<QuizPlayerWorkspaceProps> = ({
  assignment,
  onSubmitted,
}) => {
  const { notify } = useToast();

  const [summary, setSummary] = useState<QuizSummaryResponse | null>(null);
  const [attempt, setAttempt] = useState<QuizAttemptResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [starting, setStarting] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [answers, setAnswers] = useState<Record<string, Record<string, unknown>>>({});
  const [currentIdx, setCurrentIdx] = useState(0);
  const [remainingSec, setRemainingSec] = useState<number | null>(null);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [lastSavedTime, setLastSavedTime] = useState<string>("");
  const [tabSwitchCount, setTabSwitchCount] = useState(0);

  const answersRef = useRef(answers);
  answersRef.current = answers;
  const tabSwitchRef = useRef(tabSwitchCount);
  tabSwitchRef.current = tabSwitchCount;
  const autoSaveTimerRef = useRef<number | null>(null);
  const autoSubmitFiredRef = useRef(false);

  const loadSummary = async () => {
    setLoading(true);
    try {
      const s = await quizApi.getSummary(assignment.id);
      setSummary(s);
    } catch (err) {
      notify(getApiErrorMessage(err, "Test ma'lumotlarini yuklab bo'lmadi."), "error");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadSummary();
  }, [assignment.id]);

  // Hydrate answers map when entering an active attempt
  const hydrateAttempt = (att: QuizAttemptResponse) => {
    setAttempt(att);
    const initial: Record<string, Record<string, unknown>> = {};
    for (const q of att.questions) {
      if (q.student_answer && typeof q.student_answer === "object") {
        initial[q.question_id] = q.student_answer;
      }
    }
    setAnswers(initial);
    setCurrentIdx(0);
    setRemainingSec(att.remaining_seconds);
    setTabSwitchCount(att.tab_switch_count || 0);
    autoSubmitFiredRef.current = false;
  };

  // Track tab-switch count strictly as informational (never auto-fails)
  useEffect(() => {
    if (!attempt || attempt.status !== "in_progress") return;
    const onVisibility = () => {
      if (document.hidden) {
        setTabSwitchCount((c) => {
          const next = c + 1;
          tabSwitchRef.current = next;
          return next;
        });
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [attempt?.attempt_id, attempt?.status]);

  // Server-synced countdown timer
  useEffect(() => {
    if (!attempt || attempt.status !== "in_progress" || remainingSec === null) return;
    if (remainingSec <= 0) {
      if (!autoSubmitFiredRef.current) {
        autoSubmitFiredRef.current = true;
        void handleSubmit(true);
      }
      return;
    }
    const id = window.setInterval(() => {
      setRemainingSec((prev) => {
        if (prev === null) return null;
        return Math.max(0, prev - 1);
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [attempt?.attempt_id, attempt?.status, remainingSec !== null && remainingSec <= 0]);

  const flushAutosave = async (explicitAnswers?: Record<string, Record<string, unknown>>) => {
    if (!attempt || attempt.status !== "in_progress") return;
    setSaveState("saving");
    try {
      const res = await quizApi.saveAnswers(attempt.attempt_id, {
        answers: explicitAnswers ?? answersRef.current,
        tab_switch_count: tabSwitchRef.current,
      });
      if (res.auto_submitted && res.attempt) {
        setAttempt(res.attempt);
        notify("Vaqt tugadi! Test avtomatik topshirildi.", "error");
        await loadSummary();
        onSubmitted?.();
        return;
      }
      if (res.remaining_seconds !== undefined) {
        setRemainingSec(res.remaining_seconds);
      }
      setSaveState("saved");
      setLastSavedTime(new Date().toLocaleTimeString("uz-UZ", { hour: "2-digit", minute: "2-digit", second: "2-digit" }));
    } catch {
      setSaveState("error");
    }
  };

  const setQuestionAnswer = (questionId: string, val: Record<string, unknown>) => {
    setAnswers((prev) => {
      const next = { ...prev, [questionId]: val };
      answersRef.current = next;
      if (autoSaveTimerRef.current) {
        window.clearTimeout(autoSaveTimerRef.current);
      }
      autoSaveTimerRef.current = window.setTimeout(() => {
        void flushAutosave(next);
      }, 650);
      return next;
    });
  };

  const handleStartOrResume = async () => {
    setStarting(true);
    try {
      const att = await quizApi.startAttempt(assignment.id);
      hydrateAttempt(att);
    } catch (err) {
      notify(getApiErrorMessage(err, "Testni boshlab bo'lmadi."), "error");
    } finally {
      setStarting(false);
    }
  };

  const handleViewPastAttempt = async (attemptId: string) => {
    try {
      const att = await quizApi.getAttempt(attemptId);
      setAttempt(att);
    } catch (err) {
      notify(getApiErrorMessage(err, "Natijani yuklab bo'lmadi."), "error");
    }
  };

  const handleSubmit = async (isAuto = false) => {
    if (!attempt || submitting) return;
    if (!isAuto) {
      const unanswered = attempt.questions.filter((q) => !isAnswered(answersRef.current[q.question_id])).length;
      const msg =
        unanswered > 0
          ? `${unanswered} ta savolga javob berilmagan. Baribir topshirasizmi?`
          : "Testni yakunlab topshirishga ishonchingiz komilmi?";
      if (!window.confirm(msg)) return;
    }
    if (autoSaveTimerRef.current) {
      window.clearTimeout(autoSaveTimerRef.current);
    }
    setSubmitting(true);
    try {
      const graded = await quizApi.submitAttempt(attempt.attempt_id, {
        answers: answersRef.current,
        tab_switch_count: tabSwitchRef.current,
      });
      setAttempt(graded);
      notify(
        graded.auto_submitted
          ? "Vaqt tugaganligi sababli test avtomatik topshirildi."
          : "Test topshirildi va serverda baholandi!",
        "success"
      );
      await loadSummary();
      onSubmitted?.();
    } catch (err) {
      notify(getApiErrorMessage(err, "Testni topshirishda xatolik."), "error");
    } finally {
      setSubmitting(false);
    }
  };

  if (loading && !attempt) {
    return <div className="p-8 text-center text-sm text-slate-500">Test yuklanmoqda...</div>;
  }

  // 1. Active Attempt View
  if (attempt && attempt.status === "in_progress") {
    const q = attempt.questions[currentIdx];
    const answeredCount = attempt.questions.filter((item) =>
      isAnswered(answers[item.question_id])
    ).length;
    const isLowTime = remainingSec !== null && remainingSec <= 120;

    return (
      <div className="space-y-5">
        {/* Top sticky bar: Timer + Autosave + Submit */}
        <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3 sticky top-2 z-20 shadow-sm">
          <div className="flex items-center gap-3">
            <div
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-mono text-sm font-bold ${
                isLowTime
                  ? "bg-rose-100 text-rose-700 animate-pulse"
                  : "bg-indigo-50 text-indigo-700"
              }`}
            >
              <Clock className="w-4 h-4" />
              {formatTimer(remainingSec)}
            </div>
            <div className="text-xs text-slate-600">
              Javob berilgan: <strong>{answeredCount}</strong> / {attempt.questions.length}
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className="text-xs text-slate-500 inline-flex items-center gap-1">
              <Save className="w-3.5 h-3.5" />
              {saveState === "saving"
                ? "Saqlanmoqda..."
                : saveState === "saved"
                  ? `Saqlandi (${lastSavedTime})`
                  : saveState === "error"
                    ? "Saqlashda xatolik"
                    : "Avto-saqlash faol"}
            </div>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleSubmit(false)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
              {submitting ? "Topshirilmoqda..." : "Testni yakunlash"}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-4 gap-5">
          {/* Question Area */}
          {q && (
            <div className="lg:col-span-3 bg-white border border-slate-200 rounded-xl p-6 space-y-5">
              <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
                <span className="text-xs font-semibold uppercase tracking-wide text-indigo-600">
                  Savol {q.index} / {attempt.questions.length}
                </span>
                <span className="text-xs px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 font-medium">
                  {q.points} ball
                </span>
              </div>

              <div className="text-base font-medium text-slate-900 whitespace-pre-wrap leading-relaxed">
                {q.text}
              </div>

              {/* Input by question type */}
              {q.question_type === "single_choice" && (
                <div className="space-y-2.5">
                  {q.options.map((opt) => {
                    const selected = (answers[q.question_id]?.key as string | undefined) === opt.key;
                    return (
                      <label
                        key={opt.key}
                        className={`flex items-start gap-3 p-3.5 rounded-xl border transition cursor-pointer ${
                          selected
                            ? "border-indigo-500 bg-indigo-50/70"
                            : "border-slate-200 hover:border-slate-300"
                        }`}
                      >
                        <input
                          type="radio"
                          name={`q-${q.question_id}`}
                          checked={selected}
                          onChange={() => setQuestionAnswer(q.question_id, { key: opt.key })}
                          className="mt-0.5"
                        />
                        <span className="text-sm text-slate-800">
                          <strong className="font-mono mr-1.5">{opt.key}.</strong>
                          {opt.label}
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}

              {q.question_type === "multiple_choice" && (
                <div className="space-y-2.5">
                  <div className="text-xs text-slate-500">Bir nechta to'g'ri javobni belgilang:</div>
                  {q.options.map((opt) => {
                    const currentKeys = Array.isArray(answers[q.question_id]?.keys)
                      ? (answers[q.question_id].keys as string[])
                      : [];
                    const checked = currentKeys.includes(opt.key);
                    return (
                      <label
                        key={opt.key}
                        className={`flex items-start gap-3 p-3.5 rounded-xl border transition cursor-pointer ${
                          checked
                            ? "border-indigo-500 bg-indigo-50/70"
                            : "border-slate-200 hover:border-slate-300"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {
                            const nextKeys = checked
                              ? currentKeys.filter((k) => k !== opt.key)
                              : [...currentKeys, opt.key];
                            setQuestionAnswer(q.question_id, { keys: nextKeys });
                          }}
                          className="mt-0.5"
                        />
                        <span className="text-sm text-slate-800">
                          <strong className="font-mono mr-1.5">{opt.key}.</strong>
                          {opt.label}
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}

              {q.question_type === "true_false" && (
                <div className="grid grid-cols-2 gap-3">
                  {[
                    { val: true, label: "To'g'ri (True)" },
                    { val: false, label: "Noto'g'ri (False)" },
                  ].map((opt) => {
                    const selected = answers[q.question_id]?.value === opt.val;
                    return (
                      <button
                        key={String(opt.val)}
                        type="button"
                        onClick={() => setQuestionAnswer(q.question_id, { value: opt.val })}
                        className={`p-4 rounded-xl border text-sm font-semibold transition cursor-pointer ${
                          selected
                            ? "border-indigo-600 bg-indigo-50 text-indigo-800"
                            : "border-slate-200 hover:border-slate-300 text-slate-700"
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              )}

              {q.question_type === "short_answer" && (
                <div>
                  <input
                    type="text"
                    value={String(answers[q.question_id]?.text ?? "")}
                    onChange={(e) => setQuestionAnswer(q.question_id, { text: e.target.value })}
                    placeholder="Javobingizni yozing..."
                    className="w-full px-4 py-3 border border-slate-300 rounded-xl text-sm"
                  />
                </div>
              )}

              {q.question_type === "numeric" && (
                <div>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={String(answers[q.question_id]?.value ?? "")}
                    onChange={(e) => setQuestionAnswer(q.question_id, { value: e.target.value })}
                    placeholder="Sonli javobni kiriting (masalan: 3.14)"
                    className="w-full px-4 py-3 border border-slate-300 rounded-xl text-sm font-mono"
                  />
                </div>
              )}

              {/* Prev / Next Navigation */}
              <div className="flex items-center justify-between pt-4 border-t border-slate-100">
                <button
                  type="button"
                  disabled={currentIdx === 0}
                  onClick={() => {
                    void flushAutosave();
                    setCurrentIdx((i) => Math.max(0, i - 1));
                  }}
                  className="inline-flex items-center gap-1 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" /> Oldingi
                </button>
                <button
                  type="button"
                  disabled={currentIdx === attempt.questions.length - 1}
                  onClick={() => {
                    void flushAutosave();
                    setCurrentIdx((i) => Math.min(attempt.questions.length - 1, i + 1));
                  }}
                  className="inline-flex items-center gap-1 px-3.5 py-2 text-xs font-medium rounded-lg bg-slate-900 hover:bg-slate-800 text-white disabled:opacity-40 cursor-pointer"
                >
                  Keyingi <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* Question Navigation Grid */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 h-fit space-y-3">
            <div className="text-xs font-semibold text-slate-700 uppercase tracking-wide">
              Savollar navigatsiyasi
            </div>
            <div className="grid grid-cols-5 gap-2">
              {attempt.questions.map((item, idx) => {
                const done = isAnswered(answers[item.question_id]);
                const active = idx === currentIdx;
                return (
                  <button
                    key={item.question_id}
                    type="button"
                    onClick={() => {
                      void flushAutosave();
                      setCurrentIdx(idx);
                    }}
                    className={`h-9 rounded-lg text-xs font-semibold border transition cursor-pointer ${
                      active
                        ? "border-indigo-600 bg-indigo-600 text-white"
                        : done
                          ? "border-emerald-300 bg-emerald-50 text-emerald-800"
                          : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    {idx + 1}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // 2. Graded Result View
  if (attempt && attempt.status === "graded") {
    return (
      <div className="space-y-5">
        <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              {attempt.passed ? (
                <div className="w-12 h-12 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center">
                  <Award className="w-6 h-6" />
                </div>
              ) : (
                <div className="w-12 h-12 rounded-xl bg-rose-100 text-rose-700 flex items-center justify-center">
                  <XCircle className="w-6 h-6" />
                </div>
              )}
              <div>
                <div className="text-lg font-bold text-slate-900">
                  {attempt.passed ? "Tabriklaymiz, testdan o'tdingiz!" : "O'tish baliga yetmadingiz"}
                </div>
                <div className="text-xs text-slate-500">
                  Urinish #{attempt.attempt_number} • O'tish chegarasi: {attempt.pass_score_pct}%
                  {attempt.auto_submitted ? " • Vaqt tugagani sababli avtomatik topshirildi" : ""}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-3">
              <div className="text-right">
                <div className="text-2xl font-bold text-indigo-700">
                  {attempt.scaled_score} / {attempt.max_score}
                </div>
                <div className="text-xs font-semibold text-slate-500">
                  {attempt.percentage}% ({attempt.raw_score} / {attempt.raw_max_score} savol balli)
                </div>
              </div>
              <button
                type="button"
                onClick={() => setAttempt(null)}
                className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-700 cursor-pointer"
              >
                Orqaga
              </button>
            </div>
          </div>

          {!attempt.answers_revealed && (
            <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              {attempt.show_correct_answers === "never"
                ? "Ushbu testda to'g'ri javoblar ko'rsatilmaydi."
                : "To'g'ri javoblar va izohlar topshirish muddati (due date) tugagandan so'ng ko'rinadi."}
            </div>
          )}
        </div>

        {/* Question breakdown */}
        <div className="space-y-3">
          {attempt.questions.map((q) => (
            <div
              key={q.question_id}
              className={`bg-white border rounded-xl p-4 space-y-2 ${
                q.is_correct
                  ? "border-emerald-200"
                  : q.is_partial
                    ? "border-amber-200"
                    : "border-rose-200"
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="text-sm font-medium text-slate-900">
                  <span className="font-bold text-slate-500 mr-1.5">#{q.index}.</span>
                  {q.text}
                </div>
                <span
                  className={`text-xs font-semibold px-2 py-0.5 rounded-full shrink-0 ${
                    q.is_correct
                      ? "bg-emerald-50 text-emerald-700"
                      : q.is_partial
                        ? "bg-amber-50 text-amber-700"
                        : "bg-rose-50 text-rose-700"
                  }`}
                >
                  {q.awarded_points ?? 0} / {q.points} ball
                </span>
              </div>

              <div className="text-xs text-slate-600">
                Sizning javobingiz:{" "}
                <strong className="text-slate-900">
                  {q.student_answer
                    ? JSON.stringify(
                        q.student_answer.key ??
                          q.student_answer.keys ??
                          q.student_answer.text ??
                          q.student_answer.value ??
                          "—"
                      ).replace(/^"|"$/g, "")
                    : "Javob berilmagan"}
                </strong>
              </div>

              {attempt.answers_revealed && q.correct_answer && (
                <div className="p-2.5 rounded-lg bg-emerald-50/70 border border-emerald-200 text-xs space-y-1">
                  <div className="text-emerald-800 font-semibold">
                    To'g'ri javob: {formatCorrectAnswerForReview(q)}
                  </div>
                  {q.explanation && <div className="text-slate-700">{q.explanation}</div>}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    );
  }

  // 3. Pre-Start Lobby & Attempt History
  if (!summary) return null;

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-6">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
          <div className="text-[11px] text-slate-500">Savollar soni</div>
          <div className="text-lg font-bold text-slate-900 mt-0.5">{summary.question_count} ta</div>
        </div>
        <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
          <div className="text-[11px] text-slate-500">Vaqt chegarasi</div>
          <div className="text-lg font-bold text-slate-900 mt-0.5">
            {summary.time_limit_minutes ? `${summary.time_limit_minutes} daqiqa` : "Cheklanmagan"}
          </div>
        </div>
        <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
          <div className="text-[11px] text-slate-500">Urinishlar</div>
          <div className="text-lg font-bold text-slate-900 mt-0.5">
            {summary.attempts_used} / {summary.max_attempts}
          </div>
        </div>
        <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
          <div className="text-[11px] text-slate-500">O'tish bali</div>
          <div className="text-lg font-bold text-slate-900 mt-0.5">{summary.pass_score_pct}%</div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-slate-500">
          {summary.open_attempt_id
            ? "Sizda davom etayotgan ochiq urinish mavjud."
            : summary.is_past_due
              ? "Ushbu testning topshirish muddati tugagan."
              : summary.attempts_remaining === 0
                ? "Barcha urinishlardan foydalanib bo'ldingiz."
                : "Testni boshlaganingizdan so'ng taymer server tomonidan hisoblanadi."}
        </div>

        {(summary.open_attempt_id || (!summary.is_past_due && summary.attempts_remaining > 0)) && (
          <button
            type="button"
            disabled={starting}
            onClick={() => void handleStartOrResume()}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold disabled:opacity-50 cursor-pointer"
          >
            <Play className="w-4 h-4" />
            {starting
              ? "Tayyorlanmoqda..."
              : summary.open_attempt_id
                ? "Testni davom ettirish"
                : "Testni boshlash"}
          </button>
        )}
      </div>

      {summary.attempts.length > 0 && (
        <div className="space-y-2 pt-3 border-t border-slate-100">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Oldingi urinishlaringiz
          </h3>
          <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
            {summary.attempts.map((a) => (
              <div
                key={a.attempt_id}
                className="p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs"
              >
                <div className="flex items-center gap-2.5">
                  {a.passed ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  ) : (
                    <XCircle className="w-4 h-4 text-rose-500" />
                  )}
                  <div>
                    <div className="font-semibold text-slate-900">
                      Urinish #{a.attempt_number} — {a.scaled_score} / {summary.max_score} ({a.percentage}%)
                    </div>
                    <div className="text-slate-500">
                      {a.submitted_at ? new Date(a.submitted_at).toLocaleString() : "Jarayonda"}
                      {a.auto_submitted ? " • Avto-topshirilgan" : ""}
                    </div>
                  </div>
                </div>
                {a.status === "graded" && (
                  <button
                    type="button"
                    onClick={() => void handleViewPastAttempt(a.attempt_id)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 font-medium cursor-pointer"
                  >
                    <Eye className="w-3.5 h-3.5" /> Natijani ko'rish
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
