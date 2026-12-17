import React, { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Award, MessageSquare, Send } from "lucide-react";
import { getApiErrorMessage } from "../../api/client";
import { lmsApi, type AssignmentDetail, type StudentMySubmission } from "../../api/endpoints";
import { useToast } from "../../components/ui/ToastContext";
import { PythonRunnerWorkspace } from "./submissions/PythonRunnerWorkspace";
import { IeltsSubmissionForm } from "./submissions/IeltsSubmissionForm";
import { FileSubmissionForm } from "./submissions/FileSubmissionForm";
import { QuizPlayerWorkspace } from "./submissions/QuizPlayerWorkspace";

export const AssignmentWorkspacePage: React.FC = () => {
  const { assignmentId = "" } = useParams();
  const navigate = useNavigate();
  const { notify } = useToast();
  const [assignment, setAssignment] = useState<AssignmentDetail | null>(null);
  const [mySubmission, setMySubmission] = useState<StudentMySubmission | null>(null);
  const [commentBody, setCommentBody] = useState("");

  const load = async () => {
    if (!assignmentId) return;
    const [detail, sub] = await Promise.all([
      lmsApi.getAssignment(assignmentId),
      lmsApi.getMySubmission(assignmentId).catch(() => null),
    ]);
    setAssignment(detail);
    setMySubmission(sub);
  };

  useEffect(() => {
    void load();
  }, [assignmentId]);

  const handlePostComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mySubmission || !commentBody.trim()) return;
    try {
      await lmsApi.addSubmissionComment(mySubmission.id, commentBody.trim());
      setCommentBody("");
      notify("Comment sent to teacher.", "success");
      await load();
    } catch (err) {
      notify(getApiErrorMessage(err, "Failed to post comment."), "error");
    }
  };

  if (!assignment) {
    return <div className="p-8 text-sm text-slate-500">Loading assignment...</div>;
  }

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <div>
        <button
          onClick={() => navigate(-1)}
          className="text-xs text-slate-500 hover:text-indigo-600 inline-flex items-center gap-1 mb-1 cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" /> Back
        </button>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-2xl font-bold text-slate-900">{assignment.title}</h1>
          <span className="text-xs font-medium px-2.5 py-1 rounded-full bg-indigo-50 text-indigo-700 uppercase">
            {assignment.assignment_type.replace("_", " ")} • Max {assignment.max_score} pts
          </span>
        </div>
        {assignment.instructions && (
          <p className="text-sm text-slate-600 mt-2 whitespace-pre-wrap">{assignment.instructions}</p>
        )}
      </div>

      {mySubmission && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Award className="w-5 h-5 text-indigo-600" />
              <div>
                <div className="font-semibold text-sm text-slate-900">
                  Latest Submission (Attempt #{mySubmission.attempt_number})
                </div>
                <div className="text-xs text-slate-500">
                  Submitted:{" "}
                  {mySubmission.submitted_at
                    ? new Date(mySubmission.submitted_at).toLocaleString()
                    : "—"}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <span className="text-xs px-2.5 py-1 rounded-full bg-slate-100 text-slate-700 font-medium uppercase">
                {mySubmission.status}
              </span>
              {mySubmission.score !== null && (
                <span className="text-sm px-3 py-1 rounded-full bg-emerald-100 text-emerald-800 font-bold">
                  Grade: {mySubmission.score} / {assignment.max_score}
                </span>
              )}
            </div>
          </div>

          {mySubmission.teacher_feedback && (
            <div className="p-3.5 rounded-lg bg-indigo-50 border border-indigo-200 text-sm text-indigo-950">
              <div className="text-xs font-semibold text-indigo-700 mb-1">Teacher Feedback</div>
              <p className="whitespace-pre-wrap">{mySubmission.teacher_feedback}</p>
            </div>
          )}

          <div className="pt-3 border-t border-slate-100 space-y-2.5">
            <div className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
              <MessageSquare className="w-3.5 h-3.5 text-indigo-600" /> Discussion & Comments (
              {mySubmission.comments.length})
            </div>
            {mySubmission.comments.map((c) => (
              <div key={c.id} className="p-2.5 rounded-lg bg-slate-50 text-xs text-slate-700">
                <p>{c.body}</p>
                <div className="text-[10px] text-slate-400 mt-1">
                  {new Date(c.created_at).toLocaleString()}
                </div>
              </div>
            ))}
            <form onSubmit={handlePostComment} className="flex gap-2">
              <input
                value={commentBody}
                onChange={(e) => setCommentBody(e.target.value)}
                placeholder="Ask a follow-up question on this submission..."
                className="flex-1 px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
              />
              <button
                type="submit"
                className="px-3 py-1.5 bg-slate-900 text-white text-xs rounded-lg inline-flex items-center gap-1 cursor-pointer"
              >
                <Send className="w-3 h-3" /> Send
              </button>
            </form>
          </div>
        </div>
      )}

      {assignment.assignment_type === "python" && <PythonRunnerWorkspace assignment={assignment} />}
      {assignment.assignment_type === "ielts" && <IeltsSubmissionForm assignment={assignment} />}
      {assignment.assignment_type === "file_upload" && <FileSubmissionForm assignment={assignment} />}
      {assignment.assignment_type === "quiz" && (
        <QuizPlayerWorkspace assignment={assignment} onSubmitted={() => void load()} />
      )}
    </div>
  );
};
