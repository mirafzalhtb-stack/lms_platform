import React, { useEffect, useState } from "react";
import { Check, ClipboardList, FileText, Plus, Send, X } from "lucide-react";
import { getApiErrorMessage } from "../../api/client";
import {
  centerApi,
  lmsApi,
  type StudentRequestItem,
  type StudentRequestType,
} from "../../api/endpoints";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../components/ui/ToastContext";
import type { StudyGroup } from "../../types/lms";

const REQUEST_TYPE_LABELS: Record<StudentRequestType, { label: string; hint: string; badge: string }> = {
  freeze: {
    label: "Muzlatish (Ta'til)",
    hint: "Kasallik yoki safar sabab darslarni vaqtincha muzlatish",
    badge: "bg-sky-100 text-sky-800",
  },
  group_transfer: {
    label: "Guruh / Vaqt almashtirish",
    hint: "Boshqa vaqtdagi yoki darajadagi guruhga o'tish so'rovi",
    badge: "bg-indigo-100 text-indigo-800",
  },
  support_class: {
    label: "Qo'shimcha dars (Support)",
    hint: "Tushunmagan mavzu bo'yicha ustoz/support bilan qo'shimcha mashg'ulot",
    badge: "bg-emerald-100 text-emerald-800",
  },
  payment_extension: {
    label: "To'lov muddatini uzaytirish",
    hint: "To'lovni bir necha kunga kechiktirib, darslarni ochiq qoldirish",
    badge: "bg-amber-100 text-amber-800",
  },
  certificate: {
    label: "Sertifikat / Ma'lumotnoma",
    hint: "Kurs yoki level tugaganligi haqida sertifikat olish",
    badge: "bg-purple-100 text-purple-800",
  },
  other: {
    label: "Boshqa murojaat",
    hint: "Ma'muriyat yoki ustozga umumiy murojaat",
    badge: "bg-slate-100 text-slate-700",
  },
};

