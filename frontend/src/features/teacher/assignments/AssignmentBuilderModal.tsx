import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import Editor from "@monaco-editor/react";
import { Plus, Trash2, X } from "lucide-react";
import { getApiErrorMessage } from "../../../api/client";
import { lmsApi, quizApi, type QuizQuestionItem } from "../../../api/endpoints";
import { useToast } from "../../../components/ui/ToastContext";
import type {
  AssignmentType,
  EffectiveFeatures,
  IeltsQuestionType,
  Lesson,
  QuizDifficulty,
} from "../../../types/lms";

interface AssignmentBuilderModalProps {
  groupId: string;
  features: EffectiveFeatures;
  lessons?: Lesson[];
  editingAssignmentId?: string | null;
  onClose: () => void;
  onSaved: () => void;
}

interface DraftIeltsQuestion {
  question_type: IeltsQuestionType;
  prompt: string;
  choicesText: string;
  correctAnswer: string;
  minWords: number;
  points: number;
}

const IELTS_TYPE_VALUES: IeltsQuestionType[] = [
  "multiple_choice",
  "true_false_not_given",
  "yes_no_not_given",
  "matching_headings",
  "gap_fill",
  "summary_completion",
  "writing_task_1",
  "writing_task_2",
];

export const AssignmentBuilderModal: React.FC<AssignmentBuilderModalProps> = ({
  groupId,
  features,
  lessons = [],
  editingAssignmentId = null,
  onClose,
  onSaved,
}) => {
  const { t } = useTranslation("assignments");
  const { notify } = useToast();
  const isEditing = Boolean(editingAssignmentId);

  const [loadingExisting, setLoadingExisting] = useState(isEditing);
  const [assignmentType, setAssignmentType] = useState<AssignmentType>("file_upload");
  const [title, setTitle] = useState("");
  const [instructions, setInstructions] = useState("");
  const [lessonId, setLessonId] = useState("");
  const [gradingMode, setGradingMode] = useState<"manual" | "auto">("manual");
  const [autoGradeScore, setAutoGradeScore] = useState<number>(100);
  const [maxScore, setMaxScore] = useState(100);
  const [dueAt, setDueAt] = useState("");

  // Python task state
  const [starterCode, setStarterCode] = useState(
    "# Write your Python solution here\ndef solve():\n    pass\n\nsolve()\n"
  );
  const [testCases, setTestCases] = useState(() => [
    {
      id: "tc-1",
      name: t("builder.python.sampleTestName"),
      stdin: "",
      expected_stdout: "",
      is_hidden: false,
    },
  ]);

  // IELTS task state
  const [sectionTitle, setSectionTitle] = useState(() => t("builder.ielts.defaultSectionTitle"));
  const [passageText, setPassageText] = useState("");
  const [ieltsQuestions, setIeltsQuestions] = useState<DraftIeltsQuestion[]>(() => [
    {
      question_type: "true_false_not_given",
      prompt: "",
      choicesText: t("builder.ielts.defaultOption1"),
      correctAnswer: "TRUE",
      minWords: 150,
      points: 1,
    },
  ]);

  // Quiz task state
  const [bankQuestions, setBankQuestions] = useState<QuizQuestionItem[]>([]);
  const [bankSearch, setBankSearch] = useState("");
  const [quizSelectionMode, setQuizSelectionMode] = useState<"fixed" | "random">("fixed");
  const [selectedQuestionIds, setSelectedQuestionIds] = useState<string[]>([]);
  const [randomCount, setRandomCount] = useState(10);
  const [filterSubject, setFilterSubject] = useState("");
  const [filterTopic, setFilterTopic] = useState("");
  const [filterDifficulty, setFilterDifficulty] = useState<"" | QuizDifficulty>("");
  const [shuffleQuestions, setShuffleQuestions] = useState(true);
  const [shuffleOptions, setShuffleOptions] = useState(true);
  const [timeLimitMinutes, setTimeLimitMinutes] = useState<string>("30");
  const [quizMaxAttempts, setQuizMaxAttempts] = useState(1);
  const [passScorePct, setPassScorePct] = useState(60);
  const [showCorrectAnswers, setShowCorrectAnswers] = useState<
    "never" | "after_submit" | "after_due_date"
  >("after_due_date");
  const [scorePolicy, setScorePolicy] = useState<"best" | "last" | "first">("best");

  useEffect(() => {
    if (assignmentType !== "quiz") return;
    void quizApi
      .listQuestions()
      .then(setBankQuestions)
      .catch(() => undefined);
  }, [assignmentType]);

  useEffect(() => {
    if (!editingAssignmentId) return;
    setLoadingExisting(true);
    void lmsApi
      .getAssignment(editingAssignmentId)
      .then((detail) => {
        setAssignmentType(detail.assignment_type);
        setTitle(detail.title);
        setInstructions(detail.instructions ?? "");
        setLessonId(detail.lesson_id ?? "");
        setMaxScore(Number(detail.max_score));
        setGradingMode(detail.settings_json?.grading_mode === "auto" ? "auto" : "manual");
        setAutoGradeScore(
          detail.settings_json?.auto_grade_score !== undefined
            ? Number(detail.settings_json.auto_grade_score)
            : Number(detail.max_score)
        );
        setDueAt(detail.due_at ? detail.due_at.slice(0, 16) : "");

        if (detail.python_config) {
          setStarterCode(detail.python_config.starter_code ?? "");
          setTestCases(
            detail.python_config.test_cases.map((tc, i) => ({
              id: tc.id || `tc-${i + 1}`,
              name: tc.name || t("builder.python.testNameDefault", { num: i + 1 }),
              stdin: tc.stdin ?? "",
              expected_stdout: tc.expected_stdout ?? "",
              is_hidden: Boolean(tc.is_hidden),
            }))
          );
        }

        if (detail.ielts_sections.length > 0) {
          const first = detail.ielts_sections[0];
          setSectionTitle(first.title);
          setPassageText(first.passage_text ?? "");
          setIeltsQuestions(
            first.questions.map((q) => {
              const choices =
                (q.options_json.choices as Array<{ key: string; label: string }> | undefined) ?? [];
              return {
                question_type: q.question_type,
                prompt: q.prompt,
                choicesText: choices.map((c) => `${c.key}: ${c.label}`).join("\n"),
                correctAnswer: String(q.correct_answer_json?.value ?? ""),
                minWords: Number(q.options_json.min_words ?? 150),
                points: Number(q.points ?? 1),
              };
            })
          );
        }

        if (detail.assignment_type === "quiz" && detail.settings_json?.quiz) {
          const q = detail.settings_json.quiz as Record<string, unknown>;
          setQuizSelectionMode(q.selection_mode === "random" ? "random" : "fixed");
          setSelectedQuestionIds(Array.isArray(q.question_ids) ? (q.question_ids as string[]) : []);
          setRandomCount(Number(q.random_count ?? 10));
          setFilterSubject(String(q.filter_subject ?? ""));
          setFilterTopic(String(q.filter_topic ?? ""));
          setFilterDifficulty((q.filter_difficulty as "" | QuizDifficulty) ?? "");
          setShuffleQuestions(Boolean(q.shuffle_questions));
          setShuffleOptions(Boolean(q.shuffle_options));
          setTimeLimitMinutes(q.time_limit_minutes ? String(q.time_limit_minutes) : "");
          setQuizMaxAttempts(Number(q.max_attempts ?? 1));
          setPassScorePct(Number(q.pass_score_pct ?? 60));
          setShowCorrectAnswers(
            (q.show_correct_answers as "never" | "after_submit" | "after_due_date") ?? "after_due_date"
          );
          setScorePolicy(
            (q.score_policy as "best" | "last" | "first") ?? "best"
          );
        }
      })
      .finally(() => setLoadingExisting(false));
  }, [editingAssignmentId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const payload: Record<string, unknown> = {
      title,
      instructions: instructions || null,
      lesson_id: lessonId || null,
      assignment_type: assignmentType,
      max_score: maxScore,
      due_at: dueAt ? new Date(dueAt).toISOString() : null,
    };

    const baseSettings: Record<string, unknown> = {
      grading_mode: gradingMode,
      ...(gradingMode === "auto" && assignmentType !== "ielts"
        ? { auto_grade_score: Math.min(maxScore, Math.max(0, autoGradeScore)) }
        : {}),
    };

    if (assignmentType === "file_upload") {
      payload.settings_json = {
        ...baseSettings,
        allowed_extensions: [".pdf", ".docx", ".jpg", ".png"],
        max_files: 5,
      };
    } else if (assignmentType === "python") {
      payload.settings_json = baseSettings;
      payload.python_config = {
        starter_code: starterCode,
        time_limit_ms: 5000,
        test_cases: testCases,
      };
    } else if (assignmentType === "ielts") {
      payload.settings_json = baseSettings;
      payload.ielts_sections = [
        {
          title: sectionTitle,
          passage_text: passageText || null,
          questions: ieltsQuestions.map((q) => {
            const isWriting = q.question_type === "writing_task_1" || q.question_type === "writing_task_2";
            const choices = q.choicesText
              .split("\n")
              .map((line) => line.trim())
              .filter(Boolean)
              .map((line, i) => {
                const [k, ...rest] = line.split(":");
                return {
                  key: rest.length ? k.trim() : String.fromCharCode(65 + i),
                  label: rest.length ? rest.join(":").trim() : line,
                };
              });

            return {
              question_type: q.question_type,
              prompt: q.prompt,
              points: q.points,
              options_json: isWriting
                ? { min_words: q.minWords }
                : q.question_type === "multiple_choice" || q.question_type === "matching_headings"
                  ? { choices }
                  : {},
              correct_answer_json:
                isWriting || !q.correctAnswer.trim() ? null : { value: q.correctAnswer.trim() },
            };
          }),
        },
      ];
    } else if (assignmentType === "quiz") {
      if (quizSelectionMode === "fixed" && selectedQuestionIds.length === 0) {
        notify(t("builder.toast.selectAtLeastOneQuestion"), "error");
        return;
      }
      payload.settings_json = {
        grading_mode: "auto",
        quiz: {
          selection_mode: quizSelectionMode,
          question_ids: quizSelectionMode === "fixed" ? selectedQuestionIds : [],
          random_count: quizSelectionMode === "random" ? Math.max(1, randomCount) : null,
          filter_subject: filterSubject.trim() || null,
          filter_topic: filterTopic.trim() || null,
          filter_difficulty: filterDifficulty || null,
          shuffle_questions: shuffleQuestions,
          shuffle_options: shuffleOptions,
          time_limit_minutes: timeLimitMinutes.trim() ? Number(timeLimitMinutes) : null,
          max_attempts: Math.max(1, quizMaxAttempts),
          pass_score_pct: Math.min(100, Math.max(0, passScorePct)),
          show_correct_answers: showCorrectAnswers,
          score_policy: scorePolicy,
        },
      };
    }

    try {
      if (editingAssignmentId) {
        await lmsApi.updateAssignment(editingAssignmentId, payload);
        notify(t("builder.toast.updated"), "success");
      } else {
        await lmsApi.createAssignment(groupId, payload);
        notify(t("builder.toast.created"), "success");
      }
      onSaved();
      onClose();
    } catch (err) {
      notify(getApiErrorMessage(err, t("builder.toast.saveError")), "error");
    }
  };

  return (
    <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden shadow-xl">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <h2 className="font-semibold text-slate-900">
            {isEditing ? t("builder.editTitle") : t("builder.createTitle")}
          </h2>
          <button
            type="button"
            onClick={onClose}
            title={t("builder.closeTitle")}
            aria-label={t("builder.closeTitle")}
            className="text-slate-400 hover:text-slate-700 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {loadingExisting ? (
          <div className="p-10 text-center text-sm text-slate-500">{t("builder.loading")}</div>
        ) : (
          <form onSubmit={handleSubmit} className="p-6 overflow-y-auto space-y-4">
            {!isEditing && (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setAssignmentType("file_upload")}
                  className={`px-3.5 py-2 rounded-lg text-xs font-medium border cursor-pointer ${
                    assignmentType === "file_upload"
                      ? "bg-indigo-600 text-white border-indigo-600"
                      : "bg-white text-slate-700 border-slate-300"
                  }`}
                >
                  {t("builder.types.fileUpload")}
                </button>
                <button
                  type="button"
                  onClick={() => setAssignmentType("quiz")}
                  className={`px-3.5 py-2 rounded-lg text-xs font-medium border cursor-pointer ${
                    assignmentType === "quiz"
                      ? "bg-purple-600 text-white border-purple-600"
                      : "bg-white text-slate-700 border-slate-300"
                  }`}
                >
                  {t("builder.types.quiz")}
                </button>
                {features.python_compiler_enabled && (
                  <button
                    type="button"
                    onClick={() => setAssignmentType("python")}
                    className={`px-3.5 py-2 rounded-lg text-xs font-medium border cursor-pointer ${
                      assignmentType === "python"
                        ? "bg-emerald-600 text-white border-emerald-600"
                        : "bg-white text-slate-700 border-slate-300"
                    }`}
                  >
                    {t("builder.types.python")}
                  </button>
                )}
                {features.ielts_module_enabled && (
                  <button
                    type="button"
                    onClick={() => setAssignmentType("ielts")}
                    className={`px-3.5 py-2 rounded-lg text-xs font-medium border cursor-pointer ${
                      assignmentType === "ielts"
                        ? "bg-blue-600 text-white border-blue-600"
                        : "bg-white text-slate-700 border-slate-300"
                    }`}
                  >
                    {t("builder.types.ielts")}
                  </button>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <input
                required
                placeholder={t("builder.fields.titlePlaceholder")}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="sm:col-span-2 px-3 py-2 border border-slate-300 rounded-lg text-sm"
              />
              <input
                type="number"
                min={1}
                value={maxScore}
                onChange={(e) => setMaxScore(Number(e.target.value))}
                className="px-3 py-2 border border-slate-300 rounded-lg text-sm"
                placeholder={t("builder.fields.maxScorePlaceholder")}
              />
            </div>

            <textarea
              rows={2}
              placeholder={t("builder.fields.instructionsPlaceholder")}
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
            />

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">
                  {t("builder.fields.dueAtLabel")}
                </label>
                <input
                  type="datetime-local"
                  value={dueAt}
                  onChange={(e) => setDueAt(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">
                  {t("builder.fields.lessonLabel")}
                </label>
                <select
                  value={lessonId}
                  onChange={(e) => setLessonId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                >
                  <option value="">{t("builder.fields.generalAssignmentOption")}</option>
                  {lessons
                    .filter((l) => l.level_status !== "future_level")
                    .map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.module_title ? `[${l.module_title}] ` : ""}
                        {l.title}
                      </option>
                    ))}
                </select>
              </div>
            </div>

            {/* 2 Grading Modes Selector */}
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-2.5">
              <div className="text-xs font-semibold text-slate-800">
                {t("builder.grading.title")}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setGradingMode("manual")}
                  className={`p-3 rounded-lg border text-left transition cursor-pointer ${
                    gradingMode === "manual"
                      ? "bg-indigo-50 border-indigo-400 ring-1 ring-indigo-200"
                      : "bg-white border-slate-200 hover:border-slate-300"
                  }`}
                >
                  <div className="text-xs font-semibold text-slate-900">
                    {t("builder.grading.manualTitle")}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    {t("builder.grading.manualDesc")}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setGradingMode("auto");
                    setAutoGradeScore(maxScore);
                  }}
                  className={`p-3 rounded-lg border text-left transition cursor-pointer ${
                    gradingMode === "auto"
                      ? "bg-emerald-50 border-emerald-400 ring-1 ring-emerald-200"
                      : "bg-white border-slate-200 hover:border-slate-300"
                  }`}
                >
                  <div className="text-xs font-semibold text-slate-900">
                    {t("builder.grading.autoTitle")}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    {assignmentType === "ielts"
                      ? t("builder.grading.autoDescIelts")
                      : t("builder.grading.autoDescOther")}
                  </div>
                </button>
              </div>
              {gradingMode === "auto" && assignmentType !== "ielts" && (
                <div className="flex items-center gap-2 pt-1">
                  <label className="text-xs text-slate-600">
                    {t("builder.grading.autoScoreLabel")}
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={maxScore}
                    step="0.5"
                    value={autoGradeScore}
                    onChange={(e) => setAutoGradeScore(Number(e.target.value))}
                    className="w-24 px-2.5 py-1 border border-slate-300 rounded-lg text-xs bg-white"
                  />
                  <span className="text-[11px] text-slate-400">
                    {t("builder.grading.maxSuffix", { max: maxScore })}
                  </span>
                </div>
              )}
            </div>

            {assignmentType === "python" && (
              <div className="space-y-3 border-t border-slate-200 pt-4">
                <div className="text-xs font-semibold text-slate-700">
                  {t("builder.python.starterCode")}
                </div>
                <div className="h-44 border border-slate-300 rounded-lg overflow-hidden">
                  <Editor
                    height="100%"
                    defaultLanguage="python"
                    value={starterCode}
                    onChange={(v) => setStarterCode(v ?? "")}
                    options={{ minimap: { enabled: false }, fontSize: 13 }}
                  />
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-700">
                    {t("builder.python.testCasesTitle")}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setTestCases((prev) => [
                        ...prev,
                        {
                          id: `tc-${prev.length + 1}`,
                          name: t("builder.python.testNameDefault", { num: prev.length + 1 }),
                          stdin: "",
                          expected_stdout: "",
                          is_hidden: false,
                        },
                      ])
                    }
                    className="text-xs text-indigo-600 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> {t("builder.python.addTestCase")}
                  </button>
                </div>

                {testCases.map((tc, idx) => (
                  <div key={tc.id} className="grid grid-cols-1 sm:grid-cols-3 gap-2 p-2.5 bg-slate-50 rounded-lg">
                    <input
                      placeholder={t("builder.python.testNamePlaceholder")}
                      value={tc.name}
                      onChange={(e) =>
                        setTestCases((prev) => prev.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x)))
                      }
                      className="px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white"
                    />
                    <input
                      placeholder={t("builder.python.stdinPlaceholder")}
                      value={tc.stdin}
                      onChange={(e) =>
                        setTestCases((prev) => prev.map((x, i) => (i === idx ? { ...x, stdin: e.target.value } : x)))
                      }
                      className="px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white font-mono"
                    />
                    <div className="flex gap-1">
                      <input
                        placeholder={t("builder.python.expectedStdoutPlaceholder")}
                        value={tc.expected_stdout}
                        onChange={(e) =>
                          setTestCases((prev) =>
                            prev.map((x, i) => (i === idx ? { ...x, expected_stdout: e.target.value } : x))
                          )
                        }
                        className="flex-1 px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white font-mono"
                      />
                      <button
                        type="button"
                        onClick={() => setTestCases((prev) => prev.filter((_, i) => i !== idx))}
                        title={t("builder.python.removeTestTitle")}
                        aria-label={t("builder.python.removeTestTitle")}
                        className="p-1.5 text-slate-400 hover:text-rose-600 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {assignmentType === "ielts" && (
              <div className="space-y-3 border-t border-slate-200 pt-4">
                <input
                  placeholder={t("builder.ielts.sectionTitlePlaceholder")}
                  value={sectionTitle}
                  onChange={(e) => setSectionTitle(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
                <textarea
                  rows={3}
                  placeholder={t("builder.ielts.passagePlaceholder")}
                  value={passageText}
                  onChange={(e) => setPassageText(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />

                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-700">
                    {t("builder.ielts.questionsTitle")}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setIeltsQuestions((prev) => [
                        ...prev,
                        {
                          question_type: "multiple_choice",
                          prompt: "",
                          choicesText: t("builder.ielts.defaultOptionShort"),
                          correctAnswer: "",
                          minWords: 250,
                          points: 1,
                        },
                      ])
                    }
                    className="text-xs text-indigo-600 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> {t("builder.ielts.addQuestion")}
                  </button>
                </div>

                {ieltsQuestions.map((q, idx) => (
                  <div key={idx} className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-2">
                    <div className="flex items-center gap-2">
                      <select
                        value={q.question_type}
                        onChange={(e) =>
                          setIeltsQuestions((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, question_type: e.target.value as IeltsQuestionType } : item
                            )
                          )
                        }
                        className="flex-1 px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white"
                      >
                        {IELTS_TYPE_VALUES.map((typeVal) => (
                          <option key={typeVal} value={typeVal}>
                            {t(`builder.ieltsTypes.${typeVal}`)}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => setIeltsQuestions((prev) => prev.filter((_, i) => i !== idx))}
                        title={t("builder.ielts.removeQuestionTitle")}
                        aria-label={t("builder.ielts.removeQuestionTitle")}
                        className="text-slate-400 hover:text-rose-600 cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>

                    <textarea
                      rows={2}
                      required
                      placeholder={t("builder.ielts.promptPlaceholder")}
                      value={q.prompt}
                      onChange={(e) =>
                        setIeltsQuestions((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, prompt: e.target.value } : item))
                        )
                      }
                      className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white"
                    />

                    {(q.question_type === "multiple_choice" || q.question_type === "matching_headings") && (
                      <textarea
                        rows={2}
                        placeholder={t("builder.ielts.optionsPlaceholder")}
                        value={q.choicesText}
                        onChange={(e) =>
                          setIeltsQuestions((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, choicesText: e.target.value } : item))
                          )
                        }
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white font-mono"
                      />
                    )}

                    {q.question_type !== "writing_task_1" && q.question_type !== "writing_task_2" ? (
                      <input
                        placeholder={t("builder.ielts.answerKeyPlaceholder")}
                        value={q.correctAnswer}
                        onChange={(e) =>
                          setIeltsQuestions((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, correctAnswer: e.target.value } : item))
                          )
                        }
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white"
                      />
                    ) : (
                      <input
                        type="number"
                        placeholder={t("builder.ielts.minWordsPlaceholder")}
                        value={q.minWords}
                        onChange={(e) =>
                          setIeltsQuestions((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, minWords: Number(e.target.value) } : item))
                          )
                        }
                        className="w-48 px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white"
                      />
                    )}
                  </div>
                ))}
              </div>
            )}

            {assignmentType === "quiz" && (
              <div className="space-y-4 p-4 rounded-xl bg-purple-50/50 border border-purple-200">
                <div className="text-xs font-semibold text-purple-900">
                  {t("builder.quiz.title")}
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  <div>
                    <label className="block text-slate-600 mb-1">
                      {t("builder.quiz.timeLimit")}
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={480}
                      value={timeLimitMinutes}
                      onChange={(e) => setTimeLimitMinutes(e.target.value)}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">
                      {t("builder.quiz.maxAttempts")}
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={20}
                      value={quizMaxAttempts}
                      onChange={(e) => setQuizMaxAttempts(Number(e.target.value))}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">
                      {t("builder.quiz.passScore")}
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={passScorePct}
                      onChange={(e) => setPassScorePct(Number(e.target.value))}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">
                      {t("builder.quiz.showAnswers")}
                    </label>
                    <select
                      value={showCorrectAnswers}
                      onChange={(e) =>
                        setShowCorrectAnswers(
                          e.target.value as "never" | "after_submit" | "after_due_date"
                        )
                      }
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
                    >
                      <option value="after_due_date">{t("builder.quiz.showAfterDueDate")}</option>
                      <option value="after_submit">{t("builder.quiz.showAfterSubmit")}</option>
                      <option value="never">{t("builder.quiz.showNever")}</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">
                      {t("builder.quiz.scorePolicy")}
                    </label>
                    <select
                      value={scorePolicy}
                      onChange={(e) => setScorePolicy(e.target.value as "best" | "last" | "first")}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
                    >
                      <option value="best">{t("builder.quiz.scorePolicyBest")}</option>
                      <option value="last">{t("builder.quiz.scorePolicyLast")}</option>
                      <option value="first">{t("builder.quiz.scorePolicyFirst")}</option>
                    </select>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-4 text-xs text-slate-700">
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={shuffleQuestions}
                      onChange={(e) => setShuffleQuestions(e.target.checked)}
                    />
                    {t("builder.quiz.shuffleQuestions")}
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={shuffleOptions}
                      onChange={(e) => setShuffleOptions(e.target.checked)}
                    />
                    {t("builder.quiz.shuffleOptions")}
                  </label>
                </div>

                <div className="flex items-center gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setQuizSelectionMode("fixed")}
                    className={`px-3 py-1.5 rounded-lg border font-medium cursor-pointer ${
                      quizSelectionMode === "fixed"
                        ? "bg-purple-600 text-white border-purple-600"
                        : "bg-white text-slate-700 border-slate-300"
                    }`}
                  >
                    {t("builder.quiz.fixedSelection", { count: selectedQuestionIds.length })}
                  </button>
                  <button
                    type="button"
                    onClick={() => setQuizSelectionMode("random")}
                    className={`px-3 py-1.5 rounded-lg border font-medium cursor-pointer ${
                      quizSelectionMode === "random"
                        ? "bg-purple-600 text-white border-purple-600"
                        : "bg-white text-slate-700 border-slate-300"
                    }`}
                  >
                    {t("builder.quiz.randomSelection")}
                  </button>
                </div>

                {quizSelectionMode === "fixed" ? (
                  <div className="space-y-2">
                    <input
                      type="text"
                      placeholder={t("builder.quiz.searchBankPlaceholder")}
                      value={bankSearch}
                      onChange={(e) => setBankSearch(e.target.value)}
                      className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                    />
                    <div className="max-h-52 overflow-y-auto bg-white border border-slate-200 rounded-lg divide-y divide-slate-100">
                      {bankQuestions.length === 0 ? (
                        <div className="p-4 text-xs text-slate-400 text-center">
                          {t("builder.quiz.emptyBank")}
                        </div>
                      ) : (
                        bankQuestions
                          .filter(
                            (q) =>
                              !bankSearch.trim() ||
                              q.text.toLowerCase().includes(bankSearch.toLowerCase()) ||
                              q.subject.toLowerCase().includes(bankSearch.toLowerCase()) ||
                              q.topic.toLowerCase().includes(bankSearch.toLowerCase())
                          )
                          .map((q) => {
                            const checked = selectedQuestionIds.includes(q.id);
                            return (
                              <label
                                key={q.id}
                                className="flex items-start gap-2.5 p-2.5 hover:bg-slate-50 text-xs cursor-pointer"
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() =>
                                    setSelectedQuestionIds((prev) =>
                                      checked ? prev.filter((id) => id !== q.id) : [...prev, q.id]
                                    )
                                  }
                                  className="mt-0.5"
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="text-slate-800 font-medium line-clamp-2">{q.text}</div>
                                  <div className="text-[10px] text-slate-400">
                                    {q.subject}
                                    {q.topic ? ` • ${q.topic}` : ""} •{" "}
                                    {t(`builder.quiz.difficulty.${q.difficulty}`, {
                                      defaultValue: q.difficulty,
                                    })}{" "}
                                    •{" "}
                                    {t(`builder.quiz.questionTypes.${q.question_type}`, {
                                      defaultValue: q.question_type,
                                    })}{" "}
                                    • {t("builder.quiz.pointsLabel", { points: q.points })}
                                  </div>
                                </div>
                              </label>
                            );
                          })
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div>
                      <label className="block text-slate-600 mb-1">
                        {t("builder.quiz.randomCount")}
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={200}
                        value={randomCount}
                        onChange={(e) => setRandomCount(Number(e.target.value))}
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-600 mb-1">
                        {t("builder.quiz.filterSubject")}
                      </label>
                      <input
                        value={filterSubject}
                        onChange={(e) => setFilterSubject(e.target.value)}
                        placeholder={t("builder.quiz.filterSubjectPlaceholder")}
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-600 mb-1">
                        {t("builder.quiz.filterTopic")}
                      </label>
                      <input
                        value={filterTopic}
                        onChange={(e) => setFilterTopic(e.target.value)}
                        placeholder={t("builder.quiz.filterTopicPlaceholder")}
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-600 mb-1">
                        {t("builder.quiz.filterDifficulty")}
                      </label>
                      <select
                        value={filterDifficulty}
                        onChange={(e) => setFilterDifficulty(e.target.value as "" | QuizDifficulty)}
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
                      >
                        <option value="">{t("builder.quiz.allDifficulties")}</option>
                        <option value="easy">{t("builder.quiz.difficulty.easy")}</option>
                        <option value="medium">{t("builder.quiz.difficulty.medium")}</option>
                        <option value="hard">{t("builder.quiz.difficulty.hard")}</option>
                      </select>
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="pt-4 border-t border-slate-200 flex justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-sm text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                {t("builder.actions.cancel")}
              </button>
              <button
                type="submit"
                className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-sm font-medium cursor-pointer"
              >
                {isEditing ? t("builder.actions.saveChanges") : t("builder.actions.publish")}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
