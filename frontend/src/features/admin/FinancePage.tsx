import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Banknote,
  BarChart3,
  Check,
  Copy,
  Download,
  FileSpreadsheet,
  History,
  Percent,
  RefreshCw,
  Search,
  TrendingUp,
  Users,
  Wallet,
  X,
} from "lucide-react";
import { getApiErrorMessage } from "../../api/client";
import {
  adminApi,
  financeApi,
  type AdminGroupItem,
  type DebtorItem,
  type FinanceSummaryResponse,
  type StudentFinanceHistoryResponse,
} from "../../api/endpoints";
import { useToast } from "../../components/ui/ToastContext";

export function formatUzs(amount: number | null | undefined): string {
  const num = Number(amount ?? 0);
  if (!Number.isFinite(num)) return "0 so'm";
  const rounded = Math.round(num);
  const sign = rounded < 0 ? "-" : "";
  const formatted = Math.abs(rounded)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  return `${sign}${formatted} so'm`;
}

function getCurrentMonthStr(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

function shiftMonthStr(ym: string, delta: number): string {
  const [yStr, mStr] = ym.split("-");
  const idx = Number(yStr) * 12 + (Number(mStr) - 1) + delta;
  const y = Math.floor(idx / 12);
  const m = (idx % 12) + 1;
  return `${y}-${String(m).padStart(2, "0")}`;
}

function formatDateShort(iso: string | null | undefined): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleDateString("uz-UZ", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  } catch {
    return iso.slice(0, 10);
  }
}

