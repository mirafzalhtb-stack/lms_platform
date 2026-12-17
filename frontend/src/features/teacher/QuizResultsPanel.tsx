import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Eye,
  FileSpreadsheet,
  RefreshCw,
  Wrench,
  X,
  XCircle,
} from "lucide-react";
import { getApiErrorMessage } from "../../api/client";
import {
  quizApi,
  type QuizAttemptResponse,
  type QuizQuestionStat,
  type QuizResultsResponse,
} from "../../api/endpoints";
import { useToast } from "../../components/ui/ToastContext";

interface QuizResultsPanelProps {
  assignmentId: string;
}

export const QuizResultsPanel: React.FC<QuizResultsPanelProps> = ({ assignmentId }) => {
  const { t } = useTranslation("quiz");
  const { notify } = useToast();
  const [data, setData] = useState<QuizResultsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<"students" | "questions">("students");
  const [regrading, setRegrading] = useState(false);

  // Regrade single question modal
  const [fixingQuestion, setFixingQuestion] = useState<QuizQuestionStat | null>(null);
  const [fixAnswerVal, setFixAnswerVal] = useState("");
  const [fixTolerance, setFixTolerance] = useState("0");
  const [fixPoints, setFixPoints] = useState("1");
  const [fixReason, setFixReason] = useState("");

  // Inspect student attempt modal
  const [inspectedAttempt, setInspectedAttempt] = useState<QuizAttemptResponse | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const res = await quizApi.getResults(assignmentId);
      setData(res);
    } catch (err) {
      notify(getApiErrorMessage(err, t("results.toast.loadError")), "error");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [assignmentId]);

  const openFixModal = (q: QuizQuestionStat) => {
    setFixingQuestion(q);
    setFixPoints(String(q.points));
    setFixReason("");
    const ca = q.correct_answer_json || {};
    if (q.question_type === "single_choice") setFixAnswerVal(String(ca.key ?? ""));
    else if (q.question_type === "multiple_choice")
      setFixAnswerVal(Array.isArray(ca.keys) ? ca.keys.join(",") : "");
    else if (q.question_type === "true_false") setFixAnswerVal(ca.value ? "true" : "false");
    else if (q.question_type === "short_answer")
      setFixAnswerVal(Array.isArray(ca.accepted) ? ca.accepted.join(" | ") : "");
    else if (q.question_type === "numeric") {
      setFixAnswerVal(String(ca.value ?? ""));
      setFixTolerance(String(ca.tolerance ?? 0));
    }
  };

  const handleRegradeAll = async () => {
    setRegrading(true);
    try {
      const res = await quizApi.regrade(assignmentId, {
        reason: t("results.regradeAllReason"),
      });
      notify(
        t("results.toast.regradeAllSuccess", {
          regraded: res.regraded_attempts,
          changed: res.changed_attempts,
        }),
        "success"
      );
      await load();
    } catch (err) {
      notify(getApiErrorMessage(err, t("results.toast.regradeError")), "error");
    } finally {
      setRegrading(false);
    }
  };

  const handleFixAndRegrade = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fixingQuestion) return;
    setRegrading(true);
    try {
      let correctJson: Record<string, unknown> = {};
      if (fixingQuestion.question_type === "single_choice") {
        correctJson = { key: fixAnswerVal.trim().toUpperCase() };
      } else if (fixingQuestion.question_type === "multiple_choice") {
        correctJson = {
          keys: fixAnswerVal
            .split(",")
            .map((s) => s.trim().toUpperCase())
            .filter(Boolean),
        };
      } else if (fixingQuestion.question_type === "true_false") {
        correctJson = { value: fixAnswerVal.trim().toLowerCase() === "true" };
      } else if (fixingQuestion.question_type === "short_answer") {
        correctJson = {
          accepted: fixAnswerVal
            .split("|")
            .map((s) => s.trim())
            .filter(Boolean),
        };
      } else if (fixingQuestion.question_type === "numeric") {
        correctJson = {
          value: Number(fixAnswerVal.replace(",", ".")),
          tolerance: Math.abs(Number(fixTolerance.replace(",", ".") || 0)),
        };
      }

      const res = await quizApi.regrade(assignmentId, {
        question_update: {
          question_id: fixingQuestion.question_id,
          correct_answer_json: correctJson,
          points: Number(fixPoints || fixingQuestion.points),
        },
        reason: fixReason.trim() || t("results.fixRegradeDefaultReason"),
      });
      notify(
        t("results.toast.fixRegradeSuccess", {
          regraded: res.regraded_attempts,
          changed: res.changed_attempts,
        }),
        "success"
      );
      setFixingQuestion(null);
      await load();
    } catch (err) {
      notify(getApiErrorMessage(err, t("results.toast.regradeError")), "error");
    } finally {
      setRegrading(false);
    }
  };

  if (loading || !data) {
    return <div className="p-8 text-center text-sm text-slate-400">{t("results.loading")}</div>;
  }

  const getFixHint = (qType: string): string => {
    if (qType === "multiple_choice") return t("results.fixModal.hintMultiple");
    if (qType === "short_answer") return t("results.fixModal.hintShort");
    if (qType === "true_false") return t("results.fixModal.hintBool");
    return t("results.fixModal.hintValue");
  };

  return (
    <div className="space-y-5">
      {/* KPI Summary */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-[11px] text-slate-500">{t("results.kpi.attempted")}</div>
          <div className="text-xl font-bold text-slate-900 mt-1">
            {data.summary.attempted_students} / {data.summary.total_students}
          </div>
        </div>
        <div className="bg-white border border-emerald-200 rounded-xl p-4">
          <div className="text-[11px] text-emerald-700">{t("results.kpi.passed")}</div>
          <div className="text-xl font-bold text-emerald-700 mt-1">
            {t("results.kpi.passedCount", { count: data.summary.passed_students })}
          </div>
        </div>
        <div className="bg-white border border-indigo-200 rounded-xl p-4">
          <div className="text-[11px] text-indigo-700">{t("results.kpi.averagePct")}</div>
          <div className="text-xl font-bold text-indigo-700 mt-1">
            {data.summary.average_pct}%
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-[11px] text-slate-500">{t("results.kpi.highestPct")}</div>
          <div className="text-xl font-bold text-slate-900 mt-1">{data.summary.highest_pct}%</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-[11px] text-slate-500">{t("results.kpi.lowestPct")}</div>
          <div className="text-xl font-bold text-slate-900 mt-1">{data.summary.lowest_pct}%</div>
        </div>
      </div>

      {/* Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => setTab("students")}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
              tab === "students" ? "bg-white text-slate-900 shadow-xs" : "text-slate-600"
            }`}
          >
            {t("results.tabs.students", { count: data.student_results.length })}
          </button>
          <button
            type="button"
            onClick={() => setTab("questions")}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer inline-flex items-center gap-1 ${
              tab === "questions" ? "bg-white text-slate-900 shadow-xs" : "text-slate-600"
            }`}
          >
            <BarChart3 className="w-3.5 h-3.5" />
            {t("results.tabs.questions", { count: data.question_stats.length })}
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={regrading}
            onClick={() => void handleRegradeAll()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-amber-200 bg-amber-50 hover:bg-amber-100 text-amber-800 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${regrading ? "animate-spin" : ""}`} />
            {t("results.regradeAll")}
          </button>
          <button
            type="button"
            onClick={() => void quizApi.exportResultsXlsx(assignmentId)}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            {t("results.exportXlsx")}
          </button>
        </div>
      </div>

      {/* Tab 1: Per-Student Results */}
      {tab === "students" && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-500 uppercase text-[10px]">
              <tr>
                <th className="text-left px-4 py-2.5 font-semibold">{t("results.table.student")}</th>
                <th className="text-center px-3 py-2.5 font-semibold">{t("results.table.attempts")}</th>
                <th className="text-right px-3 py-2.5 font-semibold">{t("results.table.score")}</th>
                <th className="text-right px-3 py-2.5 font-semibold">{t("results.table.percentage")}</th>
                <th className="text-center px-3 py-2.5 font-semibold">{t("results.table.status")}</th>
                <th className="text-center px-3 py-2.5 font-semibold">{t("results.table.tabSwitches")}</th>
                <th className="text-right px-3 py-2.5 font-semibold">{t("results.table.duration")}</th>
                <th className="text-right px-4 py-2.5 font-semibold">{t("results.table.view")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.student_results.map((r) => (
                <tr key={r.student_id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-3">
                    <div className="font-semibold text-slate-900">{r.full_name}</div>
                    <div className="text-[11px] text-slate-400">{r.email}</div>
                  </td>
                  <td className="text-center px-3 py-3 text-slate-600">{r.attempts_count}</td>
                  <td className="text-right px-3 py-3 font-bold text-slate-900">
                    {r.latest_score !== null ? `${r.latest_score} / ${data.assignment.max_score}` : "—"}
                  </td>
                  <td className="text-right px-3 py-3 font-semibold text-indigo-700">
                    {r.percentage !== null ? `${r.percentage}%` : "—"}
                  </td>
                  <td className="text-center px-3 py-3">
                    {r.passed === true ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-medium">
                        <CheckCircle2 className="w-3 h-3" /> {t("results.status.passed")}
                      </span>
                    ) : r.passed === false ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 font-medium">
                        <XCircle className="w-3 h-3" /> {t("results.status.failed")}
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-500">
                        {r.status === "in_progress"
                          ? t("results.status.inProgress")
                          : t("results.status.notStarted")}
                      </span>
                    )}
                    {r.auto_submitted && (
                      <div className="text-[10px] text-amber-600 mt-0.5">
                        {t("results.status.autoSubmitted")}
                      </div>
                    )}
                  </td>
                  <td className="text-center px-3 py-3">
                    {r.tab_switch_count > 0 ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-50 text-amber-700 font-medium">
                        <AlertTriangle className="w-3 h-3" /> {r.tab_switch_count}
                      </span>
                    ) : (
                      <span className="text-slate-400">0</span>
                    )}
                  </td>
                  <td className="text-right px-3 py-3 text-slate-600 font-mono">
                    {r.duration_seconds !== null
                      ? t("results.duration", {
                          minutes: Math.floor(r.duration_seconds / 60),
                          seconds: r.duration_seconds % 60,
                        })
                      : "—"}
                  </td>
                  <td className="text-right px-4 py-3">
                    {r.latest_attempt_id && (
                      <button
                        type="button"
                        onClick={async () => {
                          const att = await quizApi.getAttempt(r.latest_attempt_id!);
                          setInspectedAttempt(att);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 font-medium cursor-pointer"
                      >
                        <Eye className="w-3 h-3" /> {t("results.viewAttempt")}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Tab 2: Per-Question Statistics */}
      {tab === "questions" && (
        <div className="space-y-3">
          {data.question_stats.map((q, idx) => (
            <div key={q.question_id} className="bg-white border border-slate-200 rounded-xl p-4 space-y-2.5">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="text-xs font-semibold text-slate-500">
                    {t("results.questions.number", { num: idx + 1 })} •{" "}
                    {t(`types.${q.question_type}`, { defaultValue: q.question_type })} •{" "}
                    {t("results.questions.points", { points: q.points })}
                  </div>
                  <div className="text-sm font-medium text-slate-900">{q.text}</div>
                </div>
                <button
                  type="button"
                  onClick={() => openFixModal(q)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded-lg border border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100 font-medium shrink-0 cursor-pointer"
                >
                  <Wrench className="w-3.5 h-3.5" /> {t("results.questions.fixAndRegrade")}
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs pt-1">
                <div className="p-2.5 rounded-lg bg-slate-50">
                  <div className="text-slate-500">{t("results.questions.correctRate")}</div>
                  <div className="font-bold text-slate-900 mt-0.5">
                    {q.correct_rate_pct}% ({q.correct_count}/{q.total_answered})
                  </div>
                  <div className="w-full h-1.5 bg-slate-200 rounded-full mt-1.5 overflow-hidden">
                    <div
                      className="h-full bg-emerald-500 rounded-full"
                      style={{ width: `${q.correct_rate_pct}%` }}
                    />
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-rose-50/70">
                  <div className="text-rose-700">{t("results.questions.mostChosenWrong")}</div>
                  <div className="font-bold text-rose-800 mt-0.5">
                    {q.most_chosen_wrong_option
                      ? t("results.questions.wrongCount", {
                          option: q.most_chosen_wrong_option,
                          count: q.most_chosen_wrong_count,
                        })
                      : t("results.questions.noWrongAnswers")}
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-emerald-50/70">
                  <div className="text-emerald-700">
                    {t("results.questions.currentCorrectAnswer")}
                  </div>
                  <div className="font-mono font-bold text-emerald-900 mt-0.5 truncate">
                    {JSON.stringify(q.correct_answer_json)}
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Fix & Regrade Modal */}
      {fixingQuestion && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-lg p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-slate-900 text-sm">{t("results.fixModal.title")}</h3>
              <button
                type="button"
                onClick={() => setFixingQuestion(null)}
                title={t("results.fixModal.closeTitle")}
                aria-label={t("results.fixModal.closeTitle")}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600 bg-slate-50 p-3 rounded-lg">{fixingQuestion.text}</p>
            <form onSubmit={handleFixAndRegrade} className="space-y-3 text-xs">
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  {t("results.fixModal.newAnswerLabel", {
                    hint: getFixHint(fixingQuestion.question_type),
                  })}
                </label>
                <input
                  required
                  value={fixAnswerVal}
                  onChange={(e) => setFixAnswerVal(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              {fixingQuestion.question_type === "numeric" && (
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    {t("results.fixModal.tolerance")}
                  </label>
                  <input
                    value={fixTolerance}
                    onChange={(e) => setFixTolerance(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              )}
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  {t("results.fixModal.points")}
                </label>
                <input
                  type="number"
                  min={0.5}
                  step={0.5}
                  required
                  value={fixPoints}
                  onChange={(e) => setFixPoints(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  {t("results.fixModal.reasonLabel")}
                </label>
                <input
                  value={fixReason}
                  onChange={(e) => setFixReason(e.target.value)}
                  placeholder={t("results.fixModal.reasonPlaceholder")}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setFixingQuestion(null)}
                  className="px-3.5 py-2 rounded-lg bg-slate-100 text-slate-700 cursor-pointer"
                >
                  {t("results.fixModal.cancel")}
                </button>
                <button
                  type="submit"
                  disabled={regrading}
                  className="px-4 py-2 rounded-lg bg-indigo-600 text-white font-semibold disabled:opacity-50 cursor-pointer"
                >
                  {regrading ? t("results.fixModal.regrading") : t("results.fixModal.save")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Inspect Student Attempt Modal */}
      {inspectedAttempt && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex justify-end">
          <div className="w-full max-w-2xl bg-white h-full shadow-2xl flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="font-bold text-slate-900">
                  {t("results.attemptDrawer.title", {
                    num: inspectedAttempt.attempt_number,
                    score: inspectedAttempt.scaled_score,
                    max: inspectedAttempt.max_score,
                    pct: inspectedAttempt.percentage,
                  })}
                </h3>
                <div className="text-xs text-slate-500">
                  {t("results.attemptDrawer.tabSwitches", {
                    count: inspectedAttempt.tab_switch_count,
                  })}
                  {inspectedAttempt.auto_submitted
                    ? ` • ${t("results.attemptDrawer.autoSubmitted")}`
                    : ""}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setInspectedAttempt(null)}
                title={t("results.attemptDrawer.closeTitle")}
                aria-label={t("results.attemptDrawer.closeTitle")}
                className="p-1.5 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-5 space-y-3">
              {inspectedAttempt.questions.map((q) => (
                <div key={q.question_id} className="p-3.5 rounded-xl border border-slate-200 space-y-1 text-xs">
                  <div className="flex justify-between gap-2 font-medium text-slate-900">
                    <span>
                      #{q.index}. {q.text}
                    </span>
                    <span className={q.is_correct ? "text-emerald-700" : "text-rose-700"}>
                      {q.awarded_points ?? 0}/{q.points}
                    </span>
                  </div>
                  <div className="text-slate-600">
                    {t("results.attemptDrawer.studentAnswer")}{" "}
                    <strong>{JSON.stringify(q.student_answer ?? "—")}</strong>
                  </div>
                  <div className="text-emerald-700">
                    {t("results.attemptDrawer.correctAnswer")}{" "}
                    <strong>{JSON.stringify(q.correct_answer ?? "—")}</strong>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
