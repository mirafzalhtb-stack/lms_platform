import React, { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowDownAZ,
  ArrowUpAZ,
  BookOpen,
  Calendar,
  LayoutGrid,
  List,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  User as UserIcon,
  Users,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { getApiErrorMessage } from "../../api/client";
import { coursesApi, type CourseDTO } from "../../api/endpoints";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../components/ui/ToastContext";
import { formatDate } from "../../core/format";

const ENGLISH_6_LEVELS = [
  "Modul 1 — Beginner (A1)",
  "Modul 2 — Elementary (A2)",
  "Modul 3 — Pre-Intermediate (B1)",
  "Modul 4 — Intermediate (B1+)",
  "Modul 5 — Upper-Intermediate (B2)",
  "Modul 6 — Advanced (C1)",
];

const COURSE_BADGE_COLORS = [
  "bg-blue-100 text-blue-700 border-blue-200",
  "bg-emerald-100 text-emerald-700 border-emerald-200",
  "bg-violet-100 text-violet-700 border-violet-200",
  "bg-amber-100 text-amber-700 border-amber-200",
  "bg-rose-100 text-rose-700 border-rose-200",
];

export const CoursesListPage: React.FC = () => {
  const { user } = useAuth();
  const { t } = useTranslation(["courses", "common", "nav"]);
  const { notify } = useToast();
  const navigate = useNavigate();
  const isAdmin = user?.role === "super_admin";

  const [courses, setCourses] = useState<CourseDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "inactive">("all");
  const [viewMode, setViewMode] = useState<"table" | "cards">("table");
  const [sortBy, setSortBy] = useState<"newest" | "az" | "za">("newest");

  // Create Course Modal & Delete Confirmation Modal
  const [showModal, setShowModal] = useState(false);
  const [deletingCourse, setDeletingCourse] = useState<CourseDTO | null>(null);
  const [title, setTitle] = useState("");
  const [code, setCode] = useState("");
  const [description, setDescription] = useState("");
  const [modulesText, setModulesText] = useState(ENGLISH_6_LEVELS.join("\n"));

  const load = async () => {
    setLoading(true);
    try {
      const data = await coursesApi.listCourses();
      setCourses(data);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const filtered = useMemo(() => {
    let list = [...courses];
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      list = list.filter(
        (c) =>
          c.title.toLowerCase().includes(q) ||
          c.code.toLowerCase().includes(q) ||
          c.teachers.some((t) => t.toLowerCase().includes(q))
      );
    }
    if (statusFilter === "active") list = list.filter((c) => c.is_active);
    if (statusFilter === "inactive") list = list.filter((c) => !c.is_active);

    if (sortBy === "az") list.sort((a, b) => a.title.localeCompare(b.title));
    else if (sortBy === "za") list.sort((a, b) => b.title.localeCompare(a.title));
    else list.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

    return list;
  }, [courses, search, statusFilter, sortBy]);

  const activeCount = courses.filter((c) => c.is_active).length;
  const inactiveCount = courses.length - activeCount;

  const handleCreateCourse = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const initial_modules = modulesText
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean);
      const created = await coursesApi.createCourse({
        title: title.trim(),
        code: code.trim(),
        description: description.trim() || undefined,
        initial_modules,
      });
      setShowModal(false);
      setTitle("");
      setCode("");
      setDescription("");
      notify(t("courses:toast.created"), "success");
      await load();
      navigate(`/courses/${created.id}`);
    } catch (err) {
      notify(getApiErrorMessage(err, t("courses:toast.createError")), "error");
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingCourse) return;
    try {
      await coursesApi.deleteCourse(deletingCourse.id);
      notify(t("courses:toast.deleted"), "success");
      setDeletingCourse(null);
      await load();
    } catch (err) {
      notify(getApiErrorMessage(err, t("courses:toast.deleteError")), "error");
    }
  };

  return (
    <div className="max-w-[1440px] mx-auto space-y-5">
      {/* Header Row with Status Dots */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900">{t("courses:list.title")}</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {t("courses:list.subtitle")}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-emerald-500" />
            {t("courses:status.active")}: <strong className="text-slate-900">{activeCount}</strong>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-rose-500" />
            {t("courses:status.archived")}: <strong className="text-slate-900">{inactiveCount}</strong>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-blue-500" />
            {t("courses:status.total")}: <strong className="text-slate-900">{courses.length}</strong>
          </span>
        </div>
      </div>

      {/* Filter & Controls Card */}
      <div className="bg-white border border-slate-200/90 rounded-xl p-4 space-y-3 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center flex-1 min-w-[260px] max-w-md">
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("courses:list.searchPlaceholder")}
              className="flex-1 px-3.5 py-2 text-xs border border-slate-200 rounded-l-lg focus:outline-none focus:border-blue-500"
            />
            <button
              type="button"
              aria-label={t("common:search")}
              className="px-3 py-2 bg-blue-600 text-white rounded-r-lg hover:bg-blue-700 cursor-pointer"
            >
              <Search className="w-4 h-4" />
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void load()}
              className="px-3 py-2 text-xs font-medium text-slate-600 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} /> {t("common:refresh")}
            </button>
            {isAdmin && (
              <button
                type="button"
                onClick={() => setShowModal(true)}
                className="px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg inline-flex items-center gap-1.5 shadow-xs cursor-pointer"
              >
                <Plus className="w-4 h-4" /> {t("courses:list.newCourse")}
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 text-xs">
          <div className="flex items-center gap-1.5">
            <span className="text-slate-400 mr-1">{t("common:status")}:</span>
            {(
              [
                ["all", t("courses:status.total")],
                ["active", t("courses:status.active")],
                ["inactive", t("courses:status.archived")],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setStatusFilter(k)}
                className={`px-2.5 py-1 rounded-md cursor-pointer transition ${
                  statusFilter === k
                    ? "bg-blue-50 text-blue-700 font-semibold"
                    : "text-slate-600 hover:bg-slate-100"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-slate-200 p-0.5 bg-slate-50">
              <button
                type="button"
                onClick={() => setViewMode("table")}
                className={`px-2.5 py-1 rounded-md inline-flex items-center gap-1 cursor-pointer ${
                  viewMode === "table" ? "bg-white text-blue-700 shadow-2xs font-medium" : "text-slate-500"
                }`}
              >
                <List className="w-3.5 h-3.5" /> {t("courses:list.viewTable")}
              </button>
              <button
                type="button"
                onClick={() => setViewMode("cards")}
                className={`px-2.5 py-1 rounded-md inline-flex items-center gap-1 cursor-pointer ${
                  viewMode === "cards" ? "bg-white text-blue-700 shadow-2xs font-medium" : "text-slate-500"
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" /> {t("courses:list.viewCards")}
              </button>
            </div>

            <div className="inline-flex items-center gap-1 text-slate-500">
              <button
                type="button"
                onClick={() => setSortBy("az")}
                className={`px-2 py-1 rounded-md inline-flex items-center gap-1 cursor-pointer ${
                  sortBy === "az" ? "bg-blue-50 text-blue-700 font-medium" : "hover:bg-slate-100"
                }`}
              >
                <ArrowDownAZ className="w-3.5 h-3.5" /> {t("courses:list.sortAZ")}
              </button>
              <button
                type="button"
                onClick={() => setSortBy("za")}
                className={`px-2 py-1 rounded-md inline-flex items-center gap-1 cursor-pointer ${
                  sortBy === "za" ? "bg-blue-50 text-blue-700 font-medium" : "hover:bg-slate-100"
                }`}
              >
                <ArrowUpAZ className="w-3.5 h-3.5" /> {t("courses:list.sortZA")}
              </button>
              <button
                type="button"
                onClick={() => setSortBy("newest")}
                className={`px-2 py-1 rounded-md inline-flex items-center gap-1 cursor-pointer ${
                  sortBy === "newest" ? "bg-blue-50 text-blue-700 font-medium" : "hover:bg-slate-100"
                }`}
              >
                <Calendar className="w-3.5 h-3.5" /> {t("courses:list.sortNewest")}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Table or Cards View */}
      {viewMode === "table" ? (
        <div className="bg-white border border-slate-200/90 rounded-xl overflow-hidden shadow-2xs">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3.5 w-12">{t("courses:list.columns.index")}</th>
                  <th className="px-4 py-3.5">{t("courses:list.columns.course")}</th>
                  <th className="px-4 py-3.5">{t("courses:list.columns.teachers")}</th>
                  <th className="px-4 py-3.5">{t("courses:list.columns.students")}</th>
                  <th className="px-4 py-3.5">{t("courses:list.columns.date")}</th>
                  <th className="px-4 py-3.5">{t("courses:list.columns.createdBy")}</th>
                  <th className="px-4 py-3.5">{t("common:status")}</th>
                  <th className="px-4 py-3.5 text-right">{t("common:actions")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map((c, idx) => {
                  const badgeStyle = COURSE_BADGE_COLORS[idx % COURSE_BADGE_COLORS.length];
                  return (
                    <tr
                      key={c.id}
                      onClick={() => navigate(`/courses/${c.id}`)}
                      className="hover:bg-blue-50/40 transition cursor-pointer"
                    >
                      <td className="px-4 py-4 font-medium text-slate-500">{idx + 1}</td>
                      <td className="px-4 py-4">
                        <div className="flex items-center gap-3">
                          <div
                            className={`w-10 h-10 rounded-xl border flex items-center justify-center font-bold text-xs shrink-0 ${badgeStyle}`}
                          >
                            {c.code.slice(0, 4)}
                          </div>
                          <div>
                            <div className="font-semibold text-sm text-slate-900 hover:text-blue-700">
                              {c.title}
                            </div>
                            <div className="text-[11px] text-slate-500 mt-0.5 flex flex-wrap items-center gap-2">
                              <span>{t("courses:counts.modules", { count: c.total_modules })}</span>
                              <span>•</span>
                              <span>{t("courses:counts.lessons", { count: c.total_lessons })}</span>
                              <span>•</span>
                              <span>{t("courses:counts.materials", { count: c.total_materials })}</span>
                              <span>•</span>
                              <span className="text-blue-600 font-medium">
                                {t("courses:counts.groups", { count: c.total_groups })}
                              </span>
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-4">
                        <div className="flex flex-wrap gap-1.5">
                          {c.teachers.slice(0, 2).map((teacher) => (
                            <span
                              key={teacher}
                              className="px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200/70 text-[11px] font-medium"
                            >
                              {teacher}
                            </span>
                          ))}
                          {c.teachers.length > 2 && (
                            <span className="px-1.5 py-0.5 rounded-md bg-slate-100 text-slate-600 text-[11px]">
                              +{c.teachers.length - 2}
                            </span>
                          )}
                          {c.teachers.length === 0 && (
                            <span className="text-slate-400 text-[11px]">{t("courses:list.unassigned")}</span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-4">
                        <span className="inline-flex items-center gap-1.5 text-violet-700 font-semibold">
                          <Users className="w-4 h-4 text-violet-500" />
                          {c.total_students}
                        </span>
                      </td>
                      <td className="px-4 py-4 text-slate-600 whitespace-nowrap">
                        {formatDate(c.created_at)}
                      </td>
                      <td className="px-4 py-4 text-slate-600">
                        <span className="inline-flex items-center gap-1.5">
                          <UserIcon className="w-3.5 h-3.5 text-slate-400" />
                          {c.created_by_name || t("nav:roles.super_admin")}
                        </span>
                      </td>
                      <td className="px-4 py-4">
                        <span
                          className={`px-2.5 py-1 rounded-full text-[11px] font-semibold ${
                            c.is_active
                              ? "bg-emerald-50 text-emerald-700 border border-emerald-200/70"
                              : "bg-slate-100 text-slate-500"
                          }`}
                        >
                          {c.is_active ? t("courses:status.active") : t("courses:status.archived")}
                        </span>
                      </td>
                      <td className="px-4 py-4 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              navigate(`/courses/${c.id}`);
                            }}
                            className="px-2.5 py-1 rounded-md bg-blue-50 text-blue-700 hover:bg-blue-100 font-medium cursor-pointer"
                          >
                            {t("common:open")}
                          </button>
                          {isAdmin && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setDeletingCourse(c);
                              }}
                              className="p-1.5 rounded-md text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                              title={t("common:delete")}
                              aria-label={t("common:delete")}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {!loading && filtered.length === 0 && (
                  <tr>
                    <td colSpan={8} className="px-4 py-12 text-center text-slate-400">
                      {t("courses:list.empty")}{" "}
                      {isAdmin && t("courses:list.emptyAdminHint")}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="px-4 py-3 border-t border-slate-100 text-xs text-slate-500 flex justify-between">
            <span>
              {t("courses:list.showing", { shown: filtered.length, total: courses.length })}
            </span>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filtered.map((c, idx) => {
            const badgeStyle = COURSE_BADGE_COLORS[idx % COURSE_BADGE_COLORS.length];
            return (
              <div
                key={c.id}
                onClick={() => navigate(`/courses/${c.id}`)}
                className="bg-white border border-slate-200 hover:border-blue-400 rounded-xl p-5 cursor-pointer transition space-y-4 shadow-2xs"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div
                      className={`w-11 h-11 rounded-xl border flex items-center justify-center font-bold text-xs ${badgeStyle}`}
                    >
                      {c.code.slice(0, 4)}
                    </div>
                    <div>
                      <h3 className="font-semibold text-sm text-slate-900">{c.title}</h3>
                      <p className="text-xs text-slate-500">
                        {t("courses:cards.modulesLessons", {
                          modules: c.total_modules,
                          lessons: c.total_lessons,
                        })}
                      </p>
                    </div>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                      c.is_active
                        ? "bg-emerald-50 text-emerald-700"
                        : "bg-slate-100 text-slate-500"
                    }`}
                  >
                    {c.is_active ? t("courses:status.active") : t("courses:status.archived")}
                  </span>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {c.modules.slice(0, 6).map((m, i) => (
                    <span
                      key={m.id}
                      className="text-[11px] px-2 py-0.5 rounded bg-slate-100 text-slate-700"
                    >
                      {i + 1}. {m.title}
                    </span>
                  ))}
                </div>

                <div className="pt-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
                  <span className="inline-flex items-center gap-1 text-violet-700 font-semibold">
                    <Users className="w-3.5 h-3.5" />{" "}
                    {t("courses:cards.studentsCount", { count: c.total_students })}
                  </span>
                  <span className="inline-flex items-center gap-1 text-blue-600 font-medium">
                    <BookOpen className="w-3.5 h-3.5" />{" "}
                    {t("courses:cards.groupsCount", { count: c.total_groups })}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Delete Course Confirmation Modal */}
      {deletingCourse && (
        <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-sm p-6 space-y-4 shadow-xl">
            <h3 className="font-semibold text-slate-900">{t("courses:deleteModal.title")}</h3>
            <p className="text-xs text-slate-600">
              {t("courses:deleteModal.confirm", { title: deletingCourse.title })}
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeletingCourse(null)}
                className="px-4 py-2 text-xs text-slate-600 cursor-pointer"
              >
                {t("common:cancel")}
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDelete()}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-semibold cursor-pointer"
              >
                {t("courses:deleteModal.confirmButton")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Create Course Modal */}
      {showModal && (
        <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-lg shadow-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h2 className="font-semibold text-slate-900">{t("courses:createModal.title")}</h2>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                aria-label={t("common:close")}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateCourse} className="p-6 space-y-4">
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => {
                    setTitle("General English (6 Levels)");
                    setCode("ENG");
                    setDescription(t("courses:createModal.templateDescription"));
                    setModulesText(ENGLISH_6_LEVELS.join("\n"));
                  }}
                  className="text-xs text-blue-600 hover:underline inline-flex items-center gap-1 cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" /> {t("courses:createModal.fillTemplate")}
                </button>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <input
                  required
                  placeholder={t("courses:createModal.titlePlaceholder")}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="col-span-2 px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
                <input
                  required
                  placeholder={t("courses:createModal.codePlaceholder")}
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  className="px-3 py-2 border border-slate-300 rounded-lg text-sm uppercase"
                />
              </div>

              <textarea
                rows={2}
                placeholder={t("courses:createModal.descriptionPlaceholder")}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
              />

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  {t("courses:createModal.modulesLabel")}
                </label>
                <textarea
                  rows={6}
                  value={modulesText}
                  onChange={(e) => setModulesText(e.target.value)}
                  className="w-full p-2.5 border border-slate-300 rounded-lg text-xs font-mono"
                />
              </div>

              <div className="pt-3 border-t border-slate-200 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="px-4 py-2 text-sm text-slate-600 cursor-pointer"
                >
                  {t("common:cancel")}
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-sm font-medium cursor-pointer"
                >
                  {t("common:create")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
