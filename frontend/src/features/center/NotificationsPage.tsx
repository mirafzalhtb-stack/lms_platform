import React, { useEffect, useState } from "react";
import { Bell, CheckCheck, Megaphone, Send, Trash2 } from "lucide-react";
import { getApiErrorMessage } from "../../api/client";
import { centerApi, lmsApi, type AnnouncementItem } from "../../api/endpoints";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../components/ui/ToastContext";
import type { StudyGroup } from "../../types/lms";

export const NotificationsPage: React.FC = () => {
  const { user } = useAuth();
  const { notify } = useToast();
  const isAdmin = user?.role === "super_admin" || user?.role === "admin";
  const isTeacher = user?.role === "teacher";
  const canPost = isAdmin || isTeacher;

  const [items, setItems] = useState<AnnouncementItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [groups, setGroups] = useState<StudyGroup[]>([]);

  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [priority, setPriority] = useState<"normal" | "important" | "urgent">("normal");
  const [targetScope, setTargetScope] = useState<"all" | "students" | "teachers" | "group">(
    isTeacher ? "group" : "all"
  );
  const [targetGroupId, setTargetGroupId] = useState("");
  const [posting, setPosting] = useState(false);

  const load = async () => {
    const [res, grps] = await Promise.all([
      centerApi.listAnnouncements(),
      canPost ? lmsApi.listMyGroups().catch(() => []) : Promise.resolve([]),
    ]);
    setItems(res.items);
    setUnreadCount(res.unread_count);
    if (canPost) {
      setGroups(grps);
      if (!targetGroupId && grps.length > 0) setTargetGroupId(grps[0].id);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setPosting(true);
    try {
      await centerApi.createAnnouncement({
        title: title.trim(),
        body: body.trim(),
        priority,
        target_scope: isTeacher ? "group" : targetScope,
        target_group_id: (isTeacher || targetScope === "group") ? targetGroupId || null : null,
      });
      setTitle("");
      setBody("");
      notify("Bildirishnoma yuborildi!", "success");
      await load();
    } catch (err) {
      notify(getApiErrorMessage(err, "E'lon yuborib bo'lmadi."), "error");
    } finally {
      setPosting(false);
    }
  };

  const handleMarkRead = async (id: string) => {
    await centerApi.markAnnouncementRead(id);
    await load();
  };

  const handleMarkAllRead = async () => {
    await centerApi.markAllAnnouncementsRead();
    notify("Barcha bildirishnomalar o'qildi deb belgilandi.", "success");
    await load();
  };

  const handleDelete = async (id: string) => {
    try {
      await centerApi.deleteAnnouncement(id);
      notify("E'lon o'chirildi.", "success");
      await load();
    } catch (err) {
      notify(getApiErrorMessage(err, "O'chirib bo'lmadi."), "error");
    }
  };

  return (
    <div className="max-w-5xl mx-auto space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
            <Bell className="w-6 h-6 text-indigo-600" />
            Bildirishnomalar va E&apos;lonlar
          </h1>
          <p className="text-xs text-slate-500">
            Markaz yangiliklari, Mock imtihon sanalari va guruh e&apos;lonlari
          </p>
        </div>
        {unreadCount > 0 && (
          <button
            type="button"
            onClick={() => void handleMarkAllRead()}
            className="px-3.5 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <CheckCheck className="w-3.5 h-3.5" /> Barchasini o&apos;qildi ({unreadCount})
          </button>
        )}
      </div>

      {canPost && (
        <form
          onSubmit={handleCreate}
          className="bg-white border border-indigo-200 rounded-xl p-5 space-y-3 shadow-xs"
        >
          <div className="font-semibold text-sm text-slate-900 flex items-center gap-2">
            <Megaphone className="w-4 h-4 text-indigo-600" /> Yangi e&apos;lon yuborish
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {isAdmin && (
              <select
                value={targetScope}
                onChange={(e) => setTargetScope(e.target.value as "all" | "students" | "teachers" | "group")}
                className="px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
              >
                <option value="all">Hammaga (Barcha foydalanuvchilar)</option>
                <option value="students">Faqat talabalarga</option>
                <option value="teachers">Faqat ustozlarga</option>
                <option value="group">Muayyan guruhga</option>
              </select>
            )}
            {(isTeacher || targetScope === "group") && (
              <select
                required
                value={targetGroupId}
                onChange={(e) => setTargetGroupId(e.target.value)}
                className="px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
              >
                <option value="">Guruhni tanlang...</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} ({g.code})
                  </option>
                ))}
              </select>
            )}
            <select
              value={priority}
              onChange={(e) => setPriority(e.target.value as "normal" | "important" | "urgent")}
              className="px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
            >
              <option value="normal">Oddiy e&apos;lon</option>
              <option value="important">Muhim</option>
              <option value="urgent">Shoshilinch</option>
            </select>
          </div>
          <input
            required
            placeholder="Sarlavha (masalan: Yakshanba kuni Mock IELTS imtihoni)"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
          />
          <textarea
            required
            rows={3}
            placeholder="E'lon matnini kiriting..."
            value={body}
            onChange={(e) => setBody(e.target.value)}
            className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
          />
          <button
            type="submit"
            disabled={posting}
            className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" /> {posting ? "Yuborilmoqda..." : "E'lon qilish"}
          </button>
        </form>
      )}

      <div className="space-y-3">
        {items.map((a) => (
          <div
            key={a.id}
            className={`bg-white border rounded-xl p-4 space-y-2 transition ${
              !a.is_read ? "border-indigo-400 ring-1 ring-indigo-100" : "border-slate-200"
            }`}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                {!a.is_read && <span className="w-2 h-2 rounded-full bg-indigo-600" />}
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                    a.priority === "urgent"
                      ? "bg-rose-100 text-rose-700"
                      : a.priority === "important"
                        ? "bg-amber-100 text-amber-800"
                        : "bg-slate-100 text-slate-600"
                  }`}
                >
                  {a.priority === "urgent" ? "Shoshilinch" : a.priority === "important" ? "Muhim" : "E'lon"}
                </span>
                <span className="text-[11px] px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 font-medium">
                  {a.target_group_name
                    ? `Guruh: ${a.target_group_name}`
                    : a.target_scope === "students"
                      ? "Talabalar"
                      : a.target_scope === "teachers"
                        ? "Ustozlar"
                        : "Hammaga"}
                </span>
                <h3 className="font-semibold text-sm text-slate-900">{a.title}</h3>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {!a.is_read && (
                  <button
                    type="button"
                    onClick={() => void handleMarkRead(a.id)}
                    className="text-xs text-indigo-600 hover:underline cursor-pointer"
                  >
                    O&apos;qildi
                  </button>
                )}
                {(isAdmin || (isTeacher && a.created_by_id === user?.id)) && (
                  <button
                    type="button"
                    onClick={() => void handleDelete(a.id)}
                    className="text-slate-400 hover:text-rose-600 cursor-pointer"
                    title="O'chirish"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
            <p className="text-xs text-slate-700 whitespace-pre-wrap leading-relaxed">{a.body}</p>
            <div className="text-[11px] text-slate-400">
              {a.created_by_name} • {new Date(a.created_at).toLocaleString()}
            </div>
          </div>
        ))}
        {items.length === 0 && (
          <div className="bg-white border border-dashed border-slate-300 rounded-xl p-10 text-center text-sm text-slate-400">
            Hali bildirishnomalar yo&apos;q.
          </div>
        )}
      </div>
    </div>
  );
};
