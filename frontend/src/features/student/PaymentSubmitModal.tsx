import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { CreditCard, ExternalLink, Receipt, Send, UploadCloud, X } from "lucide-react";
import { getApiErrorMessage } from "../../api/client";
import { paymentsApi, type StudentPaymentInfoDTO } from "../../api/endpoints";
import { useToast } from "../../components/ui/ToastContext";
import { formatMoney } from "../../core/format";
import type { StudyGroup } from "../../types/lms";
import { safeHttpUrl } from "../../utils/sanitize";

interface PaymentSubmitModalProps {
  groups: StudyGroup[];
  defaultGroupId?: string;
  onClose: () => void;
  onSubmitted?: () => void;
}

export const PaymentSubmitModal: React.FC<PaymentSubmitModalProps> = ({
  groups,
  defaultGroupId,
  onClose,
  onSubmitted,
}) => {
  const { t } = useTranslation("student");
  const { notify } = useToast();
  const [info, setInfo] = useState<StudentPaymentInfoDTO | null>(null);
  const [groupId, setGroupId] = useState(defaultGroupId ?? groups[0]?.id ?? "");
  const [billingMonth, setBillingMonth] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  });
  const [amount, setAmount] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("click");
  const [referenceId, setReferenceId] = useState("");
  const [note, setNote] = useState("");
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const loadInfo = async () => {
    const data = await paymentsApi.getStudentPaymentInfo();
    setInfo(data);
    setBillingMonth(data.current_month);
  };

  useEffect(() => {
    void loadInfo();
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!amount) return;
    setSubmitting(true);
    try {
      const form = new FormData();
      form.append("billing_month", billingMonth);
      form.append("amount", amount);
      form.append("payment_method", paymentMethod);
      if (groupId) form.append("group_id", groupId);
      if (referenceId.trim()) form.append("reference_id", referenceId.trim());
      if (note.trim()) form.append("student_note", note.trim());
      if (receiptFile) form.append("receipt_file", receiptFile);

      await paymentsApi.submitStudentReceipt(form);
      notify(t("paymentModal.toastSubmitted"), "success");
      setAmount("");
      setReferenceId("");
      setNote("");
      setReceiptFile(null);
      await loadInfo();
      onSubmitted?.();
    } catch (err) {
      notify(getApiErrorMessage(err, t("paymentModal.toastSubmitError")), "error");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden shadow-xl">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <h2 className="font-semibold text-slate-900 flex items-center gap-2">
            <Receipt className="w-5 h-5 text-indigo-600" />
            {t("paymentModal.title")}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("paymentModal.close")}
            title={t("paymentModal.close")}
            className="text-slate-400 hover:text-slate-700 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-5">
          {(info?.payment_instructions || info?.payment_link) && (
            <div className="p-4 rounded-xl bg-indigo-50 border border-indigo-200 space-y-2 text-xs">
              <div className="font-semibold text-indigo-900 flex items-center gap-1.5">
                <CreditCard className="w-4 h-4" />{" "}
                {t("paymentModal.paymentDetailsTitle", { dueDay: info.default_due_day })}
              </div>
              {info.payment_instructions && (
                <p className="text-indigo-950 whitespace-pre-wrap">{info.payment_instructions}</p>
              )}
              {safeHttpUrl(info.payment_link) && (
                <a
                  href={safeHttpUrl(info.payment_link)!}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-indigo-700 font-semibold underline"
                >
                  {t("paymentModal.onlinePaymentLink")} <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  {t("paymentModal.groupLabel")}
                </label>
                <select
                  value={groupId}
                  onChange={(e) => setGroupId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                >
                  <option value="">{t("paymentModal.allMyGroups")}</option>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name} ({g.code})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  {t("paymentModal.billingMonthLabel")}
                </label>
                <input
                  type="month"
                  required
                  value={billingMonth}
                  onChange={(e) => setBillingMonth(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  {t("paymentModal.amountLabel")}
                </label>
                <input
                  type="number"
                  required
                  min={1}
                  placeholder="500000"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  {t("paymentModal.paymentMethodLabel")}
                </label>
                <select
                  value={paymentMethod}
                  onChange={(e) => setPaymentMethod(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                >
                  <option value="click">{t("paymentModal.methods.click")}</option>
                  <option value="payme">{t("paymentModal.methods.payme")}</option>
                  <option value="uzum">{t("paymentModal.methods.uzum")}</option>
                  <option value="card_transfer">{t("paymentModal.methods.cardTransfer")}</option>
                  <option value="cash">{t("paymentModal.methods.cash")}</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  {t("paymentModal.referenceIdLabel")}
                </label>
                <input
                  placeholder={t("paymentModal.optionalPlaceholder")}
                  value={referenceId}
                  onChange={(e) => setReferenceId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                {t("paymentModal.receiptUploadLabel")}
              </label>
              <label className="flex items-center justify-center gap-2 p-4 border-2 border-dashed border-slate-300 hover:border-indigo-400 rounded-xl cursor-pointer text-xs text-slate-600 bg-slate-50">
                <UploadCloud className="w-4 h-4 text-indigo-600" />
                <span>{receiptFile ? receiptFile.name : t("paymentModal.receiptDropzoneText")}</span>
                <input
                  type="file"
                  accept=".jpg,.jpeg,.png,.pdf"
                  className="hidden"
                  onChange={(e) => setReceiptFile(e.target.files?.[0] ?? null)}
                />
              </label>
            </div>

            <input
              placeholder={t("paymentModal.notePlaceholder")}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
            />

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={submitting}
                className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-lg text-sm font-medium inline-flex items-center gap-2 cursor-pointer"
              >
                <Send className="w-4 h-4" />{" "}
                {submitting ? t("paymentModal.submitting") : t("paymentModal.submitButton")}
              </button>
            </div>
          </form>

          {info && info.receipts.length > 0 && (
            <div className="pt-4 border-t border-slate-200 space-y-2">
              <div className="text-xs font-semibold text-slate-700">
                {t("paymentModal.historyTitle")}
              </div>
              <div className="space-y-1.5">
                {info.receipts.map((r) => (
                  <div
                    key={r.id}
                    className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 flex items-center justify-between text-xs"
                  >
                    <div>
                      <div className="font-medium text-slate-900">
                        {r.billing_month} • {formatMoney(r.amount)} ({r.group_name})
                      </div>
                      {r.review_note && (
                        <div className="text-[11px] text-slate-500">
                          {t("paymentModal.adminNotePrefix", { note: r.review_note })}
                        </div>
                      )}
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full font-semibold text-[10px] uppercase ${
                        r.review_status === "approved"
                          ? "bg-emerald-100 text-emerald-700"
                          : r.review_status === "rejected"
                            ? "bg-rose-100 text-rose-700"
                            : "bg-amber-100 text-amber-800"
                      }`}
                    >
                      {r.review_status === "approved"
                        ? t("paymentModal.status.approved")
                        : r.review_status === "rejected"
                          ? t("paymentModal.status.rejected")
                          : t("paymentModal.status.pending")}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
