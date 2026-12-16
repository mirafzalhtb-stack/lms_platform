import React, { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { CheckCircle2, Download, FileText, MessageSquare, Send, Terminal } from "lucide-react";
import { getApiErrorMessage } from "../../api/client";
import { lmsApi, type SubmissionReviewItem } from "../../api/endpoints";
import { useToast } from "../../components/ui/ToastContext";

export const SubmissionsReviewPage: React.FC = () => {
  const { assignmentId = "" } = useParams();
  const { notify } = useToast();
  const [submissions, setSubmissions] = useState<SubmissionReviewItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [score, setScore] = useState("");
  const [feedback, setFeedback] = useState("");
  const [commentText, setCommentText] = useState("");

  const load = async () => {
    const data = await lmsApi.listSubmissions(assignmentId);
    setSubmissions(data);
    if (!selectedId && data.length > 0) {
      setSelectedId(data[0].id);
      setScore(data[0].score !== null ? String(data[0].score) : "");
      setFeedback(data[0].teacher_feedback ?? "");
    }
  };

  useEffect(() => {
    if (assignmentId) void load();
  }, [assignmentId]);

  const selected = submissions.find((s) => s.id === selectedId) ?? null;

  const handleGrade = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    try {
      await lmsApi.gradeSubmission(selected.id, {
        score: Number(score),
        teacher_feedback: feedback,
      });
      notify("Grade & feedback saved.", "success");
      await load();
    } catch (err) {
      notify(getApiErrorMessage(err, "Failed to save grade."), "error");
    }
  };

  const handleAddComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected || !commentText.trim()) return;
    try {
      await lmsApi.addSubmissionComment(selected.id, commentText.trim());
      setCommentText("");
      notify("Comment added.", "success");
      await load();
    } catch (err) {
      notify(getApiErrorMessage(err, "Failed to add comment."), "error");
    }
  };

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Submissions Review & Grading</h1>
        <p className="text-sm text-slate-500">
          Inspect student files, Python code & execution outputs, or IELTS responses, leave comments, and grade.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100 h-fit">
          {submissions.map((s) => (
            <button
              key={s.id}
              onClick={() => {
                setSelectedId(s.id);
                setScore(s.score !== null ? String(s.score) : "");
                setFeedback(s.teacher_feedback ?? "");
              }}
              className={`w-full text-left p-4 cursor-pointer transition ${
                s.id === selectedId ? "bg-indigo-50" : "hover:bg-slate-50"
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-mono text-slate-700">Student: {s.student_id.slice(0, 8)}</span>
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 uppercase">
                  {s.status}
                </span>
              </div>
              <div className="text-xs text-slate-400 mt-1">
                {s.score !== null ? `Score: ${s.score}` : "Not graded yet"}
              </div>
            </button>
          ))}
          {submissions.length === 0 && (
            <div className="p-6 text-center text-sm text-slate-400">No submissions yet.</div>
          )}
        </div>

        <div className="lg:col-span-2 space-y-5">
          {selected ? (
            <>
              {selected.python_submission && (
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-semibold text-sm text-slate-900">
                      <Terminal className="w-4 h-4 text-emerald-600" /> Python Code & Execution Output
                    </div>
                    <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-100 text-amber-800 border border-amber-200">
                      client_reported (Pyodide)
                    </span>
                  </div>
                  <pre className="bg-slate-950 text-slate-100 p-4 rounded-lg text-xs overflow-x-auto">
                    {selected.python_submission.source_code}
                  </pre>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <div className="text-xs font-semibold text-slate-500 mb-1">STDOUT</div>
                      <pre className="bg-slate-100 p-3 rounded text-xs min-h-[64px] whitespace-pre-wrap">
                        {selected.python_submission.stdout || "(empty)"}
                      </pre>
                    </div>
                    <div>
                      <div className="text-xs font-semibold text-rose-500 mb-1">STDERR</div>
                      <pre className="bg-rose-50 text-rose-700 p-3 rounded text-xs min-h-[64px] whitespace-pre-wrap">
                        {selected.python_submission.stderr || "(none)"}
                      </pre>
                    </div>
                  </div>
                  {selected.python_submission.test_results_json &&
                    selected.python_submission.test_results_json.length > 0 && (
                      <div className="pt-2 border-t border-slate-100 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-semibold text-slate-600">
                            Test Results
                          </span>
                          <span className="text-[11px] font-medium text-amber-700">
                            Source: client_reported (verify manually before grading)
                          </span>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {selected.python_submission.test_results_json.map((tr, i) => {
                            const passed = Boolean(tr.passed);
                            const name = String(tr.name ?? `Test #${i + 1}`);
                            const source = String(tr.source ?? "client_reported");
                            return (
                              <div
                                key={String(tr.id ?? i)}
                                className={`p-2.5 rounded-lg border text-xs ${
                                  passed
                                    ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                                    : "bg-rose-50 border-rose-200 text-rose-800"
                                }`}
                              >
                                <div className="flex items-center justify-between gap-2 font-semibold">
                                  <span>
                                    {passed ? "PASS" : "FAIL"}: {name}
                                  </span>
                                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/80 text-amber-800 border border-amber-200">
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

              {selected.ielts_answers.length > 0 && (
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                  <div className="font-semibold text-sm text-slate-900">IELTS Student Responses</div>
                  {selected.ielts_answers.map((ans, idx) => (
                    <div key={ans.question_id} className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs">
                      <div className="flex items-center justify-between mb-1">
                        <span className="font-semibold">Question #{idx + 1}</span>
                        <div className="flex gap-2">
                          {ans.word_count !== null && (
                            <span className="px-2 py-0.5 rounded bg-blue-100 text-blue-700">
                              {ans.word_count} words
                            </span>
                          )}
                          {ans.is_correct !== null && (
                            <span
                              className={`px-2 py-0.5 rounded ${
                                ans.is_correct
                                  ? "bg-emerald-100 text-emerald-700"
                                  : "bg-rose-100 text-rose-700"
                              }`}
                            >
                              {ans.is_correct ? "Auto-check: Correct" : "Auto-check: Incorrect"}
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

              {selected.files.length > 0 && (
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-2">
                  <div className="font-semibold text-sm text-slate-900">Uploaded Homework Files</div>
                  {selected.files.map((f) => (
                    <div
                      key={f.id}
                      className="flex items-center justify-between gap-2 p-2.5 bg-slate-50 rounded-lg text-sm text-slate-700"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <FileText className="w-4 h-4 text-indigo-600 shrink-0" />
                        <span className="truncate">{f.filename}</span>
                        <span className="text-xs text-slate-400">({Math.round(f.size_bytes / 1024)} KB)</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => void lmsApi.downloadSubmissionFile(f.id, f.filename)}
                        className="px-2.5 py-1 text-xs bg-white border border-slate-300 hover:border-indigo-400 rounded-md inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" /> Download
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <form onSubmit={handleGrade} className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                <div className="font-semibold text-sm text-slate-900 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" /> Grade & Feedback
                </div>
                <input
                  type="number"
                  step="0.5"
                  required
                  placeholder="Score"
                  value={score}
                  onChange={(e) => setScore(e.target.value)}
                  className="w-40 px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
                <textarea
                  rows={3}
                  placeholder="Teacher summary feedback..."
                  value={feedback}
                  onChange={(e) => setFeedback(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
                <button
                  type="submit"
                  className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-sm font-medium cursor-pointer"
                >
                  Save Grade
                </button>
              </form>

              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                <div className="font-semibold text-sm text-slate-900 flex items-center gap-2">
                  <MessageSquare className="w-4 h-4 text-indigo-600" /> Review Comments (
                  {selected.comments?.length ?? 0})
                </div>
                <div className="space-y-2 max-h-48 overflow-y-auto">
                  {(selected.comments ?? []).map((c) => (
                    <div key={c.id} className="p-2.5 bg-slate-50 rounded-lg text-xs text-slate-700">
                      <p>{c.body}</p>
                      <div className="text-[10px] text-slate-400 mt-1">
                        {new Date(c.created_at).toLocaleString()}
                      </div>
                    </div>
                  ))}
                </div>
                <form onSubmit={handleAddComment} className="flex gap-2">
                  <input
                    value={commentText}
                    onChange={(e) => setCommentText(e.target.value)}
                    placeholder="Add a comment for the student..."
                    className="flex-1 px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                  <button
                    type="submit"
                    className="px-3.5 py-2 bg-slate-900 text-white text-xs rounded-lg inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" /> Post
                  </button>
                </form>
              </div>
            </>
          ) : (
            <div className="bg-white border border-dashed border-slate-300 rounded-xl p-10 text-center text-sm text-slate-400">
              Select a submission from the left to inspect and grade.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
