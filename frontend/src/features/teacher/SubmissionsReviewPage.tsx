import React, { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft,
  CheckCircle2,
  Download,
  Eye,
  FileText,
  MessageSquare,
  Search,
  Send,
  Sparkles,
  Terminal,
  X,
} from "lucide-react";
import { getApiErrorMessage } from "../../api/client";
import {
  lmsApi,
  type AssignmentRosterResponse,
  type AssignmentRosterStudent,
} from "../../api/endpoints";
import { useToast } from "../../components/ui/ToastContext";
import { formatDateTime, formatNumber } from "../../core/format";
import { QuizResultsPanel } from "./QuizResultsPanel";

type FilterTab = "all" | "not_submitted" | "submitted" | "graded";

export const SubmissionsReviewPage: React.FC = () => {
  const { t } = useTranslation("assignments");
  const { assignmentId = "" } = useParams();
  const { notify } = useToast();

  const [roster, setRoster] = useState<AssignmentRosterResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [filterTab, setFilterTab] = useState<FilterTab>("all");
  const [searchQuery, setSearchQuery] = useState("");

  // Inspection & Manual Grading Drawer state
  const [selectedStudentId, setSelectedStudentId] = useState<string | null>(null);
  const [score, setScore] = useState("");
  const [feedback, setFeedback] = useState("");
  const [commentText, setCommentText] = useState("");
  const [savingGrade, setSavingGrade] = useState(false);

  // Auto-grade panel state
  const [showAutoGrade, setShowAutoGrade] = useState(false);
  const [autoMode, setAutoMode] = useState<"objective" | "fixed_score">("fixed_score");
  const [autoScore, setAutoScore] = useState("");
  const [gradeMissingZero, setGradeMissingZero] = useState(false);
  const [overwriteGraded, setOverwriteGraded] = useState(false);
  const [runningAuto, setRunningAuto] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const data = await lmsApi.getAssignmentRoster(assignmentId);
      setRoster(data);
      if (!autoScore) {
        setAutoScore(String(data.assignment.max_score));
        setAutoMode(data.assignment.assignment_type === "ielts" ? "objective" : "fixed_score");
      }
    } catch (err) {
      notify(getApiErrorMessage(err, t("review.toast.loadError")), "error");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (assignmentId) void load();
  }, [assignmentId]);

  const selectedStudent: AssignmentRosterStudent | null = useMemo(() => {
    if (!roster || !selectedStudentId) return null;
    return roster.students.find((s) => s.student_id === selectedStudentId) ?? null;
  }, [roster, selectedStudentId]);

  const openInspect = (student: AssignmentRosterStudent) => {
    setSelectedStudentId(student.student_id);
    setScore(student.score !== null ? String(student.score) : "");
    setFeedback(student.submission?.teacher_feedback ?? "");
    setCommentText("");
  };

  const filteredStudents = useMemo(() => {
    if (!roster) return [];
    const q = searchQuery.trim().toLowerCase();
    return roster.students.filter((s) => {
      if (filterTab !== "all" && s.status !== filterTab) return false;
      if (q && !s.full_name.toLowerCase().includes(q) && !s.email.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [roster, filterTab, searchQuery]);

  const handleSaveManualGrade = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedStudent || !roster) return;
    setSavingGrade(true);
    try {
      const numScore = Number(score);
      if (selectedStudent.submission) {
        await lmsApi.gradeSubmission(selectedStudent.submission.id, {
          score: numScore,
          teacher_feedback: feedback,
        });
      } else {
        await lmsApi.gradeStudentDirect(assignmentId, selectedStudent.student_id, {
          score: numScore,
          teacher_feedback: feedback,
        });
      }
      notify(
        t("review.toast.graded", { name: selectedStudent.full_name, score: numScore }),
        "success"
      );
      await load();
    } catch (err) {
      notify(getApiErrorMessage(err, t("review.toast.gradeError")), "error");
    } finally {
      setSavingGrade(false);
    }
  };

  const handleRunAutoGrade = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!roster) return;
    setRunningAuto(true);
    try {
      const res = await lmsApi.autoGradeAssignment(assignmentId, {
        mode: autoMode,
        score: autoMode === "fixed_score" ? Number(autoScore) : null,
        grade_missing_zero: gradeMissingZero,
        overwrite_graded: overwriteGraded,
      });
      notify(
        res.missing_zero_count > 0
          ? t("review.toast.autoGradeDoneWithMissing", {
              graded: res.graded_count,
              missing: res.missing_zero_count,
            })
          : t("review.toast.autoGradeDone", { graded: res.graded_count }),
        "success"
      );
      setShowAutoGrade(false);
      await load();
    } catch (err) {
      notify(getApiErrorMessage(err, t("review.toast.autoGradeError")), "error");
    } finally {
      setRunningAuto(false);
    }
  };

  const handleAddComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedStudent?.submission || !commentText.trim()) return;
    try {
      await lmsApi.addSubmissionComment(selectedStudent.submission.id, commentText.trim());
      setCommentText("");
      notify(t("review.toast.commentAdded"), "success");
      await load();
    } catch (err) {
      notify(getApiErrorMessage(err, t("review.toast.commentError")), "error");
    }
  };

  const handleExportExcelCsv = () => {
    if (!roster) return;
    const esc = (v: string | number | null | undefined) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const headers = [
      t("review.csv.number"),
      t("review.csv.fullName"),
      t("review.csv.email"),
      t("review.csv.status"),
      t("review.csv.score"),
      t("review.csv.attempts"),
      t("review.csv.submittedAt"),
      t("review.csv.feedback"),
    ];
    const statusLabels: Record<AssignmentRosterStudent["status"], string> = {
      not_submitted: t("review.status.not_submitted"),
      submitted: t("review.status.submitted"),
      graded: t("review.status.graded"),
    };
    const rows = filteredStudents.map((s, idx) => [
      idx + 1,
      s.full_name,
      s.email,
      statusLabels[s.status],
      s.score ?? "",
      s.attempts,
      s.submitted_at ? formatDateTime(s.submitted_at) : "",
      s.submission?.teacher_feedback ?? "",
    ]);
    const csv = "\uFEFF" + [headers, ...rows].map((row) => row.map(esc).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `grading-${roster.assignment.title.slice(0, 30)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  if (loading && !roster) {
    return <div className="p-10 text-center text-sm text-slate-400">{t("review.loading")}</div>;
  }

  if (!roster) {
    return <div className="p-10 text-center text-sm text-rose-500">{t("review.notFound")}</div>;
  }

  const { assignment, counts } = roster;

  if (assignment.assignment_type === "quiz") {
    return (
      <div className="max-w-7xl mx-auto space-y-5">
        <div>
          <Link
            to={`/teacher/groups/${assignment.group_id}`}
            className="text-xs text-slate-500 hover:text-indigo-600 inline-flex items-center gap-1 mb-1"
          >
            <ArrowLeft className="w-3.5 h-3.5" />{" "}
            {t("review.backToGroup", { groupName: assignment.group_name })}
          </Link>
          <h1 className="text-2xl font-bold text-slate-900">
            {t("review.quizResultsTitle", { title: assignment.title })}
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">{t("review.quizResultsSubtitle")}</p>
        </div>
        <QuizResultsPanel assignmentId={assignmentId} />
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link
            to={`/teacher/groups/${assignment.group_id}`}
            className="text-xs text-slate-500 hover:text-indigo-600 inline-flex items-center gap-1 mb-1"
          >
            <ArrowLeft className="w-3.5 h-3.5" />{" "}
            {t("review.backToGroup", { groupName: assignment.group_name })}
          </Link>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-bold text-slate-900">{t("review.title")}</h1>
            <span
              className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                assignment.grading_mode === "auto"
                  ? "bg-emerald-100 text-emerald-700"
                  : "bg-indigo-100 text-indigo-700"
              }`}
            >
              {assignment.grading_mode === "auto"
                ? t("review.gradingModeAuto")
                : t("review.gradingModeManual")}
            </span>
          </div>
          <p className="text-sm text-slate-500 mt-0.5">
            {assignment.title} • {t("review.maxScoreLabel")} <strong>{assignment.max_score}</strong>{" "}
            • {t("review.totalStudentsLabel")} <strong>{counts.total}</strong>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowAutoGrade((v) => !v)}
            className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Sparkles className="w-4 h-4" /> {t("review.autoGradeButton")}
          </button>
          <button
            type="button"
            onClick={handleExportExcelCsv}
            className="px-3.5 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-4 h-4" /> {t("review.exportCsv")}
          </button>
        </div>
      </div>

      {/* Auto-Grade Panel (Mode 2: Batch Auto-Grading) */}
      {showAutoGrade && (
        <form
          onSubmit={handleRunAutoGrade}
          className="bg-emerald-50/70 border border-emerald-200 rounded-xl p-4 space-y-3"
        >
          <div className="flex items-center justify-between">
            <div className="text-sm font-semibold text-emerald-950 flex items-center gap-1.5">
              <Sparkles className="w-4 h-4 text-emerald-600" />
              {t("review.autoGrade.title")}
            </div>
            <button
              type="button"
              onClick={() => setShowAutoGrade(false)}
              title={t("review.autoGrade.closeTitle")}
              aria-label={t("review.autoGrade.closeTitle")}
              className="text-slate-400 hover:text-slate-700 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs">
            {assignment.assignment_type === "ielts" && (
              <label className="inline-flex items-center gap-1.5 cursor-pointer font-medium text-slate-800">
                <input
                  type="radio"
                  name="autoMode"
                  checked={autoMode === "objective"}
                  onChange={() => setAutoMode("objective")}
                />
                {t("review.autoGrade.objectiveMode")}
              </label>
            )}
            <label className="inline-flex items-center gap-1.5 cursor-pointer font-medium text-slate-800">
              <input
                type="radio"
                name="autoMode"
                checked={autoMode === "fixed_score"}
                onChange={() => setAutoMode("fixed_score")}
              />
              {t("review.autoGrade.fixedScoreMode")}
            </label>
            {autoMode === "fixed_score" && (
              <input
                type="number"
                min={0}
                max={assignment.max_score}
                step="0.5"
                required
                value={autoScore}
                onChange={(e) => setAutoScore(e.target.value)}
                className="w-24 px-2.5 py-1 border border-emerald-300 rounded-lg bg-white text-xs font-semibold"
              />
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex flex-wrap items-center gap-4 text-xs text-slate-700">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={gradeMissingZero}
                  onChange={(e) => setGradeMissingZero(e.target.checked)}
                />
                {t("review.autoGrade.gradeMissingZero", { count: counts.not_submitted })}
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={overwriteGraded}
                  onChange={(e) => setOverwriteGraded(e.target.checked)}
                />
                {t("review.autoGrade.overwriteGraded")}
              </label>
            </div>
            <button
              type="submit"
              disabled={runningAuto}
              className="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-lg text-xs font-semibold cursor-pointer"
            >
              {runningAuto ? t("review.autoGrade.running") : t("review.autoGrade.run")}
            </button>
          </div>
        </form>
      )}

      {/* Filter Tabs + Search Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ["all", t("review.filters.all"), counts.total],
                ["not_submitted", t("review.filters.not_submitted"), counts.not_submitted],
                ["submitted", t("review.filters.submitted"), counts.submitted],
                ["graded", t("review.filters.graded"), counts.graded],
              ] as const
            ).map(([key, label, cnt]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilterTab(key)}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition ${
                  filterTab === key
                    ? "bg-blue-600 text-white shadow-xs"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                }`}
              >
                {label} <span className="opacity-80">({cnt})</span>
              </button>
            ))}
          </div>

          <div className="relative min-w-[240px]">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t("review.searchPlaceholder")}
              className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
        </div>

        {/* Full Student Roster Table */}
        <div className="overflow-x-auto border border-slate-200 rounded-xl">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-[11px] uppercase text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-4 py-3 w-12">{t("review.table.number")}</th>
                <th className="px-4 py-3">{t("review.table.fullName")}</th>
                <th className="px-4 py-3 text-center">{t("review.table.status")}</th>
                <th className="px-4 py-3 text-center">{t("review.table.score")}</th>
                <th className="px-4 py-3 text-center">{t("review.table.attempts")}</th>
                <th className="px-4 py-3 text-right">{t("review.table.actions")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredStudents.map((st, idx) => (
                <tr
                  key={st.student_id}
                  className={`transition ${
                    selectedStudentId === st.student_id ? "bg-indigo-50/70" : "hover:bg-slate-50/70"
                  }`}
                >
                  <td className="px-4 py-3 text-slate-400 font-medium">{idx + 1}</td>
                  <td className="px-4 py-3">
                    <div className="font-semibold text-slate-900">{st.full_name}</div>
                    <div className="text-[11px] text-slate-400">{st.email}</div>
                  </td>
                  <td className="px-4 py-3 text-center">
                    {st.status === "graded" ? (
                      <span className="inline-block px-2.5 py-0.5 rounded-full bg-purple-100 text-purple-700 font-semibold text-[11px]">
                        {t("review.status.graded")}
                      </span>
                    ) : st.status === "submitted" ? (
                      <span className="inline-block px-2.5 py-0.5 rounded-full bg-blue-100 text-blue-700 font-semibold text-[11px]">
                        {t("review.status.submitted")}
                      </span>
                    ) : (
                      <span className="inline-block px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800 font-semibold text-[11px]">
                        {t("review.status.not_submitted")}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-center">
                    {st.score !== null ? (
                      <span className="inline-flex items-center justify-center min-w-[34px] h-7 px-2 rounded-full bg-emerald-100 text-emerald-700 font-bold text-xs">
                        {st.score}
                      </span>
                    ) : (
                      <span className="inline-flex items-center justify-center w-7 h-7 rounded-full bg-slate-100 text-slate-400">
                        —
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-center">
                    <span className="inline-flex items-center justify-center w-6 h-6 rounded bg-blue-50 text-blue-700 font-semibold">
                      {st.attempts}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      type="button"
                      onClick={() => openInspect(st)}
                      className="px-3 py-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      {st.submission ? t("review.actions.inspectAndGrade") : t("review.actions.grade")}
                    </button>
                  </td>
                </tr>
              ))}
              {filteredStudents.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-slate-400">
                    {t("review.empty")}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Student Inspection & Manual Grading Drawer (Mode 1: Submission-based / Direct Grading) */}
      {selectedStudent && (
        <div className="fixed inset-0 bg-slate-900/50 z-50 flex justify-end">
          <div className="bg-white w-full max-w-2xl h-full overflow-y-auto p-6 space-y-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-4">
              <div>
                <h2 className="text-lg font-bold text-slate-900">{selectedStudent.full_name}</h2>
                <p className="text-xs text-slate-500">
                  {selectedStudent.email} •{" "}
                  {t("review.drawer.attempts", { count: selectedStudent.attempts })}
                  {selectedStudent.submitted_at &&
                    ` • ${t("review.drawer.submittedAt", { date: formatDateTime(selectedStudent.submitted_at) })}`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedStudentId(null)}
                title={t("review.drawer.closeTitle")}
                aria-label={t("review.drawer.closeTitle")}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {!selectedStudent.submission && (
              <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900">
                {t("review.drawer.noSubmissionNotice")}
              </div>
            )}

            {selectedStudent.submission?.python_submission && (
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-semibold text-sm text-slate-900">
                    <Terminal className="w-4 h-4 text-emerald-600" />{" "}
                    {t("review.drawer.pythonCodeTitle")}
                  </div>
                  <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-100 text-amber-800 border border-amber-200">
                    {t("review.drawer.pyodideClientReported")}
                  </span>
                </div>
                <pre className="bg-slate-950 text-slate-100 p-3.5 rounded-lg text-xs overflow-x-auto">
                  {selectedStudent.submission.python_submission.source_code}
                </pre>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <div className="text-[11px] font-semibold text-slate-500 mb-1">
                      {t("review.drawer.stdout")}
                    </div>
                    <pre className="bg-white border border-slate-200 p-2.5 rounded text-xs min-h-[56px] whitespace-pre-wrap">
                      {selectedStudent.submission.python_submission.stdout ||
                        t("review.drawer.emptyOutput")}
                    </pre>
                  </div>
                  <div>
                    <div className="text-[11px] font-semibold text-rose-500 mb-1">
                      {t("review.drawer.stderr")}
                    </div>
                    <pre className="bg-rose-50 text-rose-700 p-2.5 rounded text-xs min-h-[56px] whitespace-pre-wrap">
                      {selectedStudent.submission.python_submission.stderr ||
                        t("review.drawer.noError")}
                    </pre>
                  </div>
                </div>
                {selectedStudent.submission.python_submission.test_results_json &&
                  selectedStudent.submission.python_submission.test_results_json.length > 0 && (
                    <div className="space-y-1.5 pt-2 border-t border-slate-200">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-semibold text-slate-600">
                          {t("review.drawer.testResults")}
                        </span>
                        <span className="text-amber-700 font-medium">
                          {t("review.drawer.sourceClientReported")}
                        </span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {selectedStudent.submission.python_submission.test_results_json.map((tr, i) => {
                          const passed = Boolean(tr.passed);
                          const name = String(
                            tr.name ?? t("review.drawer.defaultTestName", { num: i + 1 })
                          );
                          const source = String(tr.source ?? "client_reported");
                          return (
                            <div
                              key={String(tr.id ?? i)}
                              className={`p-2 rounded-lg border text-xs ${
                                passed
                                  ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                                  : "bg-rose-50 border-rose-200 text-rose-800"
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2 font-semibold">
                                <span>
                                  {passed ? t("review.drawer.testPass") : t("review.drawer.testFail")}:{" "}
                                  {name}
                                </span>
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-white text-amber-800 border border-amber-200">
                                  {source}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
              </div>
            )}

            {selectedStudent.submission && selectedStudent.submission.ielts_answers.length > 0 && (
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-2.5">
                <div className="font-semibold text-sm text-slate-900">
                  {t("review.drawer.ieltsAnswersTitle")}
                </div>
                {selectedStudent.submission.ielts_answers.map((ans, idx) => (
                  <div key={ans.question_id} className="p-3 rounded-lg bg-white border border-slate-200 text-xs">
                    <div className="flex items-center justify-between mb-1">
                      <span className="font-semibold">
                        {t("review.drawer.questionNumber", { num: idx + 1 })}
                      </span>
                      <div className="flex gap-1.5">
                        {ans.word_count !== null && (
                          <span className="px-2 py-0.5 rounded bg-blue-100 text-blue-700">
                            {t("review.drawer.wordCount", { count: ans.word_count })}
                          </span>
                        )}
                        {ans.is_correct !== null && (
                          <span
                            className={`px-2 py-0.5 rounded font-medium ${
                              ans.is_correct
                                ? "bg-emerald-100 text-emerald-700"
                                : "bg-rose-100 text-rose-700"
                            }`}
                          >
                            {ans.is_correct
                              ? t("review.drawer.correctWithPoints", {
                                  points: ans.awarded_points ?? 0,
                                })
                              : t("review.drawer.incorrectZero")}
                          </span>
                        )}
                      </div>
                    </div>
                    <pre className="whitespace-pre-wrap text-slate-700">
                      {String(ans.answer_json.text ?? ans.answer_json.value ?? JSON.stringify(ans.answer_json))}
                    </pre>
                  </div>
                ))}
              </div>
            )}

            {selectedStudent.submission && selectedStudent.submission.files.length > 0 && (
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-2">
                <div className="font-semibold text-sm text-slate-900">
                  {t("review.drawer.uploadedFiles")}
                </div>
                {selectedStudent.submission.files.map((f) => (
                  <div
                    key={f.id}
                    className="flex items-center justify-between gap-2 p-2.5 bg-white border border-slate-200 rounded-lg text-xs text-slate-700"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <FileText className="w-4 h-4 text-indigo-600 shrink-0" />
                      <span className="truncate font-medium">{f.filename}</span>
                      <span className="text-slate-400">
                        ({t("review.drawer.fileSizeKb", { size: formatNumber(Math.round(f.size_bytes / 1024)) })})
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void lmsApi.downloadSubmissionFile(f.id, f.filename)}
                      className="px-2.5 py-1 bg-slate-100 hover:bg-indigo-50 hover:text-indigo-700 rounded-md inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" /> {t("review.drawer.download")}
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* Grade Form */}
            <form onSubmit={handleSaveManualGrade} className="bg-white border border-indigo-200 rounded-xl p-4 space-y-3">
              <div className="font-semibold text-sm text-slate-900 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />{" "}
                {t("review.drawer.gradeTitle", { max: assignment.max_score })}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="number"
                  step="0.5"
                  min={0}
                  max={assignment.max_score}
                  required
                  placeholder={t("review.drawer.scorePlaceholder")}
                  value={score}
                  onChange={(e) => setScore(e.target.value)}
                  className="w-32 px-3 py-2 border border-slate-300 rounded-lg text-sm font-semibold"
                />
                <button
                  type="button"
                  onClick={() => setScore(String(assignment.max_score))}
                  className="px-2.5 py-1.5 text-xs rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-medium cursor-pointer"
                >
                  {t("review.drawer.fullScore", { max: assignment.max_score })}
                </button>
                <button
                  type="button"
                  onClick={() => setScore("0")}
                  className="px-2.5 py-1.5 text-xs rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 font-medium cursor-pointer"
                >
                  {t("review.drawer.zeroScore")}
                </button>
              </div>
              <textarea
                rows={3}
                placeholder={t("review.drawer.feedbackPlaceholder")}
                value={feedback}
                onChange={(e) => setFeedback(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
              />
              <button
                type="submit"
                disabled={savingGrade}
                className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-lg text-xs font-semibold cursor-pointer"
              >
                {savingGrade ? t("review.drawer.saving") : t("review.drawer.saveGrade")}
              </button>
            </form>

            {/* Comments */}
            {selectedStudent.submission && (
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3">
                <div className="font-semibold text-xs text-slate-800 flex items-center gap-1.5">
                  <MessageSquare className="w-4 h-4 text-indigo-600" />{" "}
                  {t("review.drawer.commentsTitle", {
                    count: selectedStudent.submission.comments.length,
                  })}
                </div>
                <div className="space-y-2 max-h-40 overflow-y-auto">
                  {selectedStudent.submission.comments.map((c) => (
                    <div key={c.id} className="p-2.5 bg-white border border-slate-200 rounded-lg text-xs text-slate-700">
                      <p>{c.body}</p>
                      <div className="text-[10px] text-slate-400 mt-1">
                        {formatDateTime(c.created_at)}
                      </div>
                    </div>
                  ))}
                </div>
                <form onSubmit={handleAddComment} className="flex gap-2">
                  <input
                    value={commentText}
                    onChange={(e) => setCommentText(e.target.value)}
                    placeholder={t("review.drawer.commentPlaceholder")}
                    className="flex-1 px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                  />
                  <button
                    type="submit"
                    className="px-3 py-1.5 bg-slate-900 text-white text-xs rounded-lg inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" /> {t("review.drawer.sendComment")}
                  </button>
                </form>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
