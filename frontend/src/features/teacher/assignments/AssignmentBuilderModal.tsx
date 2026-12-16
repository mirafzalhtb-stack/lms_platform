import React, { useEffect, useState } from "react";
import Editor from "@monaco-editor/react";
import { Plus, Trash2, X } from "lucide-react";
import { getApiErrorMessage } from "../../../api/client";
import { lmsApi } from "../../../api/endpoints";
import { useToast } from "../../../components/ui/ToastContext";
import type { AssignmentType, EffectiveFeatures, IeltsQuestionType, Lesson } from "../../../types/lms";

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

const IELTS_TYPES: Array<{ value: IeltsQuestionType; label: string }> = [
  { value: "multiple_choice", label: "Multiple Choice" },
  { value: "true_false_not_given", label: "True / False / Not Given" },
  { value: "yes_no_not_given", label: "Yes / No / Not Given" },
  { value: "matching_headings", label: "Matching Headings" },
  { value: "gap_fill", label: "Gap Fill" },
  { value: "summary_completion", label: "Summary Completion" },
  { value: "writing_task_1", label: "Writing Task 1 (Text only)" },
  { value: "writing_task_2", label: "Writing Task 2 (Essay)" },
];

export const AssignmentBuilderModal: React.FC<AssignmentBuilderModalProps> = ({
  groupId,
  features,
  lessons = [],
  editingAssignmentId = null,
  onClose,
  onSaved,
}) => {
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
  const [testCases, setTestCases] = useState([
    { id: "tc-1", name: "Sample Test 1", stdin: "", expected_stdout: "", is_hidden: false },
  ]);

  // IELTS task state
  const [sectionTitle, setSectionTitle] = useState("Section 1");
  const [passageText, setPassageText] = useState("");
  const [ieltsQuestions, setIeltsQuestions] = useState<DraftIeltsQuestion[]>([
    {
      question_type: "true_false_not_given",
      prompt: "",
      choicesText: "A: Option 1\nB: Option 2\nC: Option 3",
      correctAnswer: "TRUE",
      minWords: 150,
      points: 1,
    },
  ]);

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
              name: tc.name || `Test ${i + 1}`,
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
    }

    try {
      if (editingAssignmentId) {
        await lmsApi.updateAssignment(editingAssignmentId, payload);
        notify("Vazifa muvaffaqiyatli yangilandi.", "success");
      } else {
        await lmsApi.createAssignment(groupId, payload);
        notify("Yangi vazifa nashr qilindi.", "success");
      }
      onSaved();
      onClose();
    } catch (err) {
      notify(getApiErrorMessage(err, "Vazifani saqlab bo'lmadi."), "error");
    }
  };

  return (
    <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden shadow-xl">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <h2 className="font-semibold text-slate-900">
            {isEditing ? "Vazifani tahrirlash (Edit Assignment)" : "Create Dynamic Assignment"}
          </h2>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-700 cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        {loadingExisting ? (
          <div className="p-10 text-center text-sm text-slate-500">Vazifa yuklanmoqda...</div>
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
                  File Upload Task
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
                    Python Coding Task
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
                    IELTS Task (No Audio/Speaking)
                  </button>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <input
                required
                placeholder="Assignment title"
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
                placeholder="Max Score"
              />
            </div>

            <textarea
              rows={2}
              placeholder="Instructions / problem description..."
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
            />

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">
                  Topshirish muddati (ixtiyoriy)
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
                  Darsga bog&apos;lash (dars &quot;O&apos;tildi&quot; bo&apos;lganda ochiladi)
                </label>
                <select
                  value={lessonId}
                  onChange={(e) => setLessonId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                >
                  <option value="">Umumiy vazifa (doim ochiq)</option>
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
                Baholash usuli (2 xil usuldan birini tanlang):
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
                    1. Yuklagan ishiga qarab baholash (Qo&apos;lda)
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    Ustoz talabaning fayli, kodi yoki javobini tekshirib ball qo&apos;yadi.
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
                    2. Avtomatik baholash
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    {assignmentType === "ielts"
                      ? "Test javoblariga qarab ball avtomatik hisoblanadi."
                      : "Vazifa yuklanganda belgilangan ball avtomatik qo'yiladi (keyin tahrirlash mumkin)."}
                  </div>
                </button>
              </div>
              {gradingMode === "auto" && assignmentType !== "ielts" && (
                <div className="flex items-center gap-2 pt-1">
                  <label className="text-xs text-slate-600">Avtomatik beriladigan ball:</label>
                  <input
                    type="number"
                    min={0}
                    max={maxScore}
                    step="0.5"
                    value={autoGradeScore}
                    onChange={(e) => setAutoGradeScore(Number(e.target.value))}
                    className="w-24 px-2.5 py-1 border border-slate-300 rounded-lg text-xs bg-white"
                  />
                  <span className="text-[11px] text-slate-400">/ {maxScore} max</span>
                </div>
              )}
            </div>

            {assignmentType === "python" && (
              <div className="space-y-3 border-t border-slate-200 pt-4">
                <div className="text-xs font-semibold text-slate-700">Starter Code (Monaco Editor)</div>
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
                  <span className="text-xs font-semibold text-slate-700">Optional Test Cases</span>
                  <button
                    type="button"
                    onClick={() =>
                      setTestCases((prev) => [
                        ...prev,
                        {
                          id: `tc-${prev.length + 1}`,
                          name: `Test ${prev.length + 1}`,
                          stdin: "",
                          expected_stdout: "",
                          is_hidden: false,
                        },
                      ])
                    }
                    className="text-xs text-indigo-600 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add Test Case
                  </button>
                </div>

                {testCases.map((tc, idx) => (
                  <div key={tc.id} className="grid grid-cols-1 sm:grid-cols-3 gap-2 p-2.5 bg-slate-50 rounded-lg">
                    <input
                      placeholder="Test name"
                      value={tc.name}
                      onChange={(e) =>
                        setTestCases((prev) => prev.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x)))
                      }
                      className="px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white"
                    />
                    <input
                      placeholder="stdin (optional)"
                      value={tc.stdin}
                      onChange={(e) =>
                        setTestCases((prev) => prev.map((x, i) => (i === idx ? { ...x, stdin: e.target.value } : x)))
                      }
                      className="px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white font-mono"
                    />
                    <div className="flex gap-1">
                      <input
                        placeholder="Expected stdout"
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
                  placeholder="Section title (e.g. Reading Passage 1 / Writing Task 2)"
                  value={sectionTitle}
                  onChange={(e) => setSectionTitle(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
                <textarea
                  rows={3}
                  placeholder="Optional reading passage or task context..."
                  value={passageText}
                  onChange={(e) => setPassageText(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />

                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-700">IELTS Questions</span>
                  <button
                    type="button"
                    onClick={() =>
                      setIeltsQuestions((prev) => [
                        ...prev,
                        {
                          question_type: "multiple_choice",
                          prompt: "",
                          choicesText: "A: Option 1\nB: Option 2",
                          correctAnswer: "",
                          minWords: 250,
                          points: 1,
                        },
                      ])
                    }
                    className="text-xs text-indigo-600 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add Question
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
                        {IELTS_TYPES.map((t) => (
                          <option key={t.value} value={t.value}>
                            {t.label}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => setIeltsQuestions((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-slate-400 hover:text-rose-600 cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>

                    <textarea
                      rows={2}
                      required
                      placeholder="Question prompt..."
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
                        placeholder="Options (one per line, e.g. A: First choice)"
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
                        placeholder="Expected answer key (optional auto-check, e.g. TRUE or A)"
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
                        placeholder="Minimum word count (e.g. 150 or 250)"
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

            <div className="pt-4 border-t border-slate-200 flex justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-sm text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-sm font-medium cursor-pointer"
              >
                {isEditing ? "Save Changes" : "Publish Assignment"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
