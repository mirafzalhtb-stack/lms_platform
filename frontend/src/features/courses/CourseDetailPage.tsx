import React, { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  ArrowLeft,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Download,
  FileCode2,
  FileText,
  Film,
  Info,
  Layers,
  Link2,
  Plus,
  Trash2,
  Users,
  VideoOff,
  Youtube,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { getApiErrorMessage } from "../../api/client";
import {
  adminApi,
  coursesApi,
  lmsApi,
  type AdminGroupItem,
  type CourseDetailDTO,
  type CourseDetailModuleDTO,
} from "../../api/endpoints";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../components/ui/ToastContext";
import { FileDropzone } from "../../components/viewers/FileDropzone";
import { HtmlPresentationFrame } from "../../components/viewers/HtmlPresentationFrame";
import { VideoPlayerWithNotes } from "../../components/viewers/VideoPlayerWithNotes";
import type { LessonMaterial } from "../../types/lms";

export const CourseDetailPage: React.FC = () => {
  const { courseId = "" } = useParams();
  const { user } = useAuth();
  const { t } = useTranslation(["courses", "common"]);
  const { notify } = useToast();
  const isAdmin = user?.role === "super_admin";

  const [course, setCourse] = useState<CourseDetailDTO | null>(null);
  const [allGroups, setAllGroups] = useState<AdminGroupItem[]>([]);
  const [expandedModules, setExpandedModules] = useState<Record<string, boolean>>({});
  const [activeModuleId, setActiveModuleId] = useState<string | null>(null);
  const [activeLessonId, setActiveLessonId] = useState<string | null>(null);
  const [activeMaterial, setActiveMaterial] = useState<LessonMaterial | null>(null);
  const [signedMediaUrl, setSignedMediaUrl] = useState<string | null>(null);
  const [bottomTab, setBottomTab] = useState<"info" | "materials" | "groups">("info");

  // Forms for Admin
  const [newModuleTitle, setNewModuleTitle] = useState("");
  const [newLessonTitleByMod, setNewLessonTitleByMod] = useState<Record<string, string>>({});
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [ytTitle, setYtTitle] = useState("");
  const [ytUrl, setYtUrl] = useState("");
  const [linkGroupId, setLinkGroupId] = useState("");
  const [linkModuleId, setLinkModuleId] = useState("");

  const load = async () => {
    if (!courseId) return;
    const detail = await coursesApi.getCourse(courseId);
    setCourse(detail);

    if (isAdmin) {
      const g = await adminApi.listGroups().catch(() => []);
      setAllGroups(g);
    }

    if (detail.modules.length > 0) {
      setExpandedModules((prev) =>
        Object.keys(prev).length > 0 ? prev : { [detail.modules[0].id]: true }
      );
      if (!activeModuleId) {
        setActiveModuleId(detail.modules[0].id);
        setLinkModuleId(detail.modules[0].id);
      }
      if (!activeLessonId) {
        const firstLesson = detail.modules.flatMap((m) => m.lessons)[0];
        if (firstLesson) {
          setActiveLessonId(firstLesson.id);
          if (firstLesson.materials.length > 0) {
            setActiveMaterial(firstLesson.materials[0]);
          }
        }
      }
    }
  };

  useEffect(() => {
    void load();
  }, [courseId]);

  useEffect(() => {
    let active = true;
    setSignedMediaUrl(null);
    if (
      activeMaterial &&
      (activeMaterial.material_type === "pdf" ||
        activeMaterial.material_type === "image" ||
        activeMaterial.material_type === "docx")
    ) {
      void lmsApi
        .getMaterialAccessUrl(activeMaterial.id)
        .then((res) => {
          if (active) setSignedMediaUrl(res.url);
        })
        .catch(() => {
          if (active) setSignedMediaUrl(null);
        });
    }
    return () => {
      active = false;
    };
  }, [activeMaterial]);

  const activeLesson = course?.modules
    .flatMap((m) => m.lessons)
    .find((l) => l.id === activeLessonId) ?? null;

  const handleAddModule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newModuleTitle.trim()) return;
    try {
      const created = await coursesApi.addModule(courseId, { title: newModuleTitle.trim() });
      setNewModuleTitle("");
      setExpandedModules((prev) => ({ ...prev, [created.id]: true }));
      notify(t("courses:detail.toast.moduleAdded"), "success");
      await load();
    } catch (err) {
      notify(getApiErrorMessage(err, t("courses:detail.toast.moduleAddError")), "error");
    }
  };

  const handleAddLesson = async (e: React.FormEvent, modId: string) => {
    e.preventDefault();
    const lessonTitle = (newLessonTitleByMod[modId] ?? "").trim();
    if (!lessonTitle) return;
    try {
      const created = await coursesApi.createModuleLesson(modId, { title: lessonTitle });
      setNewLessonTitleByMod((prev) => ({ ...prev, [modId]: "" }));
      setActiveModuleId(modId);
      setActiveLessonId(created.id);
      setActiveMaterial(null);
      notify(t("courses:detail.toast.lessonAdded"), "success");
      await load();
    } catch (err) {
      notify(getApiErrorMessage(err, t("courses:detail.toast.lessonAddError")), "error");
    }
  };

  const handleUploadFiles = async (files: File[]) => {
    if (!activeLessonId) return;
    setUploading(true);
    try {
      for (const f of files) {
        setUploadProgress(0);
        await lmsApi.uploadMaterial(activeLessonId, f, f.name, setUploadProgress);
      }
      notify(t("courses:detail.toast.materialUploaded"), "success");
      await load();
    } catch (err) {
      notify(getApiErrorMessage(err, t("courses:detail.toast.uploadError")), "error");
    } finally {
      setUploading(false);
      setUploadProgress(0);
    }
  };

  const handleAddYouTube = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeLessonId || !ytUrl.trim()) return;
    try {
      await lmsApi.addYouTubeMaterial(activeLessonId, {
        title: ytTitle.trim() || t("courses:detail.defaultVideoTitle"),
        youtube_url: ytUrl.trim(),
      });
      setYtTitle("");
      setYtUrl("");
      notify(t("courses:detail.toast.youtubeAdded"), "success");
      await load();
    } catch (err) {
      notify(getApiErrorMessage(err, t("courses:detail.toast.youtubeError")), "error");
    }
  };

  const handleLinkGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!linkGroupId || !linkModuleId) return;
    try {
      await adminApi.updateGroupModule(linkGroupId, linkModuleId);
      setLinkGroupId("");
      notify(t("courses:detail.toast.groupLinked"), "success");
      await load();
    } catch (err) {
      notify(getApiErrorMessage(err, t("courses:detail.toast.groupLinkError")), "error");
    }
  };

  if (!course) {
    return <div className="p-8 text-sm text-slate-500">{t("courses:detail.loading")}</div>;
  }

  let runningLessonCounter = 0;

  return (
    <div className="max-w-[1600px] mx-auto space-y-4">
      <div className="flex items-center justify-between">
        <Link
          to="/courses"
          className="text-xs text-slate-500 hover:text-blue-600 inline-flex items-center gap-1.5"
        >
          <ArrowLeft className="w-3.5 h-3.5" /> {t("courses:detail.backToList")}
        </Link>
        <span className="text-xs font-mono px-2.5 py-0.5 rounded bg-blue-50 text-blue-700 font-semibold">
          {course.code}
        </span>
      </div>

      {/* Main 2-Column EduLMS Split Layout */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* LEFT COLUMN (~68%): Stage + Info Tabs + Groups */}
        <div className="xl:col-span-8 space-y-5">
          {/* Media / Interactive Presentation Stage */}
          <div className="bg-white border border-slate-200/90 rounded-2xl overflow-hidden shadow-2xs">
            {!activeMaterial ? (
              <div className="min-h-[420px] bg-slate-50/90 flex flex-col items-center justify-center p-8 text-center">
                <div className="w-12 h-12 rounded-xl bg-slate-200/70 text-slate-400 flex items-center justify-center mb-3">
                  <VideoOff className="w-6 h-6" />
                </div>
                <div className="text-sm font-semibold text-slate-700">
                  {t("courses:detail.noMaterialSelected")}
                </div>
                <p className="text-xs text-slate-400 mt-1 max-w-sm">
                  {t("courses:detail.noMaterialHint")}
                </p>
                {isAdmin && activeLesson && (
                  <button
                    type="button"
                    onClick={() => setBottomTab("materials")}
                    className="mt-4 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-medium cursor-pointer"
                  >
                    {t("courses:detail.uploadToLesson")}
                  </button>
                )}
              </div>
            ) : activeMaterial.material_type === "html_presentation" ? (
              <HtmlPresentationFrame materialId={activeMaterial.id} title={activeMaterial.title} />
            ) : activeMaterial.material_type === "youtube_video" ||
              activeMaterial.material_type === "server_video" ? (
              <div className="p-3 bg-slate-950">
                <VideoPlayerWithNotes material={activeMaterial} canCreateQuestions={false} />
              </div>
            ) : !signedMediaUrl ? (
              <div className="min-h-[420px] flex items-center justify-center text-xs text-slate-400">
                {t("courses:detail.loadingFile")}
              </div>
            ) : activeMaterial.material_type === "image" ? (
              <div className="p-4 bg-slate-50 flex justify-center">
                <img
                  src={signedMediaUrl}
                  alt={activeMaterial.title}
                  className="max-h-[480px] rounded-lg object-contain"
                />
              </div>
            ) : activeMaterial.material_type === "pdf" ? (
              <iframe title={activeMaterial.title} src={signedMediaUrl} className="w-full h-[520px] border-0" />
            ) : (
              <div className="min-h-[360px] flex flex-col items-center justify-center p-8 space-y-3">
                <FileText className="w-10 h-10 text-blue-600" />
                <div className="font-semibold text-sm text-slate-900">{activeMaterial.title}</div>
                <a
                  href={signedMediaUrl}
                  download
                  className="px-4 py-2 bg-blue-600 text-white rounded-lg text-xs font-medium inline-flex items-center gap-1.5"
                >
                  <Download className="w-4 h-4" /> {t("courses:detail.downloadDocx")}
                </a>
              </div>
            )}
          </div>

          {/* Horizontal Tabs Bar under Stage */}
          <div className="bg-white border border-slate-200/90 rounded-2xl overflow-hidden shadow-2xs">
            <div className="px-5 border-b border-slate-200 flex items-center gap-6 overflow-x-auto text-xs font-medium">
              <button
                type="button"
                onClick={() => setBottomTab("info")}
                className={`py-3.5 border-b-2 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition ${
                  bottomTab === "info"
                    ? "border-blue-600 text-blue-700 font-semibold"
                    : "border-transparent text-slate-500 hover:text-slate-800"
                }`}
              >
                <Info className="w-3.5 h-3.5" /> {t("courses:detail.tabs.info")}
              </button>
              <button
                type="button"
                onClick={() => setBottomTab("materials")}
                className={`py-3.5 border-b-2 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition ${
                  bottomTab === "materials"
                    ? "border-blue-600 text-blue-700 font-semibold"
                    : "border-transparent text-slate-500 hover:text-slate-800"
                }`}
              >
                <FileText className="w-3.5 h-3.5" />{" "}
                {t("courses:detail.tabs.materials", { count: activeLesson?.materials.length ?? 0 })}
              </button>
              <button
                type="button"
                onClick={() => setBottomTab("groups")}
                className={`py-3.5 border-b-2 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition ${
                  bottomTab === "groups"
                    ? "border-blue-600 text-blue-700 font-semibold"
                    : "border-transparent text-slate-500 hover:text-slate-800"
                }`}
              >
                <Users className="w-3.5 h-3.5" />{" "}
                {t("courses:detail.tabs.groups", { count: course.groups.length })}
              </button>
            </div>

            <div className="p-5">
              {bottomTab === "info" && (
                <div className="space-y-5">
                  <div>
                    <h1 className="text-lg font-bold text-slate-900">{course.title}</h1>
                    <div className="mt-2 p-3.5 rounded-xl bg-slate-50 border border-slate-200/80">
                      <div className="text-xs font-semibold text-slate-700 mb-1 flex items-center gap-1.5">
                        <BookOpen className="w-3.5 h-3.5 text-blue-600" />{" "}
                        {t("courses:detail.info.descriptionTitle")}
                      </div>
                      <p className="text-xs text-slate-600 leading-relaxed">
                        {course.description || t("courses:detail.info.defaultDescription")}
                      </p>
                    </div>
                  </div>

                  {/* Two Info Cards matching Screenshot 2 */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="p-4 rounded-xl border border-slate-200/90 space-y-3">
                      <div className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
                        <Layers className="w-3.5 h-3.5 text-blue-600" />{" "}
                        {t("courses:detail.info.detailsTitle")}
                      </div>
                      <div className="space-y-2 text-xs">
                        <div>
                          <div className="text-[11px] text-slate-400">
                            {t("courses:detail.info.courseCode")}
                          </div>
                          <div className="font-semibold text-slate-800">{course.code}</div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-400">
                            {t("courses:detail.info.modulesLabel")}
                          </div>
                          <div className="font-semibold text-slate-800">
                            {t("courses:detail.info.countUnit", { count: course.total_modules })}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-400">
                            {t("courses:detail.info.summaryLabel")}
                          </div>
                          <div className="flex flex-wrap gap-1.5 mt-1">
                            <span className="px-2 py-0.5 rounded bg-blue-50 text-blue-700 font-medium text-[11px]">
                              {t("courses:detail.info.lessonsBadge", { count: course.total_lessons })}
                            </span>
                            <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 font-medium text-[11px]">
                              {t("courses:detail.info.materialsBadge", {
                                count: course.total_materials,
                              })}
                            </span>
                            <span className="px-2 py-0.5 rounded bg-violet-50 text-violet-700 font-medium text-[11px]">
                              {t("courses:detail.info.studentsBadge", {
                                count: course.total_students,
                              })}
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="p-4 rounded-xl border border-slate-200/90 space-y-3">
                      <div className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
                        <Users className="w-3.5 h-3.5 text-emerald-600" />{" "}
                        {t("courses:detail.info.teachersTitle")}
                      </div>
                      {course.teachers.length > 0 ? (
                        <div className="divide-y divide-slate-100">
                          {course.teachers.map((teacher) => (
                            <div key={teacher} className="py-2 text-xs font-medium text-slate-700">
                              {teacher}
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="text-xs text-slate-400">
                          {t("courses:detail.info.noTeachers")}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Attached Groups 3-Column Grid */}
                  <div className="space-y-2.5">
                    <div className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
                      <Users className="w-3.5 h-3.5 text-blue-600" />{" "}
                      {t("courses:detail.tabs.groups", { count: course.groups.length })}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                      {course.groups.map((g) => (
                        <Link
                          key={g.id}
                          to={user?.role === "teacher" ? `/teacher/groups/${g.id}` : "#"}
                          className="p-3 rounded-lg border border-slate-200 bg-slate-50/60 hover:border-blue-400 transition block"
                        >
                          <div className="font-semibold text-xs text-slate-900">{g.code}</div>
                          <div className="text-[11px] text-slate-500 truncate mt-0.5">
                            {g.module_title} •{" "}
                            {t("courses:cards.studentsCount", { count: g.student_count })}
                          </div>
                        </Link>
                      ))}
                      {course.groups.length === 0 && (
                        <div className="sm:col-span-3 p-4 rounded-lg border border-dashed border-slate-200 text-center text-xs text-slate-400">
                          {t("courses:detail.info.noGroups")}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {bottomTab === "materials" && (
                <div className="space-y-4">
                  {activeLesson ? (
                    <>
                      <div className="text-sm font-semibold text-slate-900">
                        {t("courses:detail.materials.selectedLesson", { title: activeLesson.title })}
                      </div>
                      {isAdmin && (
                        <>
                          <FileDropzone
                            accept=".html,.htm,.pdf,.docx,.jpg,.jpeg,.png,.mp4,.webm"
                            multiple
                            uploading={uploading}
                            progress={uploadProgress}
                            helperText={t("courses:detail.materials.dropzoneHelper")}
                            onFilesSelected={(files) => void handleUploadFiles(files)}
                          />
                          <form onSubmit={handleAddYouTube} className="flex flex-wrap gap-2">
                            <input
                              placeholder={t("courses:detail.materials.videoTitlePlaceholder")}
                              value={ytTitle}
                              onChange={(e) => setYtTitle(e.target.value)}
                              className="flex-1 min-w-[150px] px-3 py-2 text-xs border border-slate-300 rounded-lg"
                            />
                            <input
                              placeholder="https://youtube.com/watch?v=..."
                              value={ytUrl}
                              onChange={(e) => setYtUrl(e.target.value)}
                              className="flex-[2] min-w-[200px] px-3 py-2 text-xs border border-slate-300 rounded-lg"
                            />
                            <button
                              type="submit"
                              className="px-3.5 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              <Youtube className="w-4 h-4" /> {t("courses:detail.materials.addYoutube")}
                            </button>
                          </form>
                        </>
                      )}

                      <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl">
                        {activeLesson.materials.map((m) => (
                          <div
                            key={m.id}
                            onClick={() => setActiveMaterial(m)}
                            className={`px-4 py-3 flex items-center justify-between gap-3 cursor-pointer ${
                              activeMaterial?.id === m.id ? "bg-blue-50/70" : "hover:bg-slate-50"
                            }`}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              {m.material_type === "html_presentation" ? (
                                <FileCode2 className="w-4 h-4 text-blue-600 shrink-0" />
                              ) : m.material_type.includes("video") ? (
                                <Film className="w-4 h-4 text-rose-600 shrink-0" />
                              ) : (
                                <FileText className="w-4 h-4 text-slate-500 shrink-0" />
                              )}
                              <div className="min-w-0">
                                <div className="text-xs font-medium text-slate-900 truncate">{m.title}</div>
                                <div className="text-[10px] text-slate-400">{m.material_type}</div>
                              </div>
                            </div>
                            {isAdmin && (
                              <button
                                type="button"
                                onClick={async (e) => {
                                  e.stopPropagation();
                                  await lmsApi.deleteMaterial(m.id);
                                  if (activeMaterial?.id === m.id) setActiveMaterial(null);
                                  notify(t("courses:detail.toast.materialDeleted"), "success");
                                  await load();
                                }}
                                title={t("common:delete")}
                                aria-label={t("common:delete")}
                                className="text-slate-400 hover:text-rose-600 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        ))}
                        {activeLesson.materials.length === 0 && (
                          <div className="p-6 text-center text-xs text-slate-400">
                            {t("courses:detail.materials.empty")}
                          </div>
                        )}
                      </div>
                    </>
                  ) : (
                    <div className="p-6 text-center text-xs text-slate-400">
                      {t("courses:detail.materials.selectLessonHint")}
                    </div>
                  )}
                </div>
              )}

              {bottomTab === "groups" && (
                <div className="space-y-4">
                  {isAdmin && (
                    <form
                      onSubmit={handleLinkGroup}
                      className="p-4 rounded-xl bg-slate-50 border border-slate-200 flex flex-wrap gap-2 items-center"
                    >
                      <select
                        required
                        value={linkGroupId}
                        onChange={(e) => setLinkGroupId(e.target.value)}
                        className="flex-1 min-w-[180px] px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                      >
                        <option value="">{t("courses:detail.groups.selectGroup")}</option>
                        {allGroups.map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.name} ({g.code})
                          </option>
                        ))}
                      </select>
                      <select
                        required
                        value={linkModuleId}
                        onChange={(e) => setLinkModuleId(e.target.value)}
                        className="flex-1 min-w-[180px] px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                      >
                        <option value="">{t("courses:detail.groups.selectModule")}</option>
                        {course.modules.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.title}
                          </option>
                        ))}
                      </select>
                      <button
                        type="submit"
                        className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Link2 className="w-3.5 h-3.5" /> {t("courses:detail.groups.linkButton")}
                      </button>
                    </form>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                    {course.groups.map((g) => (
                      <div key={g.id} className="p-3 rounded-lg border border-slate-200 bg-white">
                        <div className="font-semibold text-xs text-slate-900">
                          {g.name} <span className="font-mono text-slate-400">({g.code})</span>
                        </div>
                        <div className="text-[11px] text-blue-600 font-medium mt-0.5">{g.module_title}</div>
                        <div className="text-[11px] text-slate-500 mt-1">
                          {t("courses:cards.studentsCount", { count: g.student_count })} •{" "}
                          {g.teachers.join(", ") || t("courses:detail.groups.noTeacher")}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN (~32%): Sticky Course Syllabus Accordion with Numbered Blue Badges */}
        <div className="xl:col-span-4 bg-white border border-slate-200/90 rounded-2xl shadow-2xs overflow-hidden xl:sticky xl:top-4 max-h-[calc(100vh-110px)] flex flex-col">
          <div className="px-4 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <h2 className="font-semibold text-sm text-slate-900">{t("courses:detail.sidebar.title")}</h2>
            <span className="text-[11px] text-slate-400">
              {t("courses:detail.sidebar.summary", {
                modules: course.total_modules,
                lessons: course.total_lessons,
              })}
            </span>
          </div>

          <div className="p-3 space-y-2.5 overflow-y-auto flex-1">
            {course.modules.map((mod: CourseDetailModuleDTO, modIdx) => {
              const isExpanded = Boolean(expandedModules[mod.id]);
              return (
                <div key={mod.id} className="border border-slate-200/90 rounded-xl overflow-hidden">
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedModules((prev) => ({ ...prev, [mod.id]: !prev[mod.id] }))
                    }
                    className="w-full px-3.5 py-2.5 bg-slate-50/90 hover:bg-slate-100/80 flex items-center justify-between gap-2 text-left cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-900 truncate">
                        {mod.title}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        {t("courses:detail.sidebar.moduleMeta", {
                          index: modIdx + 1,
                          lessons: mod.lessons.length,
                          groups: mod.group_count,
                        })}
                      </div>
                    </div>
                    {isExpanded ? (
                      <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                    ) : (
                      <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                    )}
                  </button>

                  {isExpanded && (
                    <div className="p-2 space-y-1.5 bg-white">
                      {mod.lessons.map((lesson) => {
                        runningLessonCounter += 1;
                        const num = runningLessonCounter;
                        const isActive = lesson.id === activeLessonId;
                        return (
                          <div
                            key={lesson.id}
                            className={`rounded-xl border transition ${
                              isActive
                                ? "border-blue-500 bg-blue-50/40 ring-1 ring-blue-500/20"
                                : "border-slate-200/80 hover:border-blue-300 bg-white"
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setActiveModuleId(mod.id);
                                setActiveLessonId(lesson.id);
                                setActiveMaterial(lesson.materials[0] ?? null);
                              }}
                              className="w-full p-2.5 flex items-start gap-2.5 text-left cursor-pointer"
                            >
                              <span className="w-6 h-6 rounded-md bg-blue-600 text-white text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                                {num}
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="text-xs font-medium text-slate-900 leading-snug">
                                  {lesson.title}
                                </div>
                                <div className="text-[10px] text-slate-400 mt-0.5">
                                  {t("courses:detail.sidebar.lessonMeta", {
                                    count: lesson.materials.length,
                                  })}
                                </div>
                              </div>
                            </button>

                            {isActive && lesson.materials.length > 0 && (
                              <div className="px-2.5 pb-2.5 pt-1 border-t border-blue-100/80 space-y-1">
                                {lesson.materials.map((mat) => (
                                  <button
                                    key={mat.id}
                                    type="button"
                                    onClick={() => setActiveMaterial(mat)}
                                    className={`w-full px-2 py-1.5 rounded-lg text-[11px] flex items-center gap-2 text-left cursor-pointer ${
                                      activeMaterial?.id === mat.id
                                        ? "bg-blue-600 text-white font-medium"
                                        : "bg-white hover:bg-blue-50 text-slate-700"
                                    }`}
                                  >
                                    {mat.material_type === "html_presentation" ? (
                                      <FileCode2 className="w-3.5 h-3.5 shrink-0" />
                                    ) : mat.material_type.includes("video") ? (
                                      <Film className="w-3.5 h-3.5 shrink-0" />
                                    ) : (
                                      <FileText className="w-3.5 h-3.5 shrink-0" />
                                    )}
                                    <span className="truncate">{mat.title}</span>
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })}

                      {isAdmin && (
                        <form
                          onSubmit={(e) => void handleAddLesson(e, mod.id)}
                          className="pt-1.5 flex gap-1.5"
                        >
                          <input
                            placeholder={t("courses:detail.sidebar.newLessonPlaceholder")}
                            value={newLessonTitleByMod[mod.id] ?? ""}
                            onChange={(e) =>
                              setNewLessonTitleByMod((prev) => ({ ...prev, [mod.id]: e.target.value }))
                            }
                            className="flex-1 px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:border-blue-500"
                          />
                          <button
                            type="submit"
                            aria-label={t("common:add")}
                            className="px-2.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        </form>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {isAdmin && (
            <form
              onSubmit={handleAddModule}
              className="p-3 border-t border-slate-200 bg-slate-50 flex gap-1.5"
            >
              <input
                placeholder={t("courses:detail.sidebar.newModulePlaceholder")}
                value={newModuleTitle}
                onChange={(e) => setNewModuleTitle(e.target.value)}
                className="flex-1 px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              />
              <button
                type="submit"
                className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> {t("courses:detail.sidebar.addModule")}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
