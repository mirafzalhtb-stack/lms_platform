import React, { useEffect, useMemo, useRef, useState } from "react";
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

const TYPE_LABELS: Record<QuizQuestionType, string> = {
  single_choice: "Yagona tanlov",
  multiple_choice: "Ko'p tanlov",
  true_false: "To'g'ri / Noto'g'ri",
  short_answer: "Qisqa javob",
  numeric: "Sonli javob",
};

const DIFF_LABELS: Record<QuizDifficulty, { label: string; cls: string }> = {
  easy: { label: "Oson", cls: "bg-emerald-50 text-emerald-700" },
  medium: { label: "O'rtacha", cls: "bg-amber-50 text-amber-700" },
  hard: { label: "Qiyin", cls: "bg-rose-50 text-rose-700" },
};

function formatCorrectSummary(q: QuizQuestionItem): string {
  const ca = q.correct_answer_json || {};
  if (q.question_type === "single_choice") return `Javob: ${String(ca.key ?? "")}`;
  if (q.question_type === "multiple_choice") {
    return `Javoblar: ${Array.isArray(ca.keys) ? ca.keys.join(", ") : ""}`;
  }
  if (q.question_type === "true_false") return ca.value ? "To'g'ri (True)" : "Noto'g'ri (False)";
  if (q.question_type === "short_answer") {
    return `Qabul qilinadi: ${Array.isArray(ca.accepted) ? ca.accepted.join(" | ") : ""}`;
  }
  if (q.question_type === "numeric") {
    const tol = Number(ca.tolerance ?? 0);
    return `${String(ca.value ?? "")}${tol > 0 ? ` (±${tol})` : ""}`;
  }
  return "";
}