export const FinancePage: React.FC = () => {
  const { notify } = useToast();
  const curMonth = useMemo(() => getCurrentMonthStr(), []);

  const [fromMonth, setFromMonth] = useState(() => shiftMonthStr(curMonth, -5));
  const [toMonth, setToMonth] = useState(curMonth);

  const [summary, setSummary] = useState<FinanceSummaryResponse | null>(null);
  const [debtors, setDebtors] = useState<DebtorItem[]>([]);
  const [debtorsTotal, setDebtorsTotal] = useState(0);
  const [groups, setGroups] = useState<AdminGroupItem[]>([]);
  const [loadingSummary, setLoadingSummary] = useState(false);
  const [loadingDebtors, setLoadingDebtors] = useState(false);
  const [exporting, setExporting] = useState<string | null>(null);

  // Debtors filters
  const [filterGroupId, setFilterGroupId] = useState("");
  const [filterMinDebt, setFilterMinDebt] = useState("");
  const [filterMonthsOverdue, setFilterMonthsOverdue] = useState("");
  const [filterSearch, setFilterSearch] = useState("");
  const [copiedPhoneId, setCopiedPhoneId] = useState<string | null>(null);

  // Student history drawer
  const [drawerStudentId, setDrawerStudentId] = useState<string | null>(null);
  const [drawerData, setDrawerData] = useState<StudentFinanceHistoryResponse | null>(null);
  const [drawerLoading, setDrawerLoading] = useState(false);

  const loadSummary = async (f = fromMonth, t = toMonth) => {
    setLoadingSummary(true);
    try {
      const data = await financeApi.getSummary({ from: f, to: t });
      setSummary(data);
    } catch (err) {
      notify(getApiErrorMessage(err, "Moliyaviy hisobotni yuklab bo'lmadi."), "error");
    } finally {
      setLoadingSummary(false);
    }
  };

  const loadDebtors = async () => {
    setLoadingDebtors(true);
    try {
      const data = await financeApi.getDebtors({
        group_id: filterGroupId || undefined,
        min_debt: filterMinDebt ? Number(filterMinDebt) : undefined,
        months_overdue: filterMonthsOverdue ? Number(filterMonthsOverdue) : undefined,
        search: filterSearch.trim() || undefined,
      });
      setDebtors(data.items);
      setDebtorsTotal(data.total_debt);
    } catch (err) {
      notify(getApiErrorMessage(err, "Qarzdorlar ro'yxatini yuklab bo'lmadi."), "error");
    } finally {
      setLoadingDebtors(false);
    }
  };

  useEffect(() => {
    void adminApi
      .listGroups()
      .then(setGroups)
      .catch(() => undefined);
    void loadSummary();
    void loadDebtors();
  }, []);

  const handleApplyRange = (e: React.FormEvent) => {
    e.preventDefault();
    if (fromMonth > toMonth) {
      notify("Boshlanish oyi tugash oyidan katta bo'lishi mumkin emas.", "error");
      return;
    }
    void loadSummary(fromMonth, toMonth);
  };

  const handlePresetMonths = (count: number) => {
    const end = curMonth;
    const start = shiftMonthStr(end, -(count - 1));
    setFromMonth(start);
    setToMonth(end);
    void loadSummary(start, end);
  };

  const handleFilterDebtors = (e: React.FormEvent) => {
    e.preventDefault();
    void loadDebtors();
  };

  const handleCopyPhone = async (key: string, phone: string | null) => {
    if (!phone) {
      notify("Telefon raqami kiritilmagan.", "error");
      return;
    }
    try {
      await navigator.clipboard.writeText(phone);
      setCopiedPhoneId(key);
      notify(`Nusxalandi: ${phone}`, "success");
      setTimeout(() => setCopiedPhoneId((prev) => (prev === key ? null : prev)), 2000);
    } catch {
      notify("Telefon raqamini nusxalab bo'lmadi.", "error");
    }
  };

  const openStudentDrawer = async (studentId: string) => {
    setDrawerStudentId(studentId);
    setDrawerData(null);
    setDrawerLoading(true);
    try {
      const data = await financeApi.getStudentHistory(studentId);
      setDrawerData(data);
    } catch (err) {
      notify(getApiErrorMessage(err, "Talaba moliyaviy tarixini yuklab bo'lmadi."), "error");
      setDrawerStudentId(null);
    } finally {
      setDrawerLoading(false);
    }
  };

  const handleExportSummary = async (fmt: "csv" | "xlsx") => {
    setExporting(`summary-${fmt}`);
    try {
      await financeApi.exportSummary(fmt, { from: fromMonth, to: toMonth });
      notify(`Moliyaviy hisobot (${fmt.toUpperCase()}) yuklab olindi.`, "success");
    } catch (err) {
      notify(getApiErrorMessage(err, "Eksport qilishda xatolik yuz berdi."), "error");
    } finally {
      setExporting(null);
    }
  };

  const handleExportDebtors = async (fmt: "csv" | "xlsx") => {
    setExporting(`debtors-${fmt}`);
    try {
      await financeApi.exportDebtors(fmt, {
        group_id: filterGroupId || undefined,
        min_debt: filterMinDebt ? Number(filterMinDebt) : undefined,
        months_overdue: filterMonthsOverdue ? Number(filterMonthsOverdue) : undefined,
        search: filterSearch.trim() || undefined,
      });
      notify(`Qarzdorlar ro'yxati (${fmt.toUpperCase()}) yuklab olindi.`, "success");
    } catch (err) {
      notify(getApiErrorMessage(err, "Eksport qilishda xatolik yuz berdi."), "error");
    } finally {
      setExporting(null);
    }
  };

  const maxMonthVal = useMemo(() => {
    if (!summary?.by_month.length) return 1;
    return Math.max(
      1,
      ...summary.by_month.map((m) => Math.max(m.expected, m.collected))
    );
  }, [summary]);

  const maxGroupVal = useMemo(() => {
    if (!summary?.by_group.length) return 1;
    return Math.max(
      1,
      ...summary.by_group.map((g) => Math.max(g.expected, g.collected))
    );
  }, [summary]);

  const cm = summary?.current_month;

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2.5">
            <Wallet className="w-6 h-6 text-emerald-600" />
            Moliya &amp; Qarzdorlik hisoboti
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Oylik tushumlar, qarzdor talabalar, guruh va o'qituvchilar kesimidagi moliyaviy tahlil (UZS).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              void loadSummary();
              void loadDebtors();
            }}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingSummary || loadingDebtors ? "animate-spin" : ""}`} />
            Yangilash
          </button>
          <button
            type="button"
            disabled={exporting !== null}
            onClick={() => void handleExportSummary("xlsx")}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50 cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            Hisobot XLSX
          </button>
          <button
            type="button"
            disabled={exporting !== null}
            onClick={() => void handleExportSummary("csv")}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 disabled:opacity-50 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Hisobot CSV
          </button>
        </div>
      </div>

      {/* 4 KPI Cards for Current Month */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Shu oy kutilayotgan ({cm?.month ?? curMonth})</span>
            <Banknote className="w-4 h-4 text-blue-500" />
          </div>
          <div className="text-xl font-bold text-slate-900 mt-2">
            {formatUzs(cm?.expected)}
          </div>
          <div className="text-[11px] text-slate-400 mt-1">
            Faol talabalar: {summary?.totals.active_students ?? 0} ta
          </div>
        </div>

        <div className="bg-white border border-emerald-200/80 rounded-xl p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-emerald-700">
            <span>Shu oy yig'ilgan</span>
            <TrendingUp className="w-4 h-4 text-emerald-600" />
          </div>
          <div className="text-xl font-bold text-emerald-700 mt-2">
            {formatUzs(cm?.collected)}
          </div>
          <div className="text-[11px] text-emerald-600/80 mt-1">
            Ortiqcha to'lov (kredit): {formatUzs(cm?.credit)}
          </div>
        </div>

        <div className="bg-white border border-rose-200/80 rounded-xl p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-rose-700">
            <span>Shu oy qarzdorlik</span>
            <AlertTriangle className="w-4 h-4 text-rose-600" />
          </div>
          <div className="text-xl font-bold text-rose-700 mt-2">
            {formatUzs(cm?.debt)}
          </div>
          <div className="text-[11px] text-rose-600/80 mt-1">
            Jami qarzdorlar ({summary?.from_month ?? ""}..): {summary?.totals.debtors_count ?? 0} ta
          </div>
        </div>

        <div className="bg-white border border-indigo-200/80 rounded-xl p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-indigo-700">
            <span>Yig'im ko'rsatkichi</span>
            <Percent className="w-4 h-4 text-indigo-600" />
          </div>
          <div className="text-xl font-bold text-indigo-700 mt-2">
            {cm ? `${cm.collection_rate_pct.toFixed(1)}%` : "0.0%"}
          </div>
          <div className="w-full h-1.5 bg-slate-100 rounded-full mt-2 overflow-hidden">
            <div
              className="h-full bg-indigo-600 rounded-full transition-all"
              style={{ width: `${Math.min(100, cm?.collection_rate_pct ?? 0)}%` }}
            />
          </div>
        </div>
      </div>

      {/* Period Filter + Monthly Expected vs Collected Bar Chart */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-semibold text-slate-900 flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-indigo-600" />
              Oylar bo'yicha tushum (Kutilayotgan va Yig'ilgan)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Davr bo'yicha jami kutilayotgan: <strong>{formatUzs(summary?.totals.expected)}</strong> •
              Yig'ilgan: <strong className="text-emerald-700">{formatUzs(summary?.totals.collected)}</strong> •
              Qarz: <strong className="text-rose-700">{formatUzs(summary?.totals.debt)}</strong>
            </p>
          </div>
          <form onSubmit={handleApplyRange} className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 text-xs">
              {[3, 6, 12].map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => handlePresetMonths(n)}
                  className="px-2 py-1 rounded border border-slate-200 hover:bg-slate-100 text-slate-600 cursor-pointer"
                >
                  {n} oy
                </button>
              ))}
            </div>
            <input
              type="month"
              value={fromMonth}
              onChange={(e) => setFromMonth(e.target.value)}
              className="px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs"
            />
            <span className="text-xs text-slate-400">—</span>
            <input
              type="month"
              value={toMonth}
              onChange={(e) => setToMonth(e.target.value)}
              className="px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs"
            />
            <button
              type="submit"
              className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-medium cursor-pointer"
            >
              Ko'rsatish
            </button>
          </form>
        </div>

        {/* Legend */}
        <div className="flex items-center gap-4 text-xs text-slate-600">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-xs bg-slate-300 inline-block" /> Kutilayotgan
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 rounded-xs bg-emerald-500 inline-block" /> Yig'ilgan
          </span>
        </div>

        {/* Bar Chart */}
        {loadingSummary && !summary ? (
          <div className="py-12 text-center text-sm text-slate-400">Yuklanmoqda...</div>
        ) : !summary || summary.by_month.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-400">
            Tanlangan davrda moliyaviy ma'lumotlar yo'q.
          </div>
        ) : (
          <div className="overflow-x-auto pb-2">
            <div
              className="flex items-end gap-4 min-w-[480px] h-56 pt-6 px-2 border-b border-slate-200"
            >
              {summary.by_month.map((m) => {
                const expPct = Math.max(2, Math.round((m.expected / maxMonthVal) * 100));
                const colPct = Math.max(m.collected > 0 ? 2 : 0, Math.round((m.collected / maxMonthVal) * 100));
                return (
                  <div
                    key={m.month}
                    className="flex-1 min-w-[60px] flex flex-col items-center gap-1.5 h-full justify-end group"
                    title={`${m.month}\nKutilayotgan: ${formatUzs(m.expected)}\nYig'ilgan: ${formatUzs(m.collected)}\nQarz: ${formatUzs(m.debt)}\nYig'im: ${m.collection_rate_pct}%`}
                  >
                    <div className="text-[10px] font-medium text-slate-500 group-hover:text-slate-900">
                      {m.collection_rate_pct.toFixed(0)}%
                    </div>
                    <div className="w-full flex items-end justify-center gap-1.5 flex-1">
                      <div
                        className="w-5 sm:w-7 bg-slate-300 group-hover:bg-slate-400 rounded-t transition-all"
                        style={{ height: `${expPct}%` }}
                      />
                      <div
                        className="w-5 sm:w-7 bg-emerald-500 group-hover:bg-emerald-600 rounded-t transition-all"
                        style={{ height: `${colPct}%` }}
                      />
                    </div>
                    <div className="text-[11px] font-mono text-slate-600 pt-1">{m.month}</div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Revenue by Group (Chart + Table) & Revenue by Teacher */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <h2 className="font-semibold text-sm text-slate-900">
              Guruhlar bo'yicha daromad ({summary?.by_group.length ?? 0})
            </h2>
            <span className="text-xs text-slate-500">
              {summary?.from_month} — {summary?.to_month}
            </span>
          </div>
          {!summary || summary.by_group.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-400">Guruhlar topilmadi.</div>
          ) : (
            <div className="divide-y divide-slate-100">
              {/* Visual Mini Chart for top groups */}
              <div className="p-4 space-y-2.5 bg-slate-50/50">
                {summary.by_group.slice(0, 6).map((g) => {
                  const expW = Math.round((g.expected / maxGroupVal) * 100);
                  const colW = Math.round((g.collected / maxGroupVal) * 100);
                  return (
                    <div key={`bar-${g.group_id}`} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium text-slate-700 truncate">
                          {g.group_name}{" "}
                          <span className="text-slate-400 font-mono">({g.group_code})</span>
                        </span>
                        <span className="text-slate-600 shrink-0 ml-2">
                          <strong className="text-emerald-700">{formatUzs(g.collected)}</strong> /{" "}
                          {formatUzs(g.expected)}
                        </span>
                      </div>
                      <div className="h-2.5 bg-slate-200/70 rounded-full overflow-hidden relative">
                        <div
                          className="h-full bg-slate-300 rounded-full absolute inset-y-0 left-0"
                          style={{ width: `${expW}%` }}
                        />
                        <div
                          className="h-full bg-emerald-500 rounded-full absolute inset-y-0 left-0"
                          style={{ width: `${colW}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Group Revenue Table */}
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 text-slate-500 uppercase text-[10px]">
                    <tr>
                      <th className="text-left px-4 py-2.5 font-semibold">Guruh</th>
                      <th className="text-right px-3 py-2.5 font-semibold">Talaba</th>
                      <th className="text-right px-3 py-2.5 font-semibold">Kutilayotgan</th>
                      <th className="text-right px-3 py-2.5 font-semibold">Yig'ilgan</th>
                      <th className="text-right px-3 py-2.5 font-semibold">Qarz</th>
                      <th className="text-right px-4 py-2.5 font-semibold">%</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {summary.by_group.map((g) => (
                      <tr key={g.group_id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-2.5">
                          <div className="font-medium text-slate-900">{g.group_name}</div>
                          <div className="text-[10px] text-slate-400">
                            {g.monthly_fee !== null ? `${formatUzs(g.monthly_fee)} / oy` : "Narx belgilanmagan"}
                          </div>
                        </td>
                        <td className="text-right px-3 py-2.5 text-slate-600">{g.students}</td>
                        <td className="text-right px-3 py-2.5 text-slate-700">{formatUzs(g.expected)}</td>
                        <td className="text-right px-3 py-2.5 font-medium text-emerald-700">
                          {formatUzs(g.collected)}
                        </td>
                        <td className="text-right px-3 py-2.5 font-medium text-rose-700">
                          {g.debt > 0 ? formatUzs(g.debt) : "—"}
                        </td>
                        <td className="text-right px-4 py-2.5">
                          <span
                            className={`px-1.5 py-0.5 rounded font-medium ${
                              g.collection_rate_pct >= 90
                                ? "bg-emerald-50 text-emerald-700"
                                : g.collection_rate_pct >= 60
                                  ? "bg-amber-50 text-amber-700"
                                  : "bg-rose-50 text-rose-700"
                            }`}
                          >
                            {g.collection_rate_pct.toFixed(0)}%
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* Revenue by Teacher */}
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <h2 className="font-semibold text-sm text-slate-900 flex items-center gap-1.5">
              <Users className="w-4 h-4 text-indigo-600" />
              O'qituvchilar kesimida ({summary?.by_teacher.length ?? 0})
            </h2>
          </div>
          {!summary || summary.by_teacher.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-400">Ma'lumot yo'q.</div>
          ) : (
            <div className="divide-y divide-slate-100 overflow-y-auto max-h-[520px]">
              {summary.by_teacher.map((t) => (
                <div key={t.teacher_id} className="p-4 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-medium text-sm text-slate-900 truncate">{t.teacher_name}</div>
                    <span className="text-[11px] font-semibold text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded-full shrink-0">
                      {t.collection_rate_pct.toFixed(0)}%
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {t.group_count} ta guruh • {t.students} ta talaba
                  </div>
                  <div className="grid grid-cols-3 gap-2 pt-1 text-[11px]">
                    <div>
                      <div className="text-slate-400">Kutilayotgan</div>
                      <div className="font-medium text-slate-700">{formatUzs(t.expected)}</div>
                    </div>
                    <div>
                      <div className="text-slate-400">Yig'ilgan</div>
                      <div className="font-semibold text-emerald-700">{formatUzs(t.collected)}</div>
                    </div>
                    <div>
                      <div className="text-slate-400">Qarz</div>
                      <div className="font-semibold text-rose-700">{formatUzs(t.debt)}</div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Debtors Table Section */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-semibold text-slate-900 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-600" />
              Qarzdorlar ro'yxati ({debtors.length})
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Jami filtrlangan qarz: <strong className="text-rose-700">{formatUzs(debtorsTotal)}</strong>
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={exporting !== null}
              onClick={() => void handleExportDebtors("xlsx")}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50 cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              XLSX
            </button>
            <button
              type="button"
              disabled={exporting !== null}
              onClick={() => void handleExportDebtors("csv")}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 disabled:opacity-50 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              CSV
            </button>
          </div>
        </div>

        {/* Filters */}
        <form
          onSubmit={handleFilterDebtors}
          className="p-4 bg-slate-50/70 border-b border-slate-200 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3"
        >
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Talaba, telefon, guruh..."
              value={filterSearch}
              onChange={(e) => setFilterSearch(e.target.value)}
              className="w-full pl-8 pr-3 py-2 bg-white border border-slate-300 rounded-lg text-xs"
            />
          </div>
          <select
            value={filterGroupId}
            onChange={(e) => setFilterGroupId(e.target.value)}
            className="px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs"
          >
            <option value="">Barcha guruhlar</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name} ({g.code})
              </option>
            ))}
          </select>
          <input
            type="number"
            min={0}
            step={50000}
            placeholder="Min qarz (so'm)"
            value={filterMinDebt}
            onChange={(e) => setFilterMinDebt(e.target.value)}
            className="px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs"
          />
          <input
            type="number"
            min={1}
            placeholder="Min to'lanmagan oylar"
            value={filterMonthsOverdue}
            onChange={(e) => setFilterMonthsOverdue(e.target.value)}
            className="px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs"
          />
          <button
            type="submit"
            className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-medium cursor-pointer"
          >
            Filtrlash
          </button>
        </form>

        {/* Debtors Table */}
        <div className="overflow-x-auto">
          {loadingDebtors ? (
            <div className="p-10 text-center text-sm text-slate-400">Yuklanmoqda...</div>
          ) : debtors.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-400">
              Hozircha qarzdor talabalar topilmadi.
            </div>
          ) : (
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-slate-500 uppercase text-[10px]">
                <tr>
                  <th className="text-left px-4 py-2.5 font-semibold">Talaba</th>
                  <th className="text-left px-3 py-2.5 font-semibold">Telefon</th>
                  <th className="text-left px-3 py-2.5 font-semibold">Guruh</th>
                  <th className="text-left px-3 py-2.5 font-semibold">To'lanmagan oylar</th>
                  <th className="text-right px-3 py-2.5 font-semibold">Jami qarz</th>
                  <th className="text-left px-3 py-2.5 font-semibold">Oxirgi to'lov</th>
                  <th className="text-right px-4 py-2.5 font-semibold">Amal</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {debtors.map((d) => {
                  const rowKey = `${d.enrollment_id}`;
                  return (
                    <tr key={rowKey} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          onClick={() => void openStudentDrawer(d.student_id)}
                          className="font-semibold text-slate-900 hover:text-indigo-600 text-left cursor-pointer"
                        >
                          {d.student_name}
                        </button>
                        <div className="text-[11px] text-slate-400">{d.email}</div>
                      </td>
                      <td className="px-3 py-3">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-slate-700">{d.phone || "—"}</span>
                          {d.phone && (
                            <button
                              type="button"
                              onClick={() => void handleCopyPhone(rowKey, d.phone)}
                              title="Telefonni nusxalash"
                              className="p-1 rounded hover:bg-slate-200 text-slate-500 hover:text-slate-800 cursor-pointer"
                            >
                              {copiedPhoneId === rowKey ? (
                                <Check className="w-3.5 h-3.5 text-emerald-600" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                            </button>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-3">
                        <div className="font-medium text-slate-800">{d.group_name}</div>
                        <div className="text-[10px] text-slate-400">
                          {formatUzs(d.effective_monthly_fee)}
                          {d.discount_percent > 0 ? ` (-${d.discount_percent}%)` : ""}
                        </div>
                      </td>
                      <td className="px-3 py-3">
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 font-semibold">
                          {d.months_unpaid} oy
                        </span>
                        <div className="text-[10px] text-slate-400 mt-0.5 max-w-[180px] truncate">
                          {d.unpaid_months.join(", ")}
                        </div>
                      </td>
                      <td className="text-right px-3 py-3 font-bold text-rose-700 whitespace-nowrap">
                        {formatUzs(d.total_debt)}
                      </td>
                      <td className="px-3 py-3 text-slate-600 whitespace-nowrap">
                        {formatDateShort(d.last_payment_date)}
                      </td>
                      <td className="text-right px-4 py-3">
                        <button
                          type="button"
                          onClick={() => void openStudentDrawer(d.student_id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 font-medium cursor-pointer"
                        >
                          <History className="w-3 h-3" />
                          Tarix
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Student Finance History Drawer */}
      {drawerStudentId && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div
            className="fixed inset-0 bg-slate-950/40 backdrop-blur-[1px]"
            onClick={() => setDrawerStudentId(null)}
          />
          <div className="relative z-10 w-full max-w-2xl bg-white h-full shadow-2xl flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="font-bold text-slate-900 text-base">
                  {drawerData?.student.full_name ?? "Talaba moliyaviy tarixi"}
                </h3>
                {drawerData && (
                  <div className="flex items-center gap-2 text-xs text-slate-500 mt-0.5">
                    <span>{drawerData.student.phone || "Telefon yo'q"}</span>
                    {drawerData.student.phone && (
                      <button
                        type="button"
                        onClick={() =>
                          void handleCopyPhone("drawer-phone", drawerData.student.phone)
                        }
                        className="inline-flex items-center gap-1 text-indigo-600 hover:underline cursor-pointer"
                      >
                        <Copy className="w-3 h-3" /> Nusxalash
                      </button>
                    )}
                    <span>•</span>
                    <span>{drawerData.student.email}</span>
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => setDrawerStudentId(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              {drawerLoading || !drawerData ? (
                <div className="py-16 text-center text-sm text-slate-400">Yuklanmoqda...</div>
              ) : (
                <>
                  {/* Totals */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                      <div className="text-[11px] text-slate-500">Kutilayotgan</div>
                      <div className="font-bold text-sm text-slate-900 mt-0.5">
                        {formatUzs(drawerData.totals.expected)}
                      </div>
                    </div>
                    <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200">
                      <div className="text-[11px] text-emerald-700">To'langan</div>
                      <div className="font-bold text-sm text-emerald-800 mt-0.5">
                        {formatUzs(drawerData.totals.paid)}
                      </div>
                    </div>
                    <div className="p-3 rounded-lg bg-rose-50 border border-rose-200">
                      <div className="text-[11px] text-rose-700">Qarz</div>
                      <div className="font-bold text-sm text-rose-800 mt-0.5">
                        {formatUzs(drawerData.totals.debt)}
                      </div>
                    </div>
                    <div className="p-3 rounded-lg bg-indigo-50 border border-indigo-200">
                      <div className="text-[11px] text-indigo-700">Kredit (ortiqcha)</div>
                      <div className="font-bold text-sm text-indigo-800 mt-0.5">
                        {formatUzs(drawerData.totals.credit)}
                      </div>
                    </div>
                  </div>

                  {/* Enrollments */}
                  <div className="space-y-2">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                      Guruhlardagi shartlar
                    </h4>
                    <div className="space-y-2">
                      {drawerData.enrollments.map((en) => (
                        <div
                          key={en.enrollment_id}
                          className="p-3 rounded-lg border border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs"
                        >
                          <div>
                            <div className="font-semibold text-slate-900">{en.group_name}</div>
                            <div className="text-slate-500">
                              Oylik: {formatUzs(en.effective_monthly_fee)}
                              {en.discount_percent > 0 ? ` • Chegirma: ${en.discount_percent}%` : ""}
                              {" • "}
                              Davr: {en.billing_start_month || "—"} → {en.billing_end_month || "hozir"}
                            </div>
                          </div>
                          <div className="text-right">
                            <div className="font-semibold text-rose-700">
                              Qarz: {formatUzs(en.total_debt)}
                            </div>
                            {en.total_credit > 0 && (
                              <div className="text-[11px] text-indigo-600">
                                Kredit: {formatUzs(en.total_credit)}
                              </div>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Month-by-month table */}
                  <div className="space-y-2">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                      Oylar bo'yicha tarix ({drawerData.history.length})
                    </h4>
                    <div className="border border-slate-200 rounded-lg overflow-hidden">
                      <table className="w-full text-xs">
                        <thead className="bg-slate-50 text-slate-500 text-[10px] uppercase">
                          <tr>
                            <th className="text-left px-3 py-2 font-semibold">Oy</th>
                            <th className="text-left px-3 py-2 font-semibold">Guruh</th>
                            <th className="text-right px-3 py-2 font-semibold">Kutilgan</th>
                            <th className="text-right px-3 py-2 font-semibold">To'langan</th>
                            <th className="text-right px-3 py-2 font-semibold">Qarz / Kredit</th>
                            <th className="text-left px-3 py-2 font-semibold">Holat</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {drawerData.history.map((h) => (
                            <tr key={`${h.group_id}-${h.month}`}>
                              <td className="px-3 py-2 font-mono font-medium text-slate-800">
                                {h.month}
                              </td>
                              <td className="px-3 py-2 text-slate-700">{h.group_name}</td>
                              <td className="text-right px-3 py-2 text-slate-700">
                                {formatUzs(h.expected)}
                              </td>
                              <td className="text-right px-3 py-2 text-emerald-700 font-medium">
                                {formatUzs(h.paid)}
                              </td>
                              <td className="text-right px-3 py-2 whitespace-nowrap">
                                {h.debt > 0 ? (
                                  <span className="text-rose-700 font-semibold">
                                    -{formatUzs(h.debt)}
                                  </span>
                                ) : h.credit > 0 ? (
                                  <span className="text-indigo-700 font-semibold">
                                    +{formatUzs(h.credit)}
                                  </span>
                                ) : (
                                  <span className="text-slate-400">0</span>
                                )}
                              </td>
                              <td className="px-3 py-2">
                                {h.is_exempt ? (
                                  <span className="px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 font-medium">
                                    Imtiyozli
                                  </span>
                                ) : h.is_frozen ? (
                                  <span className="px-1.5 py-0.5 rounded bg-cyan-50 text-cyan-700 font-medium">
                                    Muzlatilgan
                                  </span>
                                ) : h.debt === 0 && h.expected > 0 ? (
                                  <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 font-medium">
                                    To'langan
                                  </span>
                                ) : h.paid > 0 && h.debt > 0 ? (
                                  <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 font-medium">
                                    Qisman
                                  </span>
                                ) : h.expected === 0 ? (
                                  <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-500">
                                    0 so'm
                                  </span>
                                ) : (
                                  <span className="px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 font-medium">
                                    To'lanmagan
                                  </span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