export const RequestsPage: React.FC = () => {
  const { user } = useAuth();
  const { notify } = useToast();
  const isStudent = user?.role === "student";
  const isAdmin = user?.role === "super_admin" || user?.role === "admin";
  const isTeacher = user?.role === "teacher";

  const [requests, setRequests] = useState<StudentRequestItem[]>([]);
  const [groups, setGroups] = useState<StudyGroup[]>([]);
  const [statusTab, setStatusTab] = useState<"all" | "pending" | "approved" | "rejected">(
    isStudent ? "all" : "pending"
  );

  // Student create form state
  const [showForm, setShowForm] = useState(isStudent);
  const [reqType, setReqType] = useState<StudentRequestType>("support_class");
  const [groupId, setGroupId] = useState("");
  const [title, setTitle] = useState("");
  const [details, setDetails] = useState("");
  const [desiredDate, setDesiredDate] = useState("");
  const [extraDays, setExtraDays] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Review modal state (replaces JS prompt)
  const [reviewing, setReviewing] = useState<{
    item: StudentRequestItem;
    action: "approve" | "reject";
  } | null>(null);
  const [reviewNote, setReviewNote] = useState("");
  const [submittingReview, setSubmittingReview] = useState(false);

  const load = async () => {
    const [reqs, grps] = await Promise.all([
      centerApi.listRequests(statusTab === "all" ? undefined : { status: statusTab }),
      isStudent ? lmsApi.listMyGroups().catch(() => []) : Promise.resolve([]),
    ]);
    setRequests(reqs);
    if (isStudent) {
      setGroups(grps);
      if (!groupId && grps.length > 0) setGroupId(grps[0].id);
    }
  };

  useEffect(() => {
    void load();
  }, [statusTab]);

  const handleSubmitRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await centerApi.createRequest({
        request_type: reqType,
        group_id: groupId || null,
        title: title.trim() || REQUEST_TYPE_LABELS[reqType].label,
        details: details.trim(),
        desired_date: desiredDate || null,
        extra_days: extraDays ? Number(extraDays) : null,
      });
      setTitle("");
      setDetails("");
      setDesiredDate("");
      setExtraDays("");
      notify("Arizangiz muvaffaqiyatli yuborildi!", "success");
      await load();
    } catch (err) {
      notify(getApiErrorMessage(err, "Arizani yuborib bo'lmadi."), "error");
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewing) return;
    setSubmittingReview(true);
    try {
      const res = await centerApi.reviewRequest(reviewing.item.id, {
        action: reviewing.action,
        review_note: reviewNote.trim() || undefined,
      });
      notify(
        reviewing.action === "approve"
          ? res.auto_unlocked
            ? "Ariza tasdiqlandi va talabaning darslari avtomatik ochildi!"
            : "Ariza tasdiqlandi."
          : "Ariza rad etildi.",
        "success"
      );
      setReviewing(null);
      setReviewNote("");
      await load();
    } catch (err) {
      notify(getApiErrorMessage(err, "Amalni bajarib bo'lmadi."), "error");
    } finally {
      setSubmittingReview(false);
    }
  };

  const canReviewItem = (item: StudentRequestItem) => {
    if (item.status !== "pending") return false;
    if (isAdmin) return true;
    if (isTeacher && item.request_type === "support_class") return true;
    return false;
  };

  return (
    <div className="max-w-6xl mx-auto space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
            <ClipboardList className="w-6 h-6 text-indigo-600" />
            Talabalar arizalari va murojaatlari
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {isStudent
              ? "Muzlatish, guruh almashtirish, support dars, to'lov muddatini uzaytirish yoki sertifikat so'rovi yuboring."
              : "Talabalardan kelgan so'rovlarni ko'rib chiqing, tasdiqlang yoki izoh bilan javob bering."}
          </p>
        </div>

        {isStudent && (
          <button
            type="button"
            onClick={() => setShowForm((v) => !v)}
            className="px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            {showForm ? <X className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
            {showForm ? "Formani yopish" : "Yangi ariza yuborish"}
          </button>
        )}
      </div>

      {/* Student Request Submission Form */}
      {isStudent && showForm && (
        <form
          onSubmit={handleSubmitRequest}
          className="bg-white border border-indigo-200 rounded-xl p-5 space-y-4 shadow-xs"
        >
          <div className="font-semibold text-sm text-slate-900">Yangi ariza yaratish</div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
            {(Object.keys(REQUEST_TYPE_LABELS) as StudentRequestType[]).map((key) => {
              const meta = REQUEST_TYPE_LABELS[key];
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setReqType(key)}
                  className={`p-2.5 rounded-lg border text-left text-xs transition cursor-pointer ${
                    reqType === key
                      ? "bg-indigo-600 text-white border-indigo-600"
                      : "bg-slate-50 text-slate-700 border-slate-200 hover:border-indigo-300"
                  }`}
                >
                  <div className="font-semibold leading-tight">{meta.label}</div>
                </button>
              );
            })}
          </div>
          <p className="text-xs text-slate-500">{REQUEST_TYPE_LABELS[reqType].hint}</p>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">Guruh</label>
              <select
                value={groupId}
                onChange={(e) => setGroupId(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
              >
                <option value="">Umumiy (barcha guruhlar)</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} ({g.code})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">
                Sana (ixtiyoriy)
              </label>
              <input
                type="date"
                value={desiredDate}
                onChange={(e) => setDesiredDate(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
              />
            </div>
            {(reqType === "freeze" || reqType === "payment_extension") && (
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">
                  Necha kunga (1–60)
                </label>
                <input
                  type="number"
                  min={1}
                  max={60}
                  placeholder="Masalan: 7"
                  value={extraDays}
                  onChange={(e) => setExtraDays(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                />
              </div>
            )}
          </div>

          <input
            required
            placeholder="Qisqacha sarlavha (masalan: Kechki 18:00 guruhga o'tish)"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
          />
          <textarea
            required
            rows={3}
            placeholder="Sabab va batafsil izohingizni yozing..."
            value={details}
            onChange={(e) => setDetails(e.target.value)}
            className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
          />

          <button
            type="submit"
            disabled={submitting}
            className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" /> {submitting ? "Yuborilmoqda..." : "Arizani yuborish"}
          </button>
        </form>
      )}

      {/* Filter Tabs & Requests Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center gap-1.5">
          {(
            [
              ["pending", "Kutilmoqda"],
              ["approved", "Tasdiqlangan"],
              ["rejected", "Rad etilgan"],
              ["all", "Hammasi"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setStatusTab(key)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                statusTab === key
                  ? "bg-blue-600 text-white"
                  : "bg-slate-100 text-slate-600 hover:bg-slate-200"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="divide-y divide-slate-100">
          {requests.map((r) => {
            const typeMeta = REQUEST_TYPE_LABELS[r.request_type] ?? REQUEST_TYPE_LABELS.other;
            return (
              <div key={r.id} className="p-4 flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                <div className="space-y-1.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`px-2 py-0.5 rounded-md text-[11px] font-semibold ${typeMeta.badge}`}>
                      {typeMeta.label}
                    </span>
                    <span className="font-semibold text-sm text-slate-900">{r.title}</span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                        r.status === "approved"
                          ? "bg-emerald-100 text-emerald-700"
                          : r.status === "rejected"
                            ? "bg-rose-100 text-rose-700"
                            : "bg-amber-100 text-amber-800"
                      }`}
                    >
                      {r.status === "approved"
                        ? "Tasdiqlangan"
                        : r.status === "rejected"
                          ? "Rad etilgan"
                          : "Kutilmoqda"}
                    </span>
                  </div>
                  <p className="text-xs text-slate-700 whitespace-pre-wrap">{r.details}</p>
                  <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500">
                    {!isStudent && (
                      <span>
                        Talaba: <strong className="text-slate-700">{r.student_name}</strong>
                      </span>
                    )}
                    {r.group_name && <span>Guruh: {r.group_name}</span>}
                    {r.desired_date && <span>Sana: {r.desired_date}</span>}
                    {r.extra_days && <span>Muddat: {r.extra_days} kun</span>}
                    <span>Yuborildi: {new Date(r.created_at).toLocaleString()}</span>
                  </div>
                  {r.review_note && (
                    <div className="text-xs p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-slate-700">
                      <strong>Javob ({r.reviewed_by_name ?? "Ma'muriyat"}):</strong> {r.review_note}
                    </div>
                  )}
                </div>

                {canReviewItem(r) && (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setReviewing({ item: r, action: "approve" });
                        setReviewNote("");
                      }}
                      className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Check className="w-3.5 h-3.5" /> Tasdiqlash
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setReviewing({ item: r, action: "reject" });
                        setReviewNote("");
                      }}
                      className="px-3 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" /> Rad etish
                    </button>
                  </div>
                )}
              </div>
            );
          })}
          {requests.length === 0 && (
            <div className="p-10 text-center text-sm text-slate-400 flex flex-col items-center gap-2">
              <FileText className="w-8 h-8 text-slate-300" />
              <span>Ushbu bo&apos;limda arizalar yo&apos;q.</span>
            </div>
          )}
        </div>
      </div>

      {/* Review Modal */}
      {reviewing && (
        <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
          <form
            onSubmit={handleSubmitReview}
            className="bg-white rounded-2xl max-w-md w-full p-5 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-sm text-slate-900">
                {reviewing.action === "approve" ? "Arizani tasdiqlash" : "Arizani rad etish"}
              </h3>
              <button
                type="button"
                onClick={() => setReviewing(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="text-xs text-slate-600 bg-slate-50 p-3 rounded-lg border border-slate-200">
              <div className="font-semibold text-slate-900">{reviewing.item.student_name}</div>
              <div>{reviewing.item.title}</div>
              {reviewing.action === "approve" && reviewing.item.request_type === "payment_extension" && (
                <div className="mt-1.5 text-emerald-700 font-medium">
                  Tasdiqlanganda talabaning guruh darslari avtomatik ochiladi (Force Unlock).
                </div>
              )}
            </div>
            <textarea
              rows={3}
              required={reviewing.action === "reject"}
              placeholder="Talabaga ko'rinadigan javob / izoh..."
              value={reviewNote}
              onChange={(e) => setReviewNote(e.target.value)}
              className="w-full p-2.5 border border-slate-300 rounded-lg text-xs"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReviewing(null)}
                className="px-3.5 py-1.5 rounded-lg bg-slate-100 text-slate-700 text-xs font-medium cursor-pointer"
              >
                Bekor qilish
              </button>
              <button
                type="submit"
                disabled={submittingReview}
                className={`px-4 py-1.5 rounded-lg text-white text-xs font-semibold cursor-pointer ${
                  reviewing.action === "approve"
                    ? "bg-emerald-600 hover:bg-emerald-700"
                    : "bg-rose-600 hover:bg-rose-700"
                }`}
              >
                {submittingReview ? "Saqlanmoqda..." : "Tasdiqlash"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
