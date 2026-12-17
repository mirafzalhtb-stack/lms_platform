import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import { FileText, Send, Trash2 } from "lucide-react";
import { lmsApi, type AssignmentDetail } from "../../../api/endpoints";
import { FileDropzone } from "../../../components/viewers/FileDropzone";

export const FileSubmissionForm: React.FC<{ assignment: AssignmentDetail }> = ({ assignment }) => {
  const { t } = useTranslation("student");
  const [files, setFiles] = useState<File[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const handleSubmit = async () => {
    if (files.length === 0) return;
    setSubmitting(true);
    try {
      await lmsApi.submitFiles(assignment.id, files);
      setSubmitted(true);
      setFiles([]);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
      {submitted && (
        <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-4 py-2.5 text-sm text-emerald-700">
          {t("fileSubmission.submittedSuccess")}
        </div>
      )}

      <FileDropzone
        accept=".pdf,.docx,.jpg,.jpeg,.png"
        multiple
        helperText={t("fileSubmission.helperText")}
        onFilesSelected={(selected) => setFiles((prev) => [...prev, ...selected])}
      />

      {files.length > 0 && (
        <div className="space-y-2">
          {files.map((f, idx) => (
            <div
              key={`${f.name}-${idx}`}
              className="flex items-center justify-between px-3 py-2 bg-slate-50 rounded-lg text-sm"
            >
              <span className="flex items-center gap-2 truncate">
                <FileText className="w-4 h-4 text-indigo-600" /> {f.name}
              </span>
              <button
                type="button"
                onClick={() => setFiles((prev) => prev.filter((_, i) => i !== idx))}
                title={t("fileSubmission.removeFile")}
                aria-label={t("fileSubmission.removeFile")}
                className="text-slate-400 hover:text-rose-600 cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="flex justify-end">
        <button
          type="button"
          disabled={files.length === 0 || submitting}
          onClick={() => void handleSubmit()}
          className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-lg text-sm font-medium inline-flex items-center gap-2 cursor-pointer"
        >
          <Send className="w-4 h-4" />{" "}
          {submitting ? t("fileSubmission.submitting") : t("fileSubmission.submitButton")}
        </button>
      </div>
    </div>
  );
};
