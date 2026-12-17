import React, { useEffect, useState } from "react";
import { BookMarked, CopyPlus, Search, Trash2, X } from "lucide-react";
import { getApiErrorMessage } from "../../api/client";
import { centerApi, lmsApi, type AssignmentTemplateItem } from "../../api/endpoints";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../components/ui/ToastContext";
import type { AssignmentType, StudyGroup } from "../../types/lms";

export const AssignmentTemplatesPage: React.FC = () => {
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
      notify("Topshiriq tanlangan guruhga muvaffaqiyatli biriktirildi!", "success");
      setAssigning(null);
      setCustomTitle("");
      setDueAt("");
    } catch (err) {
      notify(getApiErrorMessage(err, "Biriktirib bo'lmadi."), "error");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await centerApi.deleteTemplate(id);
      notify("Shablon o'chirildi.", "success");
      await load();
    } catch (err) {
      notify(getApiErrorMessage(err, "O'chirib bo'lmadi."), "error");
    }
  };

  const visible = templates.filter((t) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      t.title.toLowerCase().includes(q) ||
      (t.subject ?? "").toLowerCase().includes(q) ||
      (t.instructions ?? "").toLowerCase().includes(q)
    );
  });

  return (
    <div className="max-w-6xl mx-auto space-y-5">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
          <BookMarked className="w-6 h-6 text-indigo-600" />
          Topshiriqlar bazasi (Qayta ishlatiladigan kutubxona)
        </h1>
        <p className="text-xs text-slate-500 mt-0.5">
          Guruh ichidagi istalgan topshiriqni &quot;Bazaga saqlash&quot; tugmasi bilan bu yerga qo&apos;shing va
          boshqa guruhlarga 1 bosishda biriktiring.
        </p>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              ["", "Barchasi"],
              ["file_upload", "Fayl topshiriq"],
              ["python", "Python"],
              ["ielts", "IELTS"],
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
            placeholder="Nomi yoki fan bo'yicha qidirish..."
            className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {visible.map((t) => (
          <div
            key={t.id}
            className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col justify-between gap-3"
          >
            <div className="space-y-1.5">
              <div className="flex items-start justify-between gap-2">
                <div className="font-semibold text-sm text-slate-900">{t.title}</div>
                <span className="px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 text-[10px] font-bold uppercase shrink-0">
                  {t.assignment_type}
                </span>
              </div>
              {t.instructions && (
                <p className="text-xs text-slate-600 line-clamp-2">{t.instructions}</p>
              )}
              <div className="text-[11px] text-slate-400 flex flex-wrap gap-2">
                {t.subject && <span>Fan: {t.subject}</span>}
                <span>Maks. ball: {t.max_score}</span>
                <span>Usul: {t.grading_mode === "auto" ? "Avtomatik" : "Qo'lda"}</span>
                {t.created_by_name && <span>Muallif: {t.created_by_name}</span>}
              </div>
            </div>

            <div className="flex items-center justify-between pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => {
                  setAssigning(t);
                  setCustomTitle(t.title);
                }}
                className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <CopyPlus className="w-3.5 h-3.5" /> Guruhga biriktirish
              </button>
              {(user?.role === "super_admin" || t.created_by_id === user?.id) && (
                <button
                  type="button"
                  onClick={() => void handleDelete(t.id)}
                  className="p-1.5 text-slate-400 hover:text-rose-600 cursor-pointer"
                  title="O'chirish"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        ))}
        {visible.length === 0 && (
          <div className="md:col-span-2 bg-white border border-dashed border-slate-300 rounded-xl p-10 text-center text-sm text-slate-400">
            Bazaga hali topshiriq saqlanmagan. Guruh ichidagi &quot;Assignments&quot; bo&apos;limidan istalgan
            topshiriqni saqlashingiz mumkin.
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
              <h3 className="font-semibold text-sm text-slate-900">Topshiriqni guruhga biriktirish</h3>
              <button
                type="button"
                onClick={() => setAssigning(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">Guruh</label>
              <select
                required
                value={targetGroupId}
                onChange={(e) => setTargetGroupId(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
              >
                <option value="">Guruhni tanlang...</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} ({g.code})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">Topshiriq nomi</label>
              <input
                value={customTitle}
                onChange={(e) => setCustomTitle(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">
                Topshirish muddati (ixtiyoriy)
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
                Bekor qilish
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer"
              >
                {submitting ? "Biriktirilmoqda..." : "Biriktirish"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
