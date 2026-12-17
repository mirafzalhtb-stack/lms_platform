import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import { Send } from "lucide-react";
import { lmsApi, type AssignmentDetail, type IeltsQuestionDTO } from "../../../api/endpoints";

interface IeltsSubmissionFormProps {
  assignment: AssignmentDetail;
}

export const IeltsSubmissionForm: React.FC<IeltsSubmissionFormProps> = ({ assignment }) => {
  const { t } = useTranslation("student");
  const [answers, setAnswers] = useState<Record<string, Record<string, unknown>>>({});
  const [submitted, setSubmitted] = useState(false);

  const setAnswer = (questionId: string, payload: Record<string, unknown>) => {
    setAnswers((prev) => ({ ...prev, [questionId]: payload }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const formatted = Object.entries(answers).map(([question_id, answer_json]) => ({
      question_id,
      answer_json,
    }));
    await lmsApi.submitIelts(assignment.id, formatted);
    setSubmitted(true);
  };

  const renderQuestionControl = (q: IeltsQuestionDTO) => {
    const current = answers[q.id] ?? {};

    if (q.question_type === "true_false_not_given" || q.question_type === "yes_no_not_given") {
      const opts =
        q.question_type === "true_false_not_given"
          ? ["TRUE", "FALSE", "NOT GIVEN"]
          : ["YES", "NO", "NOT GIVEN"];
      return (
        <div className="flex flex-wrap gap-2 mt-2">
          {opts.map((opt) => (
            <button
              key={opt}
              type="button"
              onClick={() => setAnswer(q.id, { value: opt })}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium border cursor-pointer ${
                current.value === opt
                  ? "bg-indigo-600 text-white border-indigo-600"
                  : "bg-white text-slate-700 border-slate-300"
              }`}
            >
              {opt}
            </button>
          ))}
        </div>
      );
    }

    if (q.question_type === "multiple_choice" || q.question_type === "matching_headings") {
      const choices = (q.options_json.choices as Array<{ key: string; label: string }>) ?? [];
      return (
        <div className="space-y-1.5 mt-2">
          {choices.map((c) => (
            <label
              key={c.key}
              className={`flex items-center gap-2.5 p-2.5 rounded-lg border text-sm cursor-pointer ${
                current.value === c.key ? "bg-indigo-50 border-indigo-400" : "bg-white border-slate-200"
              }`}
            >
              <input
                type="radio"
                name={q.id}
                checked={current.value === c.key}
                onChange={() => setAnswer(q.id, { value: c.key })}
              />
              <span className="font-semibold text-xs text-indigo-700">{c.key}.</span>
              <span className="text-slate-800">{c.label}</span>
            </label>
          ))}
        </div>
      );
    }

    if (q.question_type === "writing_task_1" || q.question_type === "writing_task_2") {
      const text = String(current.text ?? "");
      const words = text.trim() ? text.trim().split(/\s+/).length : 0;
      const minWords = Number(q.options_json.min_words ?? (q.question_type === "writing_task_1" ? 150 : 250));
      return (
        <div className="mt-2 space-y-1.5">
          <textarea
            rows={8}
            value={text}
            onChange={(e) => setAnswer(q.id, { text: e.target.value })}
            placeholder={t("ielts.writingPlaceholder")}
            className="w-full p-3 border border-slate-300 rounded-lg text-sm leading-relaxed focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
          <div className={`text-xs font-medium ${words >= minWords ? "text-emerald-600" : "text-amber-600"}`}>
            {t("ielts.wordCount", { words, min: minWords })}
          </div>
        </div>
      );
    }

    // gap_fill / summary_completion
    return (
      <input
        type="text"
        value={String(current.value ?? "")}
        onChange={(e) => setAnswer(q.id, { value: e.target.value })}
        placeholder={t("ielts.answerPlaceholder")}
        className="mt-2 w-full max-w-md px-3 py-2 border border-slate-300 rounded-lg text-sm"
      />
    );
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      {submitted && (
        <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-4 py-3 text-sm text-emerald-700">
          {t("ielts.submittedSuccess")}
        </div>
      )}

      {assignment.ielts_sections.map((section) => (
        <div key={section.id} className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">{section.title}</h2>
            {section.instructions && <p className="text-sm text-slate-500 mt-1">{section.instructions}</p>}
          </div>

          {section.passage_text && (
            <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg text-sm text-slate-800 leading-relaxed whitespace-pre-wrap">
              {section.passage_text}
            </div>
          )}

          <div className="space-y-4">
            {section.questions.map((q, idx) => (
              <div key={q.id} className="p-4 rounded-xl border border-slate-200">
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="text-xs font-semibold text-indigo-600 uppercase">
                    {t("ielts.questionHeader", {
                      num: idx + 1,
                      type: t(`ielts.questionTypes.${q.question_type}`, {
                        defaultValue: q.question_type.replaceAll("_", " "),
                      }),
                    })}
                  </span>
                  <span className="text-xs text-slate-400">
                    {t("ielts.points", { count: q.points })}
                  </span>
                </div>
                <p className="text-sm text-slate-900 font-medium">{q.prompt}</p>
                {renderQuestionControl(q)}
              </div>
            ))}
          </div>
        </div>
      ))}

      <div className="flex justify-end">
        <button
          type="submit"
          className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-sm font-medium inline-flex items-center gap-2 cursor-pointer"
        >
          <Send className="w-4 h-4" /> {t("ielts.submitButton")}
        </button>
      </div>
    </form>
  );
};
