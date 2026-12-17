import React, { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Database,
  Download,
  Edit3,
  FileSpreadsheet,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { getApiErrorMessage } from "../../api/client";
import {
  quizApi,
  type QuizQuestionItem,
  type QuizQuestionOption,
} from "../../api/endpoints";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../components/ui/ToastContext";
import type { QuizDifficulty, QuizQuestionType } from "../../types/lms";

const QUESTION_TYPES: QuizQuestionType[] = [
  "single_choice",
  "multiple_choice",
  "true_false",
  "short_answer",
  "numeric",
];

const DIFF_STYLES: Record<QuizDifficulty, string> = {
  easy: "bg-emerald-50 text-emerald-700",
  medium: "bg-amber-50 text-amber-700",
  hard: "bg-rose-50 text-rose-700",
};

export const QuizBankPage: React.FC = () => {
  const { t } = useTranslation("quiz");
  const { user } = useAuth();
  const { notify } = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const formatCorrectSummary = (q: QuizQuestionItem): string => {
    const ca = q.correct_answer_json || {};
    if (q.question_type === "single_choice") {
      return t("bank.correctSummary.single", { value: String(ca.key ?? "") });
    }
    if (q.question_type === "multiple_choice") {
      return t("bank.correctSummary.multiple", {
        values: Array.isArray(ca.keys) ? ca.keys.join(", ") : "",
      });
    }
    if (q.question_type === "true_false") {
      return ca.value ? t("bank.correctSummary.trueLabel") : t("bank.correctSummary.falseLabel");
    }
    if (q.question_type === "short_answer") {
      return t("bank.correctSummary.shortAnswer", {
        values: Array.isArray(ca.accepted) ? ca.accepted.join(" | ") : "",
      });
    }
    if (q.question_type === "numeric") {
      const tol = Number(ca.tolerance ?? 0);
      return `${String(ca.value ?? "")}${tol > 0 ? ` (±${tol})` : ""}`;
    }
    return "";
  };

  const [questions, setQuestions] = useState<QuizQuestionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(false);
  const [importErrors, setImportErrors] = useState<Array<{ row: number; error: string }>>([]);

  // Filters
  const [search, setSearch] = useState("");
  const [filterSubject, setFilterSubject] = useState("");
  const [filterTopic, setFilterTopic] = useState("");
  const [filterDifficulty, setFilterDifficulty] = useState("");
  const [filterType, setFilterType] = useState("");
  const [mineOnly, setMineOnly] = useState(false);

  // Modal state
  const [showModal, setShowModal] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [subject, setSubject] = useState(() => t("bank.defaultSubject"));
  const [topic, setTopic] = useState("");
  const [difficulty, setDifficulty] = useState<QuizDifficulty>("medium");
  const [questionType, setQuestionType] = useState<QuizQuestionType>("single_choice");
  const [text, setText] = useState("");
  const [optionsText, setOptionsText] = useState(() => t("bank.defaultOptions"));
  const [correctSingle, setCorrectSingle] = useState("A");
  const [correctMulti, setCorrectMulti] = useState("A,B");
  const [correctBool, setCorrectBool] = useState(true);
  const [acceptedAnswers, setAcceptedAnswers] = useState("");
  const [numericValue, setNumericValue] = useState("");
  const [numericTolerance, setNumericTolerance] = useState("0");
  const [points, setPoints] = useState("1");
  const [explanation, setExplanation] = useState("");
  const [isShared, setIsShared] = useState(true);
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const data = await quizApi.listQuestions({
        subject: filterSubject || undefined,
        topic: filterTopic || undefined,
        difficulty: filterDifficulty || undefined,
        question_type: filterType || undefined,
        search: search.trim() || undefined,
        mine_only: mineOnly,
      });
      setQuestions(data);
    } catch (err) {
      notify(getApiErrorMessage(err, t("bank.toast.loadError")), "error");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [filterSubject, filterTopic, filterDifficulty, filterType, mineOnly]);

  const subjects = useMemo(
    () => Array.from(new Set(questions.map((q) => q.subject).filter(Boolean))).sort(),
    [questions]
  );

  const openCreateModal = () => {
    setEditingId(null);
    setSubject(t("bank.defaultSubject"));
    setTopic("");
    setDifficulty("medium");
    setQuestionType("single_choice");
    setText("");
    setOptionsText(t("bank.defaultOptions"));
    setCorrectSingle("A");
    setCorrectMulti("A,B");
    setCorrectBool(true);
    setAcceptedAnswers("");
    setNumericValue("");
    setNumericTolerance("0");
    setPoints("1");
    setExplanation("");
    setIsShared(true);
    setShowModal(true);
  };

  const openEditModal = (q: QuizQuestionItem) => {
    setEditingId(q.id);
    setSubject(q.subject);
    setTopic(q.topic);
    setDifficulty(q.difficulty);
    setQuestionType(q.question_type);
    setText(q.text);
    setOptionsText(
      (q.options_json || []).map((o) => `${o.key}: ${o.label}`).join("\n") ||
        t("bank.defaultOptionsShort")
    );
    const ca = q.correct_answer_json || {};
    setCorrectSingle(String(ca.key ?? "A"));
    setCorrectMulti(Array.isArray(ca.keys) ? ca.keys.join(",") : "A");
    setCorrectBool(Boolean(ca.value));
    setAcceptedAnswers(Array.isArray(ca.accepted) ? ca.accepted.join(" | ") : "");
    setNumericValue(ca.value !== undefined ? String(ca.value) : "");
    setNumericTolerance(ca.tolerance !== undefined ? String(ca.tolerance) : "0");
    setPoints(String(q.points));
    setExplanation(q.explanation ?? "");
    setIsShared(q.is_shared);
    setShowModal(true);
  };

  const parseOptions = (): QuizQuestionOption[] => {
    if (questionType !== "single_choice" && questionType !== "multiple_choice") return [];
    return optionsText
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line, i) => {
        const idx = line.indexOf(":");
        if (idx > 0 && idx <= 3) {
          return { key: line.slice(0, idx).trim().toUpperCase(), label: line.slice(idx + 1).trim() };
        }
        return { key: String.fromCharCode(65 + i), label: line };
      });
  };

  const buildCorrectAnswer = (): Record<string, unknown> => {
    if (questionType === "single_choice") return { key: correctSingle.trim().toUpperCase() };
    if (questionType === "multiple_choice") {
      return {
        keys: correctMulti
          .split(",")
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean),
      };
    }
    if (questionType === "true_false") return { value: correctBool };
    if (questionType === "short_answer") {
      return {
        accepted: acceptedAnswers
          .split("|")
          .map((s) => s.trim())
          .filter(Boolean),
      };
    }
    return {
      value: Number(numericValue.replace(",", ".")),
      tolerance: Math.abs(Number(numericTolerance.replace(",", ".") || 0)),
    };
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = {
        subject: subject.trim() || t("bank.defaultSubject"),
        topic: topic.trim(),
        difficulty,
        question_type: questionType,
        text: text.trim(),
        options_json: parseOptions(),
        correct_answer_json: buildCorrectAnswer(),
        points: Number(points || 1),
        explanation: explanation.trim() || null,
        is_shared: isShared,
      };
      if (editingId) {
        await quizApi.updateQuestion(editingId, payload);
        notify(t("bank.toast.updated"), "success");
      } else {
        await quizApi.createQuestion(payload);
        notify(t("bank.toast.created"), "success");
      }
      setShowModal(false);
      await load();
    } catch (err) {
      notify(getApiErrorMessage(err, t("bank.toast.saveError")), "error");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (q: QuizQuestionItem) => {
    if (!window.confirm(t("bank.confirmDelete"))) return;
    try {
      await quizApi.deleteQuestion(q.id);
      notify(t("bank.toast.deleted"), "success");
      await load();
    } catch (err) {
      notify(getApiErrorMessage(err, t("bank.toast.deleteError")), "error");
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImporting(true);
    setImportErrors([]);
    try {
      const res = await quizApi.importXlsx(file);
      notify(t("bank.toast.imported", { count: res.created }), "success");
      if (res.errors.length > 0) {
        setImportErrors(res.errors);
      }
      await load();
    } catch (err) {
      notify(getApiErrorMessage(err, t("bank.toast.importError")), "error");
    } finally {
      setImporting(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2.5">
            <Database className="w-6 h-6 text-indigo-600" />
            {t("bank.title")}
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">{t("bank.subtitle")}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void quizApi.downloadTemplate()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
            {t("bank.templateXlsx")}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx"
            onChange={(e) => void handleImportFile(e)}
            className="hidden"
          />
          <button
            type="button"
            disabled={importing}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 disabled:opacity-50 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            {importing ? t("bank.importing") : t("bank.importXlsx")}
          </button>
          <button
            type="button"
            onClick={() =>
              void quizApi.exportXlsx({
                subject: filterSubject || undefined,
                topic: filterTopic || undefined,
                difficulty: filterDifficulty || undefined,
              })
            }
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            {t("bank.export")}
          </button>
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            {t("bank.newQuestion")}
          </button>
        </div>
      </div>

      {importErrors.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-xs text-amber-900 space-y-1">
          <div className="font-semibold">{t("bank.importErrorsTitle")}</div>
          {importErrors.slice(0, 10).map((err, i) => (
            <div key={i}>
              {t("bank.importErrorRow", { row: err.row, error: err.error })}
            </div>
          ))}
        </div>
      )}

      {/* Filters */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void load();
        }}
        className="bg-white border border-slate-200 rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-center"
      >
        <div className="relative lg:col-span-2">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder={t("bank.filters.searchPlaceholder")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-8 pr-3 py-2 border border-slate-300 rounded-lg text-xs"
          />
        </div>
        <select
          value={filterSubject}
          onChange={(e) => setFilterSubject(e.target.value)}
          className="px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
        >
          <option value="">{t("bank.filters.allSubjects")}</option>
          {subjects.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <select
          value={filterDifficulty}
          onChange={(e) => setFilterDifficulty(e.target.value)}
          className="px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
        >
          <option value="">{t("bank.filters.allDifficulties")}</option>
          <option value="easy">{t("difficulty.easy")}</option>
          <option value="medium">{t("difficulty.medium")}</option>
          <option value="hard">{t("difficulty.hard")}</option>
        </select>
        <select
          value={filterType}
          onChange={(e) => setFilterType(e.target.value)}
          className="px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
        >
          <option value="">{t("bank.filters.allTypes")}</option>
          {QUESTION_TYPES.map((qt) => (
            <option key={qt} value={qt}>
              {t(`types.${qt}`)}
            </option>
          ))}
        </select>
        <div className="flex items-center gap-2">
          <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
            <input
              type="checkbox"
              checked={mineOnly}
              onChange={(e) => setMineOnly(e.target.checked)}
            />
            {t("bank.filters.mineOnly")}
          </label>
          <button
            type="submit"
            className="ml-auto px-3 py-2 bg-slate-900 text-white rounded-lg text-xs font-medium cursor-pointer"
          >
            {t("bank.filters.searchButton")}
          </button>
        </div>
      </form>

      {/* Questions List */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3 border-b border-slate-200 text-xs font-semibold text-slate-600">
          {t("bank.totalQuestions", { count: questions.length })}
        </div>
        {loading ? (
          <div className="p-10 text-center text-sm text-slate-400">{t("bank.loading")}</div>
        ) : questions.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-400">{t("bank.empty")}</div>
        ) : (
          <div className="divide-y divide-slate-100">
            {questions.map((q) => {
              const canEdit = user?.role === "super_admin" || q.owner_id === user?.id;
              const diffCls = DIFF_STYLES[q.difficulty] ?? DIFF_STYLES.medium;
              return (
                <div key={q.id} className="p-4 hover:bg-slate-50/70 space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span className="px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 font-medium">
                          {t(`types.${q.question_type}`, { defaultValue: q.question_type })}
                        </span>
                        <span className={`px-2 py-0.5 rounded font-medium ${diffCls}`}>
                          {t(`difficulty.${q.difficulty}`, { defaultValue: q.difficulty })}
                        </span>
                        <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700">
                          {q.subject}
                          {q.topic ? ` • ${q.topic}` : ""}
                        </span>
                        <span className="text-slate-500 font-semibold">
                          {t("bank.points", { points: q.points })}
                        </span>
                        {q.is_shared && (
                          <span className="px-1.5 py-0.5 rounded bg-sky-50 text-sky-700">
                            {t("bank.sharedBadge")}
                          </span>
                        )}
                      </div>
                      <div className="text-sm font-medium text-slate-900 whitespace-pre-wrap">
                        {q.text}
                      </div>
                    </div>
                    {canEdit && (
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => openEditModal(q)}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 cursor-pointer"
                          title={t("bank.editTitle")}
                          aria-label={t("bank.editTitle")}
                        >
                          <Edit3 className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDelete(q)}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                          title={t("bank.deleteTitle")}
                          aria-label={t("bank.deleteTitle")}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    )}
                  </div>

                  {q.options_json.length > 0 && q.question_type !== "true_false" && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs text-slate-600 pl-2">
                      {q.options_json.map((o) => (
                        <div key={o.key}>
                          <span className="font-mono font-semibold text-slate-800">{o.key}:</span>{" "}
                          {o.label}
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-3 text-xs">
                    <span className="font-medium text-emerald-700">{formatCorrectSummary(q)}</span>
                    {q.explanation && (
                      <span className="text-slate-500 italic">
                        {t("bank.explanation", { text: q.explanation })}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Create / Edit Question Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h2 className="font-bold text-slate-900">
                {editingId ? t("bank.modal.editTitle") : t("bank.modal.createTitle")}
              </h2>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                title={t("bank.modal.closeTitle")}
                aria-label={t("bank.modal.closeTitle")}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSave} className="p-6 space-y-4 text-sm">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    {t("bank.modal.subject")}
                  </label>
                  <input
                    required
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    placeholder={t("bank.modal.subjectPlaceholder")}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    {t("bank.modal.topic")}
                  </label>
                  <input
                    value={topic}
                    onChange={(e) => setTopic(e.target.value)}
                    placeholder={t("bank.modal.topicPlaceholder")}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    {t("bank.modal.difficulty")}
                  </label>
                  <select
                    value={difficulty}
                    onChange={(e) => setDifficulty(e.target.value as QuizDifficulty)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
                  >
                    <option value="easy">{t("difficulty.easy")}</option>
                    <option value="medium">{t("difficulty.medium")}</option>
                    <option value="hard">{t("difficulty.hard")}</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    {t("bank.modal.questionType")}
                  </label>
                  <select
                    value={questionType}
                    onChange={(e) => setQuestionType(e.target.value as QuizQuestionType)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
                  >
                    {QUESTION_TYPES.map((qt) => (
                      <option key={qt} value={qt}>
                        {t(`types.${qt}`)}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    {t("bank.modal.points")}
                  </label>
                  <input
                    type="number"
                    min={0.5}
                    step={0.5}
                    required
                    value={points}
                    onChange={(e) => setPoints(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  {t("bank.modal.questionText")}
                </label>
                <textarea
                  required
                  rows={3}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  placeholder={t("bank.modal.questionTextPlaceholder")}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                />
              </div>

              {(questionType === "single_choice" || questionType === "multiple_choice") && (
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    {t("bank.modal.optionsLabel")}
                  </label>
                  <textarea
                    required
                    rows={4}
                    value={optionsText}
                    onChange={(e) => setOptionsText(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono"
                  />
                </div>
              )}

              {questionType === "single_choice" && (
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    {t("bank.modal.correctSingleLabel")}
                  </label>
                  <input
                    required
                    value={correctSingle}
                    onChange={(e) => setCorrectSingle(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs uppercase"
                  />
                </div>
              )}

              {questionType === "multiple_choice" && (
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    {t("bank.modal.correctMultiLabel")}
                  </label>
                  <input
                    required
                    value={correctMulti}
                    onChange={(e) => setCorrectMulti(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs uppercase"
                  />
                </div>
              )}

              {questionType === "true_false" && (
                <div className="flex items-center gap-4">
                  <span className="text-xs font-medium text-slate-600">
                    {t("bank.modal.correctBoolLabel")}
                  </span>
                  <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer">
                    <input
                      type="radio"
                      checked={correctBool === true}
                      onChange={() => setCorrectBool(true)}
                    />
                    {t("bank.correctSummary.trueLabel")}
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer">
                    <input
                      type="radio"
                      checked={correctBool === false}
                      onChange={() => setCorrectBool(false)}
                    />
                    {t("bank.correctSummary.falseLabel")}
                  </label>
                </div>
              )}

              {questionType === "short_answer" && (
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    {t("bank.modal.acceptedAnswersLabel")}
                  </label>
                  <input
                    required
                    value={acceptedAnswers}
                    onChange={(e) => setAcceptedAnswers(e.target.value)}
                    placeholder={t("bank.modal.acceptedAnswersPlaceholder")}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                  />
                </div>
              )}

              {questionType === "numeric" && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">
                      {t("bank.modal.numericValueLabel")}
                    </label>
                    <input
                      required
                      type="text"
                      value={numericValue}
                      onChange={(e) => setNumericValue(e.target.value)}
                      placeholder="3.14"
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">
                      {t("bank.modal.numericToleranceLabel")}
                    </label>
                    <input
                      type="text"
                      value={numericTolerance}
                      onChange={(e) => setNumericTolerance(e.target.value)}
                      placeholder="0.01"
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                    />
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  {t("bank.modal.explanationLabel")}
                </label>
                <textarea
                  rows={2}
                  value={explanation}
                  onChange={(e) => setExplanation(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                />
              </div>

              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isShared}
                  onChange={(e) => setIsShared(e.target.checked)}
                />
                {t("bank.modal.isSharedLabel")}
              </label>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="px-4 py-2 text-xs rounded-lg bg-slate-100 text-slate-700 cursor-pointer"
                >
                  {t("bank.modal.cancel")}
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-xs rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-medium disabled:opacity-50 cursor-pointer"
                >
                  {saving ? t("bank.modal.saving") : t("bank.modal.save")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
