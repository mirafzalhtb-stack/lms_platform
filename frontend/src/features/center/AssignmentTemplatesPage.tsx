import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { BookMarked, CopyPlus, Search, Trash2, X } from "lucide-react";
import { getApiErrorMessage } from "../../api/client";
import { centerApi, lmsApi, type AssignmentTemplateItem } from "../../api/endpoints";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../components/ui/ToastContext";
import type { AssignmentType, StudyGroup } from "../../types/lms";

export const AssignmentTemplatesPage: React.FC = () => {
  const { t } = useTranslation("center");
  const { user } = useAuth();
  const { notify } = useToast();
  const [templates, setTemplates] = useState<AssignmentTemplateItem[]>([]);
  const [groups, setGroups] = useState<StudyGroup[]>([]);
  const [typeFilter, setTypeFilter] = useState<"" | AssignmentType>("");
  const [search, setSearch] = useState("");

  const [assigning, setAssigning] = useState<AssignmentTemplateItem | null>(null);
  const [targetGroupId, setTargetGroupId] = useState("");
  const [dueAt, setDueAt] = useState("");
  const [customTitle, setCustomTitle] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const load = async () => {
    const [tpls, grps] = await Promise.all([
      centerApi.listTemplates(typeFilter ? { assignment_type: typeFilter } : undefined),
      lmsApi.listMyGroups(),
    ]);
    setTemplates(tpls);
    setGroups(grps);
    if (!targetGroupId && grps.length > 0) setTargetGroupId(grps[0].id);
  };

  useEffect(() => {
    void load();
  }, [typeFilter]);

  const handleAssign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assigning || !targetGroupId) return;
    setSubmitting(true);
    try {
      await centerApi.assignTemplateToGroup(assigning.id, {
        group_id: targetGroupId,
        due_at: dueAt ? new Date(dueAt).toISOString() : null,
        custom_title: customTitle.trim() || null,
      });
      notify(t("templates.toasts.assigned"), "success");
      setAssigning(null);
      setCustomTitle("");
      setDueAt("");
    } catch (err) {
      notify(getApiErrorMessage(err, t("templates.toasts.assignError")), "error");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await centerApi.deleteTemplate(id);
      notify(t("templates.toasts.deleted"), "success");
      await load();
    } catch (err) {
      notify(getApiErrorMessage(err, t("templates.toasts.deleteError")), "error");
    }
  };

  const typeLabel = (assignmentType: string): string => {
    if (assignmentType === "file_upload") return t("templates.filters.file_upload");
    if (assignmentType === "python") return t("templates.filters.python");
    if (assignmentType === "ielts") return t("templates.filters.ielts");
    return assignmentType;
  };

  const visible = templates.filter((tpl) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      tpl.title.toLowerCase().includes(q) ||
      (tpl.subject ?? "").toLowerCase().includes(q) ||
      (tpl.instructions ?? "").toLowerCase().includes(q)
    );
  });

  return (
    <div className="max-w-6xl mx-auto space-y-5">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
          <BookMarked className="w-6 h-6 text-indigo-600" />
          {t("templates.title")}
        </h1>
        <p className="text-xs text-slate-500 mt-0.5">{t("templates.subtitle")}</p>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              ["", t("templates.filters.all")],
              ["file_upload", t("templates.filters.file_upload")],
              ["python", t("templates.filters.python")],
              ["ielts", t("templates.filters.ielts")],
            ] as const
          ).map(([val, label]) => (
            <button
              key={val}
              type="button"
              onClick={() => setTypeFilter(val)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                typeFilter === val
                  ? "bg-indigo-600 text-white"
                  : "bg-slate-100 text-slate-600 hover:bg-slate-200"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="relative min-w-[220px]">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t("templates.searchPlaceholder")}
            className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {visible.map((tpl) => (
          <div
            key={tpl.id}
            className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col justify-between gap-3"
          >
            <div className="space-y-1.5">
              <div className="flex items-start justify-between gap-2">
                <div className="font-semibold text-sm text-slate-900">{tpl.title}</div>
                <span className="px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 text-[10px] font-bold uppercase shrink-0">
                  {typeLabel(tpl.assignment_type)}
                </span>
              </div>
              {tpl.instructions && (
                <p className="text-xs text-slate-600 line-clamp-2">{tpl.instructions}</p>
              )}
              <div className="text-[11px] text-slate-400 flex flex-wrap gap-2">
                {tpl.subject && <span>{t("templates.subjectLabel", { subject: tpl.subject })}</span>}
                <span>{t("templates.maxScoreLabel", { score: tpl.max_score })}</span>
                <span>
                  {t("templates.gradingModeLabel", {
                    mode:
                      tpl.grading_mode === "auto"
                        ? t("templates.gradingAuto")
                        : t("templates.gradingManual"),
                  })}
                </span>
                {tpl.created_by_name && (
                  <span>{t("templates.authorLabel", { author: tpl.created_by_name })}</span>
                )}
              </div>
            </div>

            <div className="flex items-center justify-between pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => {
                  setAssigning(tpl);
                  setCustomTitle(tpl.title);
                }}
                className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <CopyPlus className="w-3.5 h-3.5" /> {t("templates.assignToGroupBtn")}
              </button>
              {(user?.role === "super_admin" || tpl.created_by_id === user?.id) && (
                <button
                  type="button"
                  onClick={() => void handleDelete(tpl.id)}
                  className="p-1.5 text-slate-400 hover:text-rose-600 cursor-pointer"
                  title={t("templates.deleteTitle")}
                  aria-label={t("templates.deleteTitle")}
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        ))}
        {visible.length === 0 && (
          <div className="md:col-span-2 bg-white border border-dashed border-slate-300 rounded-xl p-10 text-center text-sm text-slate-400">
            {t("templates.empty")}
          </div>
        )}
      </div>

      {assigning && (
        <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
          <form
            onSubmit={handleAssign}
            className="bg-white rounded-2xl max-w-md w-full p-5 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-sm text-slate-900">{t("templates.modal.title")}</h3>
              <button
                type="button"
                onClick={() => setAssigning(null)}
                title={t("templates.modal.close")}
                aria-label={t("templates.modal.close")}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">
                {t("templates.modal.groupLabel")}
              </label>
              <select
                required
                value={targetGroupId}
                onChange={(e) => setTargetGroupId(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
              >
                <option value="">{t("templates.modal.selectGroup")}</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} ({g.code})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">
                {t("templates.modal.titleLabel")}
              </label>
              <input
                value={customTitle}
                onChange={(e) => setCustomTitle(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">
                {t("templates.modal.dueAtLabel")}
              </label>
              <input
                type="datetime-local"
                value={dueAt}
                onChange={(e) => setDueAt(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setAssigning(null)}
                className="px-3.5 py-1.5 rounded-lg bg-slate-100 text-slate-700 text-xs font-medium cursor-pointer"
              >
                {t("templates.modal.cancel")}
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer"
              >
                {submitting ? t("templates.modal.submitting") : t("templates.modal.submit")}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
