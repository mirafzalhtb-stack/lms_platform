import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Check,
  CheckCircle2,
  CreditCard,
  Download,
  Eye,
  FileSpreadsheet,
  Lock,
  Receipt,
  RefreshCw,
  Save,
  Unlock,
  Upload,
  Webhook,
  X,
} from "lucide-react";
import { getApiErrorMessage } from "../../api/client";
import {
  paymentsApi,
  type ImportedCredentialItem,
  type PaymentOverviewItem,
  type PaymentReceiptItem,
  type PaymentSettingsDTO,
} from "../../api/endpoints";
import { useToast } from "../../components/ui/ToastContext";
import { formatDateTime, formatMoney, formatNumber } from "../../core/format";

function defaultMonthStr(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export const PaymentsPanel: React.FC = () => {
  const { t } = useTranslation("payments");
  const { notify } = useToast();
  const [month, setMonth] = useState(defaultMonthStr());
  const [items, setItems] = useState<PaymentOverviewItem[]>([]);
  const [receipts, setReceipts] = useState<PaymentReceiptItem[]>([]);
  const [rejectingReceipt, setRejectingReceipt] = useState<PaymentReceiptItem | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [submittingReject, setSubmittingReject] = useState(false);
  const [previewBlob, setPreviewBlob] = useState<{ url: string; mime: string | null; title: string } | null>(null);
  const [settings, setSettings] = useState<PaymentSettingsDTO>({
    default_due_day: 15,
    auto_block_enabled: true,
    google_sheet_url: "",
    email_column: "email",
    status_column: "status",
    month_column: "month",
    amount_column: "amount",
    group_code_column: "group_code",
    payment_instructions: "",
    payment_link: "",
    webhook_secret: "",
    auto_sync_enabled: false,
    auto_sync_interval_minutes: 5,
    last_sync_error: null,
    last_synced_at: null,
    last_sync_summary: {},
  });
  const [syncing, setSyncing] = useState(false);
  const [crmSyncing, setCrmSyncing] = useState(false);
  const [crmResult, setCrmResult] = useState<Record<string, number> | null>(null);
  const [crmCredentials, setCrmCredentials] = useState<ImportedCredentialItem[]>([]);
  const [importAttendance, setImportAttendance] = useState(true);
  const [importPayments, setImportPayments] = useState(true);

  const load = async (targetMonth = month) => {
    const [cfg, overview, rcpts] = await Promise.all([
      paymentsApi.getSettings(),
      paymentsApi.getOverview(targetMonth),
      paymentsApi.listReceipts(),
    ]);
    setSettings(cfg);
    setItems(overview.items);
    setReceipts(rcpts);
  };

  useEffect(() => {
    void load(month);
  }, [month]);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await paymentsApi.updateSettings({
        default_due_day: settings.default_due_day,
        auto_block_enabled: settings.auto_block_enabled,
        google_sheet_url: settings.google_sheet_url || null,
        email_column: settings.email_column,
        status_column: settings.status_column,
        month_column: settings.month_column,
        amount_column: settings.amount_column,
        group_code_column: settings.group_code_column,
        payment_instructions: settings.payment_instructions || null,
        payment_link: settings.payment_link || null,
        webhook_secret: settings.webhook_secret || null,
        auto_sync_enabled: settings.auto_sync_enabled,
        auto_sync_interval_minutes: settings.auto_sync_interval_minutes,
      });
      notify(t("toasts.settingsSaved"), "success");
      await load(month);
    } catch (err) {
      notify(getApiErrorMessage(err, t("toasts.saveSettingsError")), "error");
    }
  };

  const handleToggleAutoSync = async (enabled: boolean, intervalMins = settings.auto_sync_interval_minutes) => {
    const next = { ...settings, auto_sync_enabled: enabled, auto_sync_interval_minutes: intervalMins };
    setSettings(next);
    try {
      await paymentsApi.updateSettings({
        default_due_day: next.default_due_day,
        auto_block_enabled: next.auto_block_enabled,
        google_sheet_url: next.google_sheet_url || null,
        email_column: next.email_column,
        status_column: next.status_column,
        month_column: next.month_column,
        amount_column: next.amount_column,
        group_code_column: next.group_code_column,
        payment_instructions: next.payment_instructions || null,
        payment_link: next.payment_link || null,
        webhook_secret: next.webhook_secret || null,
        auto_sync_enabled: enabled,
        auto_sync_interval_minutes: intervalMins,
      });
      notify(
        enabled
          ? t("toasts.autoSyncEnabled", { minutes: intervalMins })
          : t("toasts.autoSyncDisabled"),
        "success"
      );
    } catch (err) {
      notify(getApiErrorMessage(err, t("toasts.autoSyncError")), "error");
    }
  };

  const handleFullCrmImport = async () => {
    setCrmSyncing(true);
    try {
      const res = await paymentsApi.syncFullCrmSheet({
        sheet_url: settings.google_sheet_url || undefined,
        import_attendance: importAttendance,
        import_payments: importPayments,
      });
      setCrmResult(res.counts);
      setCrmCredentials(res.imported_credentials ?? []);
      notify(
        t("toasts.crmImportSuccess", {
          students: res.counts.students,
          groups: res.counts.groups,
          payments: res.counts.payments,
        }),
        "success"
      );
      await load(month);
    } catch (err) {
      notify(getApiErrorMessage(err, t("toasts.crmImportError")), "error");
    } finally {
      setCrmSyncing(false);
    }
  };

  const handleDownloadCredentialsCsv = () => {
    if (crmCredentials.length === 0) return;
    const escapeCell = (val: string) => `"${val.replace(/"/g, '""')}"`;
    const headers = [
      t("crm.colFullName"),
      t("crm.colLogin"),
      t("crm.colRole"),
      t("crm.colPasswordType"),
      t("crm.colRandomPassword"),
    ];
    const rows = crmCredentials.map((item) => [
      item.full_name,
      item.login,
      item.role,
      item.password_type === "random" ? t("crm.randomPasswordBadge") : t("crm.initialPasswordBadge"),
      item.random_password ?? "",
    ]);
    const csv =
      "\uFEFF" +
      [headers, ...rows].map((row) => row.map((cell) => escapeCell(cell)).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `crm-import-credentials-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleSyncSheet = async () => {
    setSyncing(true);
    try {
      const summary = await paymentsApi.syncGoogleSheet({
        sheet_url: settings.google_sheet_url || undefined,
        default_month: month,
      });
      notify(t("toasts.sheetSynced", { count: formatNumber(Number(summary.synced_rows ?? 0)) }), "success");
      await load(month);
    } catch (err) {
      notify(getApiErrorMessage(err, t("toasts.sheetSyncError")), "error");
    } finally {
      setSyncing(false);
    }
  };

  const handleCsvUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setSyncing(true);
    try {
      const summary = await paymentsApi.importCsv(file, month);
      notify(t("toasts.csvImported", { count: formatNumber(Number(summary.synced_rows ?? 0)) }), "success");
      await load(month);
    } catch (err) {
      notify(getApiErrorMessage(err, t("toasts.csvImportError")), "error");
    } finally {
      setSyncing(false);
      e.target.value = "";
    }
  };

  const handleApproveReceipt = async (receipt: PaymentReceiptItem) => {
    try {
      await paymentsApi.reviewReceipt(receipt.id, {
        action: "approve",
        review_note: t("receipts.defaultApproveNote"),
      });
      notify(t("toasts.receiptApproved", { name: receipt.student_name }), "success");
      await load(month);
    } catch (err) {
      notify(getApiErrorMessage(err, t("toasts.actionError")), "error");
    }
  };

  const handleSubmitReject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectingReceipt) return;
    setSubmittingReject(true);
    try {
      await paymentsApi.reviewReceipt(rejectingReceipt.id, {
        action: "reject",
        review_note: rejectReason.trim() || t("receipts.defaultRejectNote"),
      });
      notify(t("toasts.receiptRejected"), "success");
      setRejectingReceipt(null);
      setRejectReason("");
      await load(month);
    } catch (err) {
      notify(getApiErrorMessage(err, t("toasts.rejectError")), "error");
    } finally {
      setSubmittingReject(false);
    }
  };

  const openReceiptPreview = async (receipt: PaymentReceiptItem) => {
    try {
      const url = await paymentsApi.fetchReceiptBlobUrl(receipt.id);
      setPreviewBlob({
        url,
        mime: receipt.mime_type,
        title: `${receipt.student_name} — ${receipt.billing_month} (${formatMoney(Number(receipt.amount))})`,
      });
    } catch (err) {
      notify(getApiErrorMessage(err, t("toasts.openReceiptError")), "error");
    }
  };

  const statusLabel = (status: "paid" | "unpaid" | "partial" | "exempt"): string => {
    if (status === "paid") return t("table.statusPaid");
    if (status === "unpaid") return t("table.statusUnpaid");
    if (status === "partial") return t("table.statusPartial");
    return t("table.statusExempt");
  };

  const overrideLabel = (mode: "auto" | "force_unlock" | "force_lock"): string => {
    if (mode === "force_unlock") return t("table.overrideForceUnlock");
    if (mode === "force_lock") return t("table.overrideForceLock");
    return t("table.overrideAuto", { day: settings.default_due_day });
  };

  const handleStatusChange = async (
    item: PaymentOverviewItem,
    status: "paid" | "unpaid" | "partial" | "exempt"
  ) => {
    try {
      await paymentsApi.upsertRecord({
        student_id: item.student_id,
        group_id: item.group_id,
        billing_month: month,
        status,
      });
      notify(t("toasts.statusUpdated", { name: item.student_name, status: statusLabel(status) }), "success");
      await load(month);
    } catch (err) {
      notify(getApiErrorMessage(err, t("toasts.statusError")), "error");
    }
  };

  const handleOverrideChange = async (
    item: PaymentOverviewItem,
    access_override: "auto" | "force_unlock" | "force_lock"
  ) => {
    try {
      await paymentsApi.setAccessOverride(item.enrollment_id, access_override);
      notify(
        t("toasts.overrideUpdated", { name: item.student_name, mode: overrideLabel(access_override) }),
        "success"
      );
      await load(month);
    } catch (err) {
      notify(getApiErrorMessage(err, t("toasts.overrideError")), "error");
    }
  };

  const pendingCount = receipts.filter((r) => r.review_status === "pending").length;

  return (
    <div className="space-y-6">
      {/* Full Multi-Tab CRM Google Sheets Importer */}
      <div className="bg-gradient-to-r from-indigo-50 via-white to-emerald-50 border border-indigo-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-bold text-sm text-slate-900 flex items-center gap-2">
              <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
              {t("crm.title")}
            </h2>
            <p className="text-xs text-slate-600 mt-0.5">
              <code>Fanlar</code>, <code>Levellar</code>, <code>Oqituvchilar</code>,{" "}
              <code>Oquvchilar</code>, <code>Guruhlar + Raspisaniya</code>, <code>GuruhOquvchi</code>,{" "}
              <code>Davomat</code> {t("crm.and")} <code>Tolovlar</code> {t("crm.descriptionSuffix")}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-2 px-3 py-2 bg-white border border-slate-200 rounded-lg text-xs font-medium text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.auto_sync_enabled}
                onChange={(e) => void handleToggleAutoSync(e.target.checked)}
              />
              <span>{t("crm.autoSync")}</span>
              {settings.auto_sync_enabled && (
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
              )}
            </label>
            <select
              value={settings.auto_sync_interval_minutes}
              onChange={(e) =>
                void handleToggleAutoSync(settings.auto_sync_enabled, Number(e.target.value))
              }
              className="px-2.5 py-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-700"
              title={t("crm.autoSyncIntervalTitle")}
            >
              <option value={1}>{t("crm.interval1m")}</option>
              <option value={5}>{t("crm.interval5m")}</option>
              <option value={15}>{t("crm.interval15m")}</option>
              <option value={30}>{t("crm.interval30m")}</option>
              <option value={60}>{t("crm.interval60m")}</option>
            </select>
            <button
              type="button"
              disabled={crmSyncing}
              onClick={() => void handleFullCrmImport()}
              className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 shadow-xs cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${crmSyncing ? "animate-spin" : ""}`} />
              {crmSyncing ? t("crm.importing") : t("crm.importNow")}
            </button>
          </div>
        </div>

        {settings.last_sync_error && (
          <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700">
            {t("crm.lastSyncError", { error: settings.last_sync_error })}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="md:col-span-3">
            <label className="block text-[11px] font-medium text-slate-600 mb-1">
              {t("crm.sheetUrlLabel")}
            </label>
            <input
              type="url"
              placeholder={t("crm.sheetUrlPlaceholder")}
              value={settings.google_sheet_url ?? ""}
              onChange={(e) => setSettings((prev) => ({ ...prev, google_sheet_url: e.target.value }))}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white"
            />
          </div>
          <div className="md:col-span-2 text-xs text-slate-600 bg-white/80 border border-slate-200 rounded-lg px-3 py-2">
            {t("crm.passwordRuleNote")}
          </div>
          <div className="flex items-center gap-4 text-xs text-slate-700">
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={importAttendance}
                onChange={(e) => setImportAttendance(e.target.checked)}
              />
              {t("crm.importAttendance")}
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={importPayments}
                onChange={(e) => setImportPayments(e.target.checked)}
              />
              {t("crm.importPayments")}
            </label>
          </div>
        </div>

        {crmResult && (
          <div className="grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-9 gap-2 pt-2">
            {Object.entries(crmResult).map(([k, v]) => (
              <div key={k} className="bg-white border border-emerald-200 rounded-lg p-2 text-center">
                <div className="text-sm font-bold text-emerald-700">{formatNumber(v)}</div>
                <div className="text-[10px] uppercase text-slate-500">{k}</div>
              </div>
            ))}
          </div>
        )}

        {crmCredentials.length > 0 && (
          <div className="bg-white border border-indigo-200 rounded-xl overflow-hidden mt-3">
            <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 bg-indigo-50/50">
              <div className="text-xs font-semibold text-slate-900">
                {t("crm.importedUsersTitle", { count: crmCredentials.length })}
              </div>
              <button
                type="button"
                onClick={handleDownloadCredentialsCsv}
                className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" /> {t("crm.downloadCsv")}
              </button>
            </div>
            <div className="overflow-x-auto max-h-64 overflow-y-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500 uppercase border-b border-slate-200 sticky top-0">
                  <tr>
                    <th className="px-3 py-2">{t("crm.colFullName")}</th>
                    <th className="px-3 py-2">{t("crm.colLogin")}</th>
                    <th className="px-3 py-2">{t("crm.colPassword")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {crmCredentials.map((cred) => (
                    <tr key={cred.login}>
                      <td className="px-3 py-2 font-medium text-slate-900">{cred.full_name}</td>
                      <td className="px-3 py-2 font-mono text-slate-700">{cred.login}</td>
                      <td className="px-3 py-2">
                        {cred.password_type === "random" ? (
                          <span className="inline-flex items-center gap-1.5">
                            <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-800 font-medium">
                              {t("crm.randomPasswordBadge")}
                            </span>
                            {cred.random_password && (
                              <code className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-900 font-mono select-all">
                                {cred.random_password}
                              </code>
                            )}
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-700 font-medium">
                            {t("crm.initialPasswordBadge")}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Incoming Student Payment Receipts Queue */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <div className="font-semibold text-sm text-slate-900 flex items-center gap-2">
            <Receipt className="w-4 h-4 text-indigo-600" />
            {t("receipts.title")}
            {pendingCount > 0 && (
              <span className="px-2 py-0.5 rounded-full text-xs bg-amber-100 text-amber-800 font-bold">
                {t("receipts.pendingBadge", { count: pendingCount })}
              </span>
            )}
          </div>
        </div>

        <div className="divide-y divide-slate-100">
          {receipts.map((r) => (
            <div key={r.id} className="p-4 flex flex-wrap items-center justify-between gap-4 text-xs">
              <div className="space-y-0.5">
                <div className="font-semibold text-slate-900">
                  {r.student_name}{" "}
                  <span className="font-normal text-slate-400">({r.student_email})</span>
                </div>
                <div className="text-slate-600">
                  <strong>{formatMoney(Number(r.amount))}</strong> • {r.billing_month} •{" "}
                  {r.group_name} • {t("receipts.methodLabel")}{" "}
                  <span className="uppercase">{r.payment_method}</span>
                  {r.reference_id && (
                    <>
                      {" "}
                      • {t("receipts.refLabel")} <code>{r.reference_id}</code>
                    </>
                  )}
                </div>
                {r.student_note && (
                  <div className="text-slate-500">
                    {t("receipts.noteLabel", { note: r.student_note })}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {r.has_file && (
                  <button
                    type="button"
                    onClick={() => void openReceiptPreview(r)}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Eye className="w-3.5 h-3.5" /> {t("receipts.viewReceipt")}
                  </button>
                )}

                {r.review_status === "pending" ? (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleApproveReceipt(r)}
                      className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Check className="w-3.5 h-3.5" /> {t("receipts.approve")}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRejectingReceipt(r);
                        setRejectReason("");
                      }}
                      className="px-3 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-medium inline-flex items-center gap-1 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" /> {t("receipts.reject")}
                    </button>
                  </>
                ) : (
                  <span
                    className={`px-2.5 py-1 rounded-full font-semibold uppercase text-[11px] ${
                      r.review_status === "approved"
                        ? "bg-emerald-100 text-emerald-700"
                        : "bg-rose-100 text-rose-700"
                    }`}
                  >
                    {r.review_status === "approved" ? t("receipts.approved") : t("receipts.rejected")}
                  </span>
                )}
              </div>
            </div>
          ))}
          {receipts.length === 0 && (
            <div className="p-6 text-center text-xs text-slate-400">{t("receipts.empty")}</div>
          )}
        </div>
      </div>

      {/* Policy, Student Payment Details, Google Sheets & Webhook */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <form
          onSubmit={handleSaveSettings}
          className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <h2 className="font-semibold text-sm text-slate-900 flex items-center gap-2">
              <Lock className="w-4 h-4 text-indigo-600" /> {t("settings.title")}
            </h2>
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.auto_block_enabled}
                onChange={(e) =>
                  setSettings((prev) => ({ ...prev, auto_block_enabled: e.target.checked }))
                }
              />
              {t("settings.autoBlockOn")}
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                {t("settings.dueDayLabel")}
              </label>
              <input
                type="number"
                min={1}
                max={28}
                value={settings.default_due_day}
                onChange={(e) =>
                  setSettings((prev) => ({ ...prev, default_due_day: Number(e.target.value) }))
                }
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                {t("settings.paymentLinkLabel")}
              </label>
              <input
                type="url"
                placeholder={t("settings.paymentLinkPlaceholder")}
                value={settings.payment_link ?? ""}
                onChange={(e) =>
                  setSettings((prev) => ({ ...prev, payment_link: e.target.value }))
                }
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1 flex items-center gap-1">
              <CreditCard className="w-3.5 h-3.5 text-indigo-600" /> {t("settings.instructionsLabel")}
            </label>
            <textarea
              rows={2}
              placeholder={t("settings.instructionsPlaceholder")}
              value={settings.payment_instructions ?? ""}
              onChange={(e) =>
                setSettings((prev) => ({ ...prev, payment_instructions: e.target.value }))
              }
              className="w-full p-2.5 border border-slate-300 rounded-lg text-xs"
            />
          </div>

          <div className="pt-3 border-t border-slate-100 space-y-2.5">
            <div className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
              <FileSpreadsheet className="w-4 h-4 text-emerald-600" /> {t("settings.sheetDbUrl")}
            </div>
            <input
              type="url"
              placeholder={t("settings.sheetDbPlaceholder")}
              value={settings.google_sheet_url ?? ""}
              onChange={(e) =>
                setSettings((prev) => ({ ...prev, google_sheet_url: e.target.value }))
              }
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
            />
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              {(
                [
                  ["email_column", t("settings.colEmail")],
                  ["status_column", t("settings.colStatus")],
                  ["month_column", t("settings.colMonth")],
                  ["amount_column", t("settings.colAmount")],
                  ["group_code_column", t("settings.colGroup")],
                ] as const
              ).map(([key, label]) => (
                <div key={key}>
                  <label className="block text-[10px] text-slate-400 mb-0.5">{label}</label>
                  <input
                    value={settings[key]}
                    onChange={(e) => setSettings((prev) => ({ ...prev, [key]: e.target.value }))}
                    className="w-full px-2 py-1.5 border border-slate-300 rounded text-xs font-mono"
                  />
                </div>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap gap-2 pt-2">
            <button
              type="submit"
              className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" /> {t("settings.saveBtn")}
            </button>
            <button
              type="button"
              disabled={syncing}
              onClick={() => void handleSyncSheet()}
              className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
              {t("settings.syncSheetBtn")}
            </button>
            <label className="px-3.5 py-2 bg-white border border-slate-300 hover:border-indigo-400 text-slate-700 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer">
              <Upload className="w-3.5 h-3.5" /> {t("settings.importCsvBtn")}
              <input type="file" accept=".csv" className="hidden" onChange={handleCsvUpload} />
            </label>
          </div>
        </form>

        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="space-y-2">
            <h3 className="font-semibold text-sm text-slate-900 flex items-center gap-1.5">
              <Webhook className="w-4 h-4 text-indigo-600" /> {t("webhook.title")}
            </h3>
            <p className="text-xs text-slate-600">{t("webhook.description")}</p>
            <pre className="bg-slate-950 text-emerald-300 p-3 rounded-lg text-[11px] overflow-x-auto">
{`POST /api/v1/webhooks/payments
Header: X-Payment-Secret: ${settings.webhook_secret || "..."}
Body: {
  "student_email": "ali@lms.com",
  "group_code": "PY-A1",
  "billing_month": "${month}",
  "amount": 500000,
  "status": "paid"
}`}
            </pre>
          </div>

          {settings.last_synced_at && (
            <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 space-y-1">
              <div className="font-semibold flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4" /> {t("webhook.lastSyncTitle")}{" "}
                {formatDateTime(settings.last_synced_at)}
              </div>
              <div>
                {t("webhook.lastSyncStats", {
                  synced: formatNumber(Number(settings.last_sync_summary.synced_rows ?? 0)),
                  paid: formatNumber(Number(settings.last_sync_summary.paid_or_exempt ?? 0)),
                  unpaid: formatNumber(Number(settings.last_sync_summary.unpaid_or_partial ?? 0)),
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Student Monthly Payment Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="font-semibold text-sm text-slate-800">
            {t("table.title", { count: items.length })}
          </div>
          <div className="flex items-center gap-2 text-xs">
            <span className="text-slate-500">{t("table.billingMonth")}</span>
            <input
              type="month"
              value={month}
              onChange={(e) => setMonth(e.target.value)}
              className="px-2.5 py-1 border border-slate-300 rounded-lg text-xs"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 uppercase border-b border-slate-200">
              <tr>
                <th className="px-4 py-3">{t("table.colStudent")}</th>
                <th className="px-4 py-3">{t("table.colGroup")}</th>
                <th className="px-4 py-3">{t("table.colPayment", { month })}</th>
                <th className="px-4 py-3">{t("table.colOverride")}</th>
                <th className="px-4 py-3">{t("table.colLiveAccess")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((item) => (
                <tr key={item.enrollment_id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-3">
                    <div className="font-medium text-slate-900">{item.student_name}</div>
                    <div className="text-[11px] text-slate-400">{item.student_email}</div>
                  </td>
                  <td className="px-4 py-3">
                    <span className="font-medium text-slate-700">{item.group_name}</span>
                    <div className="text-[11px] font-mono text-slate-400">{item.group_code}</div>
                  </td>
                  <td className="px-4 py-3">
                    <select
                      value={item.payment_status}
                      onChange={(e) =>
                        void handleStatusChange(
                          item,
                          e.target.value as "paid" | "unpaid" | "partial" | "exempt"
                        )
                      }
                      className={`px-2.5 py-1 rounded-md border font-medium text-xs ${
                        item.payment_status === "paid" || item.payment_status === "exempt"
                          ? "bg-emerald-50 border-emerald-300 text-emerald-700"
                          : "bg-amber-50 border-amber-300 text-amber-800"
                      }`}
                    >
                      <option value="paid">{t("table.statusPaid")}</option>
                      <option value="unpaid">{t("table.statusUnpaid")}</option>
                      <option value="partial">{t("table.statusPartial")}</option>
                      <option value="exempt">{t("table.statusExempt")}</option>
                    </select>
                    {item.source && (
                      <div className="text-[10px] text-slate-400 mt-0.5">
                        {t("table.viaSource", { source: item.source })}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <select
                      value={item.access_override}
                      onChange={(e) =>
                        void handleOverrideChange(
                          item,
                          e.target.value as "auto" | "force_unlock" | "force_lock"
                        )
                      }
                      className="px-2.5 py-1 rounded-md border border-slate-300 bg-white text-xs"
                    >
                      <option value="auto">
                        {t("table.overrideAuto", { day: settings.default_due_day })}
                      </option>
                      <option value="force_unlock">{t("table.overrideForceUnlock")}</option>
                      <option value="force_lock">{t("table.overrideForceLock")}</option>
                    </select>
                  </td>
                  <td className="px-4 py-3">
                    {item.is_currently_blocked ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-rose-100 text-rose-700 font-semibold">
                        <Lock className="w-3 h-3" /> {t("table.blocked")}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-700 font-semibold">
                        <Unlock className="w-3 h-3" /> {t("table.open")}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
              {items.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-slate-400">
                    {t("table.empty")}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Reject Receipt Form Modal (replaces native JS prompt) */}
      {rejectingReceipt && (
        <div className="fixed inset-0 bg-slate-900/60 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full overflow-hidden shadow-xl">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="font-semibold text-sm text-slate-900">{t("rejectModal.title")}</h3>
              <button
                type="button"
                onClick={() => setRejectingReceipt(null)}
                title={t("rejectModal.close")}
                aria-label={t("rejectModal.close")}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSubmitReject} className="p-5 space-y-4">
              <div className="text-xs text-slate-600 bg-slate-50 p-3 rounded-lg border border-slate-200">
                <div className="font-semibold text-slate-900">{rejectingReceipt.student_name}</div>
                <div>
                  {formatMoney(Number(rejectingReceipt.amount))} • {rejectingReceipt.billing_month}
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-700">
                  {t("rejectModal.reasonLabel")}
                </label>
                <div className="flex flex-wrap gap-1.5 pb-1">
                  {[
                    t("rejectModal.presetBlurry"),
                    t("rejectModal.presetIncomplete"),
                    t("rejectModal.presetWrongMonth"),
                  ].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setRejectReason(preset)}
                      className="text-[11px] px-2 py-1 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 cursor-pointer"
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <textarea
                  rows={3}
                  required
                  maxLength={500}
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  placeholder={t("rejectModal.placeholder")}
                  className="w-full p-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-rose-500"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setRejectingReceipt(null)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                >
                  {t("rejectModal.cancel")}
                </button>
                <button
                  type="submit"
                  disabled={submittingReject}
                  className="px-4 py-2 bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white rounded-lg text-xs font-semibold cursor-pointer"
                >
                  {submittingReject ? t("rejectModal.submitting") : t("rejectModal.submit")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Receipt Preview Modal */}
      {previewBlob && (
        <div className="fixed inset-0 bg-slate-900/60 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-2xl w-full overflow-hidden shadow-xl">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <span className="font-semibold text-sm text-slate-900">{previewBlob.title}</span>
              <button
                type="button"
                onClick={() => {
                  URL.revokeObjectURL(previewBlob.url);
                  setPreviewBlob(null);
                }}
                title={t("previewModal.close")}
                aria-label={t("previewModal.close")}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4 bg-slate-100 flex justify-center max-h-[75vh] overflow-auto">
              {previewBlob.mime === "application/pdf" ? (
                <iframe
                  title={t("previewModal.pdfTitle")}
                  src={previewBlob.url}
                  className="w-full h-[65vh] border-0"
                />
              ) : (
                <img
                  src={previewBlob.url}
                  alt={t("previewModal.imgAlt")}
                  className="max-w-full rounded-lg"
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