export const QuizBankPage: React.FC = () => {
  const { user } = useAuth();
  const { notify } = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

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
  const [subject, setSubject] = useState("General");
  const [topic, setTopic] = useState("");
  const [difficulty, setDifficulty] = useState<QuizDifficulty>("medium");
  const [questionType, setQuestionType] = useState<QuizQuestionType>("single_choice");
  const [text, setText] = useState("");
  const [optionsText, setOptionsText] = useState("A: Variant 1\nB: Variant 2\nC: Variant 3\nD: Variant 4");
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
      notify(getApiErrorMessage(err, "Savollar bankini yuklab bo'lmadi."), "error");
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
    setSubject("General");
    setTopic("");
    setDifficulty("medium");
    setQuestionType("single_choice");
    setText("");
    setOptionsText("A: Variant 1\nB: Variant 2\nC: Variant 3\nD: Variant 4");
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
        "A: Variant 1\nB: Variant 2"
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
        subject: subject.trim() || "General",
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
        notify("Savol yangilandi.", "success");
      } else {
        await quizApi.createQuestion(payload);
        notify("Savol bankga qo'shildi.", "success");
      }
      setShowModal(false);
      await load();
    } catch (err) {
      notify(getApiErrorMessage(err, "Savolni saqlab bo'lmadi."), "error");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (q: QuizQuestionItem) => {
    if (!window.confirm("Savolni o'chirishga ishonchingiz komilmi?")) return;
    try {
      await quizApi.deleteQuestion(q.id);
      notify("Savol o'chirildi.", "success");
      await load();
    } catch (err) {
      notify(getApiErrorMessage(err, "Savolni o'chirib bo'lmadi."), "error");
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImporting(true);
    setImportErrors([]);
    try {
      const res = await quizApi.importXlsx(file);
      notify(`${res.created} ta savol muvaffaqiyatli import qilindi.`, "success");
      if (res.errors.length > 0) {
        setImportErrors(res.errors);
      }
      await load();
    } catch (err) {
      notify(getApiErrorMessage(err, "XLSX importda xatolik yuz berdi."), "error");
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
            Savollar banki (Test / Quiz)
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Barcha testlar uchun qayta ishlatiladigan savollar bazasi, XLSX import va eksport.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void quizApi.downloadTemplate()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
            Shablon XLSX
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
            {importing ? "Yuklanmoqda..." : "XLSX Import"}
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
            Eksport
          </button>
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Yangi savol
          </button>
        </div>
      </div>

      {importErrors.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-xs text-amber-900 space-y-1">
          <div className="font-semibold">Import jarayonida ba'zi qatorlarda xatolik topildi:</div>
          {importErrors.slice(0, 10).map((err, i) => (
            <div key={i}>
              Qator #{err.row}: {err.error}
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
            placeholder="Savol matni, fan yoki mavzu..."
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
          <option value="">Barcha fanlar</option>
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
          <option value="">Barcha qiyinlik</option>
          <option value="easy">Oson</option>
          <option value="medium">O'rtacha</option>
          <option value="hard">Qiyin</option>
        </select>
        <select
          value={filterType}
          onChange={(e) => setFilterType(e.target.value)}
          className="px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
        >
          <option value="">Barcha turlar</option>
          {Object.entries(TYPE_LABELS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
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
            Faqat meniki
          </label>
          <button
            type="submit"
            className="ml-auto px-3 py-2 bg-slate-900 text-white rounded-lg text-xs font-medium cursor-pointer"
          >
            Qidirish
          </button>
        </div>
      </form>

      {/* Questions List */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3 border-b border-slate-200 text-xs font-semibold text-slate-600">
          Jami savollar: {questions.length} ta
        </div>
        {loading ? (
          <div className="p-10 text-center text-sm text-slate-400">Yuklanmoqda...</div>
        ) : questions.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-400">
            Savollar topilmadi. Yangi savol qo'shing yoki XLSX orqali import qiling.
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {questions.map((q) => {
              const canEdit = user?.role === "super_admin" || q.owner_id === user?.id;
              const diff = DIFF_LABELS[q.difficulty] ?? DIFF_LABELS.medium;
              return (
                <div key={q.id} className="p-4 hover:bg-slate-50/70 space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span className="px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 font-medium">
                          {TYPE_LABELS[q.question_type]}
                        </span>
                        <span className={`px-2 py-0.5 rounded font-medium ${diff.cls}`}>
                          {diff.label}
                        </span>
                        <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700">
                          {q.subject}
                          {q.topic ? ` • ${q.topic}` : ""}
                        </span>
                        <span className="text-slate-500 font-semibold">{q.points} ball</span>
                        {q.is_shared && (
                          <span className="px-1.5 py-0.5 rounded bg-sky-50 text-sky-700">
                            Umumiy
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
                          title="Tahrirlash"
                        >
                          <Edit3 className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDelete(q)}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                          title="O'chirish"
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
                      <span className="text-slate-500 italic">Izoh: {q.explanation}</span>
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
                {editingId ? "Savolni tahrirlash" : "Yangi test savoli yaratish"}
              </h2>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSave} className="p-6 space-y-4 text-sm">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Fan</label>
                  <input
                    required
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    placeholder="Python / English / Math"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Mavzu</label>
                  <input
                    value={topic}
                    onChange={(e) => setTopic(e.target.value)}
                    placeholder="Loops / Tenses"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Qiyinlik</label>
                  <select
                    value={difficulty}
                    onChange={(e) => setDifficulty(e.target.value as QuizDifficulty)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
                  >
                    <option value="easy">Oson</option>
                    <option value="medium">O'rtacha</option>
                    <option value="hard">Qiyin</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-600 mb-1">Savol turi</label>
                  <select
                    value={questionType}
                    onChange={(e) => setQuestionType(e.target.value as QuizQuestionType)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
                  >
                    {Object.entries(TYPE_LABELS).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Ball</label>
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
                <label className="block text-xs font-medium text-slate-600 mb-1">Savol matni</label>
                <textarea
                  required
                  rows={3}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  placeholder="Savol matnini kiriting..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                />
              </div>

              {(questionType === "single_choice" || questionType === "multiple_choice") && (
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Variantlar (har bir qatorda A: matn)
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
                    To'g'ri javob harfi (masalan: A)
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
                    To'g'ri javob harflari vergul bilan (masalan: A,C)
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
                  <span className="text-xs font-medium text-slate-600">To'g'ri javob:</span>
                  <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer">
                    <input
                      type="radio"
                      checked={correctBool === true}
                      onChange={() => setCorrectBool(true)}
                    />
                    To'g'ri (True)
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer">
                    <input
                      type="radio"
                      checked={correctBool === false}
                      onChange={() => setCorrectBool(false)}
                    />
                    Noto'g'ri (False)
                  </label>
                </div>
              )}

              {questionType === "short_answer" && (
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Qabul qilinadigan javoblar (`|` bilan ajrating, katta-kichik harf va apostrof farqsiz)
                  </label>
                  <input
                    required
                    value={acceptedAnswers}
                    onChange={(e) => setAcceptedAnswers(e.target.value)}
                    placeholder="Toshkent | Tashkent"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                  />
                </div>
              )}

              {questionType === "numeric" && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">
                      To'g'ri sonli qiymat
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
                      Ruxsat etilgan og'ish (± tolerance)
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
                  Izoh / Tushuntirish (ixtiyoriy, faqat javob ko'rsatilganda chiqadi)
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
                Boshqa o'qituvchilar bilan umumiy bankda baham ko'rish
              </label>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="px-4 py-2 text-xs rounded-lg bg-slate-100 text-slate-700 cursor-pointer"
                >
                  Bekor qilish
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-xs rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-medium disabled:opacity-50 cursor-pointer"
                >
                  {saving ? "Saqlanmoqda..." : "Saqlash"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
