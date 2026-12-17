import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Bell, CheckCircle2, Circle, Plus, Trash2 } from "lucide-react";
import { lmsApi, type TeacherReminder } from "../../api/endpoints";
import { formatDateTime } from "../../core/format";
import type { StudyGroup } from "../../types/lms";

export const RemindersPanel: React.FC<{ groups: StudyGroup[] }> = ({ groups }) => {
  const { t } = useTranslation("teacher");
  const [reminders, setReminders] = useState<TeacherReminder[]>([]);
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [priority, setPriority] = useState<"low" | "medium" | "high">("medium");
  const [groupId, setGroupId] = useState("");
  const [dueAt, setDueAt] = useState("");

  const load = async () => {
    const data = await lmsApi.listReminders();
    setReminders(data);
  };

  useEffect(() => {
    void load();
  }, []);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    await lmsApi.createReminder({
      title: title.trim(),
      notes: notes.trim() || undefined,
      priority,
      group_id: groupId || null,
      due_at: dueAt ? new Date(dueAt).toISOString() : null,
    });
    setTitle("");
    setNotes("");
    setDueAt("");
    await load();
  };

  const toggle = async (r: TeacherReminder) => {
    await lmsApi.updateReminder(r.id, { is_completed: !r.is_completed });
    await load();
  };

  const remove = async (id: string) => {
    await lmsApi.deleteReminder(id);
    await load();
  };

  const priorityColors = {
    low: "bg-slate-100 text-slate-600",
    medium: "bg-amber-100 text-amber-700",
    high: "bg-rose-100 text-rose-700",
  };

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col">
      <div className="flex items-center gap-2 pb-3 border-b border-slate-100">
        <Bell className="w-4 h-4 text-indigo-600" />
        <h2 className="font-semibold text-slate-900 text-sm">{t("reminders.title")}</h2>
      </div>

      <form onSubmit={handleAdd} className="mt-3 space-y-2.5">
        <input
          required
          placeholder={t("reminders.titlePlaceholder")}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
        />
        <textarea
          rows={2}
          placeholder={t("reminders.notesPlaceholder")}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg resize-none"
        />
        <div className="grid grid-cols-2 gap-2">
          <select
            value={priority}
            onChange={(e) => setPriority(e.target.value as "low" | "medium" | "high")}
            className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg"
          >
            <option value="low">{t("reminders.priority.lowOption")}</option>
            <option value="medium">{t("reminders.priority.mediumOption")}</option>
            <option value="high">{t("reminders.priority.highOption")}</option>
          </select>
          <select
            value={groupId}
            onChange={(e) => setGroupId(e.target.value)}
            className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg"
          >
            <option value="">{t("reminders.generalNote")}</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        </div>
        <div className="flex gap-2">
          <input
            type="datetime-local"
            value={dueAt}
            onChange={(e) => setDueAt(e.target.value)}
            className="flex-1 px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg"
          />
          <button
            type="submit"
            className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" /> {t("reminders.add")}
          </button>
        </div>
      </form>

      <div className="mt-4 space-y-2 max-h-96 overflow-y-auto">
        {reminders.map((r) => (
          <div
            key={r.id}
            className={`p-3 rounded-lg border text-xs flex items-start justify-between gap-2 ${
              r.is_completed ? "bg-slate-50 border-slate-200 opacity-65" : "bg-white border-slate-200"
            }`}
          >
            <div className="flex items-start gap-2 min-w-0">
              <button
                type="button"
                onClick={() => void toggle(r)}
                title={r.is_completed ? t("reminders.markIncomplete") : t("reminders.markComplete")}
                aria-label={
                  r.is_completed ? t("reminders.markIncomplete") : t("reminders.markComplete")
                }
                className="mt-0.5 text-slate-400 hover:text-emerald-600 cursor-pointer"
              >
                {r.is_completed ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                ) : (
                  <Circle className="w-4 h-4" />
                )}
              </button>
              <div className="min-w-0">
                <div className={`font-medium ${r.is_completed ? "line-through text-slate-400" : "text-slate-900"}`}>
                  {r.title}
                </div>
                {r.notes && <p className="text-slate-500 mt-0.5">{r.notes}</p>}
                <div className="flex items-center gap-2 mt-1.5">
                  <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium uppercase ${priorityColors[r.priority]}`}>
                    {t(`reminders.priority.${r.priority}`)}
                  </span>
                  {r.due_at && (
                    <span className="text-[11px] text-slate-400">
                      {t("reminders.due", { date: formatDateTime(r.due_at) })}
                    </span>
                  )}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void remove(r.id)}
              title={t("reminders.delete")}
              aria-label={t("reminders.delete")}
              className="text-slate-400 hover:text-rose-600 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        ))}
        {reminders.length === 0 && (
          <p className="text-xs text-slate-400 text-center py-6">{t("reminders.empty")}</p>
        )}
      </div>
    </div>
  );
};
