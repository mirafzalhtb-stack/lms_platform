import React, { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ArrowUpCircle,
  BookmarkPlus,
  BookCopy,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Eye,
  EyeOff,
  FileCode2,
  FileText,
  Film,
  Lock,
  Pencil,
  Plus,
  Save,
  Trash2,
  Trophy,
  Unlock,
  Youtube,
} from "lucide-react";
import { getApiErrorMessage } from "../../api/client";
import { centerApi, lmsApi, type AssignmentSummary, type AvailableCourseLevelsDTO } from "../../api/endpoints";
import { useToast } from "../../components/ui/ToastContext";
import { formatDateTime } from "../../core/format";
import type { Lesson, LessonMaterial, StudyGroup } from "../../types/lms";
import { GroupLeaderboardPanel } from "../../components/analytics/GroupLeaderboardPanel";
import { FileDropzone } from "../../components/viewers/FileDropzone";
import { HtmlPresentationFrame } from "../../components/viewers/HtmlPresentationFrame";
import { AssignmentBuilderModal } from "./assignments/AssignmentBuilderModal";
import { AttendanceTab } from "./AttendanceTab";

export const GroupLessonBuilderPage: React.FC = () => {
  const { t } = useTranslation("teacher");
  const { groupId = "" } = useParams();
  const { notify } = useToast();
  const [group, setGroup] = useState<StudyGroup | null>(null);
  const [availableLevels, setAvailableLevels] = useState<AvailableCourseLevelsDTO[]>([]);
  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [assignments, setAssignments] = useState<AssignmentSummary[]>([]);
  const [updatingLevel, setUpdatingLevel] = useState(false);
  const [tab, setTab] = useState<"lessons" | "assignments" | "attendance" | "leaderboard">("lessons");
  const [editingAssignmentId, setEditingAssignmentId] = useState<string | null>(null);

  const [lessonTitle, setLessonTitle] = useState("");
  const [activeLessonId, setActiveLessonId] = useState<string | null>(null);
  const [editingLessonId, setEditingLessonId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");

  // Per-group customization state for selected shared lesson
  const [customTitle, setCustomTitle] = useState("");
  const [customNotes, setCustomNotes] = useState("");

  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [ytTitle, setYtTitle] = useState("");
  const [ytUrl, setYtUrl] = useState("");

  const [previewHtml, setPreviewHtml] = useState<LessonMaterial | null>(null);
  const [showAssignmentModal, setShowAssignmentModal] = useState(false);

  const loadData = async () => {
    const [myGroups, gLessons, gAssignments, levels] = await Promise.all([
      lmsApi.listMyGroups(),
      lmsApi.listGroupLessons(groupId),
      lmsApi.listGroupAssignments(groupId),
      lmsApi.listAvailableLevels(groupId).catch(() => []),
    ]);
    setGroup(myGroups.find((g) => g.id === groupId) ?? null);
    setAvailableLevels(levels);
    setLessons(gLessons);
    setAssignments(gAssignments);
    if (!activeLessonId && gLessons.length > 0) setActiveLessonId(gLessons[0].id);
  };

  useEffect(() => {
    if (groupId) void loadData();
  }, [groupId]);

  const activeLesson = lessons.find((l) => l.id === activeLessonId) ?? null;

  useEffect(() => {
    if (activeLesson?.source === "shared") {
      setCustomTitle(
        activeLesson.title !== activeLesson.original_title ? activeLesson.title : ""
      );
      setCustomNotes(activeLesson.custom_notes ?? "");
    }
  }, [activeLesson?.id, activeLesson?.title, activeLesson?.custom_notes]);

  const handleCreateLesson = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lessonTitle.trim()) return;
    try {
      const customCount = lessons.filter((l) => l.source === "custom").length;
      const created = await lmsApi.createLesson(groupId, {
        title: lessonTitle.trim(),
        order_index: customCount,
      });
      setLessonTitle("");
      setActiveLessonId(created.id);
      notify(t("groupBuilder.toast.lessonCreated"), "success");
      await loadData();
    } catch (err) {
      notify(getApiErrorMessage(err, t("groupBuilder.toast.lessonCreateError")), "error");
    }
  };

  const handleRenameLesson = async (lessonId: string) => {
    if (!editingTitle.trim()) return;
    try {
      await lmsApi.updateLesson(lessonId, { title: editingTitle.trim() });
      setEditingLessonId(null);
      notify(t("groupBuilder.toast.lessonRenamed"), "success");
      await loadData();
    } catch (err) {
      notify(getApiErrorMessage(err, t("groupBuilder.toast.lessonRenameError")), "error");
    }
  };

  const handleDeleteLesson = async (lessonId: string) => {
    try {
      await lmsApi.deleteLesson(lessonId);
      if (activeLessonId === lessonId) setActiveLessonId(null);
      notify(t("groupBuilder.toast.lessonDeleted"), "success");
      await loadData();
    } catch (err) {
      notify(getApiErrorMessage(err, t("groupBuilder.toast.lessonDeleteError")), "error");
    }
  };

  const handleMoveCustomLesson = async (customIndex: number, delta: -1 | 1) => {
    const customLessons = lessons.filter((l) => l.source === "custom");
    const target = customIndex + delta;
    if (target < 0 || target >= customLessons.length) return;
    const reordered = [...customLessons];
    const [moved] = reordered.splice(customIndex, 1);
    reordered.splice(target, 0, moved);
    await lmsApi.reorderLessons(
      groupId,
      reordered.map((l) => l.id)
    );
    await loadData();
  };

  const handleToggleHideShared = async (lesson: Lesson) => {
    try {
      await lmsApi.customizeSharedLesson(groupId, lesson.id, {
        is_hidden: !lesson.is_hidden,
        custom_title: lesson.title !== lesson.original_title ? lesson.title : null,
        custom_notes: lesson.custom_notes ?? null,
      });
      notify(
        !lesson.is_hidden
          ? t("groupBuilder.toast.sharedHidden")
          : t("groupBuilder.toast.sharedShown"),
        "success"
      );
      await loadData();
    } catch (err) {
      notify(getApiErrorMessage(err, t("groupBuilder.toast.saveError")), "error");
    }
  };

  const handleSaveSharedCustomization = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeLesson || activeLesson.source !== "shared") return;
    try {
      await lmsApi.customizeSharedLesson(groupId, activeLesson.id, {
        is_hidden: Boolean(activeLesson.is_hidden),
        custom_title: customTitle.trim() || null,
        custom_notes: customNotes.trim() || null,
      });
      notify(t("groupBuilder.toast.customizationSaved"), "success");
      await loadData();
    } catch (err) {
      notify(getApiErrorMessage(err, t("groupBuilder.toast.saveError")), "error");
    }
  };

  const handleUploadFiles = async (files: File[]) => {
    if (!activeLesson || files.length === 0) return;
    setUploading(true);
    try {
      const overrideGid = activeLesson.source === "shared" ? groupId : null;
      for (const file of files) {
        setUploadProgress(0);
        await lmsApi.uploadMaterial(activeLesson.id, file, file.name, setUploadProgress, overrideGid);
      }
      notify(
        overrideGid
          ? t("groupBuilder.toast.groupMaterialAdded")
          : t("groupBuilder.toast.materialUploaded"),
        "success"
      );
      await loadData();
    } catch (err) {
      notify(getApiErrorMessage(err, t("groupBuilder.toast.uploadError")), "error");
    } finally {
      setUploading(false);
      setUploadProgress(0);
    }
  };

  const handleDeleteMaterial = async (materialId: string) => {
    try {
      await lmsApi.deleteMaterial(materialId);
      if (previewHtml?.id === materialId) setPreviewHtml(null);
      notify(t("groupBuilder.toast.materialDeleted"), "success");
      await loadData();
    } catch (err) {
      notify(getApiErrorMessage(err, t("groupBuilder.toast.materialDeleteError")), "error");
    }
  };

  const handleAddYouTube = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeLesson || !ytUrl.trim()) return;
    try {
      await lmsApi.addYouTubeMaterial(activeLesson.id, {
        title: ytTitle.trim() || t("groupBuilder.defaultYoutubeTitle"),
        youtube_url: ytUrl.trim(),
        override_group_id: activeLesson.source === "shared" ? groupId : null,
      });
      setYtTitle("");
      setYtUrl("");
      notify(t("groupBuilder.toast.youtubeAttached"), "success");
      await loadData();
    } catch (err) {
      notify(getApiErrorMessage(err, t("groupBuilder.toast.youtubeError")), "error");
    }
  };

  const handleDeleteAssignment = async (assignmentId: string) => {
    try {
      await lmsApi.deleteAssignment(assignmentId);
      notify(t("groupBuilder.toast.assignmentDeleted"), "success");
      await loadData();
    } catch (err) {
      notify(getApiErrorMessage(err, t("groupBuilder.toast.assignmentDeleteError")), "error");
    }
  };

  const handleSaveToTemplateBank = async (assignmentId: string) => {
    try {
      await centerApi.saveAssignmentToBank(assignmentId, true);
      notify(t("groupBuilder.toast.savedToBank"), "success");
    } catch (err) {
      notify(getApiErrorMessage(err, t("groupBuilder.toast.saveToBankError")), "error");
    }
  };

  const handleChangeGroupLevel = async (moduleId: string | null) => {
    setUpdatingLevel(true);
    try {
      await lmsApi.updateGroupLevel(groupId, moduleId);
      notify(t("groupBuilder.toast.levelUpdated"), "success");
      await loadData();
    } catch (err) {
      notify(getApiErrorMessage(err, t("groupBuilder.toast.levelUpdateError")), "error");
    } finally {
      setUpdatingLevel(false);
    }
  };

  const handleToggleCompleted = async (lesson: Lesson) => {
    try {
      const nextCompleted = !lesson.is_completed;
      await lmsApi.updateLessonProgress(groupId, lesson.id, { is_completed: nextCompleted });
      notify(
        nextCompleted
          ? t("groupBuilder.toast.markedCompleted", { title: lesson.title })
          : t("groupBuilder.toast.unmarkedCompleted", { title: lesson.title }),
        "success"
      );
      await loadData();
    } catch (err) {
      notify(getApiErrorMessage(err, t("groupBuilder.toast.statusUpdateError")), "error");
    }
  };

  const handleToggleManualUnlock = async (lesson: Lesson) => {
    try {
      const nextUnlocked = !lesson.is_unlocked;
      await lmsApi.updateLessonProgress(groupId, lesson.id, { is_unlocked: nextUnlocked });
      notify(
        nextUnlocked
          ? t("groupBuilder.toast.manuallyUnlocked", { title: lesson.title })
          : t("groupBuilder.toast.locked", { title: lesson.title }),
        "success"
      );
      await loadData();
    } catch (err) {
      notify(getApiErrorMessage(err, t("groupBuilder.toast.lessonStateError")), "error");
    }
  };

  const handleUnlockUpTo = async (lesson: Lesson, markCompleted = false) => {
    try {
      const res = await lmsApi.unlockLessonsUpTo(groupId, lesson.id, markCompleted);
      notify(t("groupBuilder.toast.unlockedUpTo", { count: res.unlocked_count }), "success");
      await loadData();
    } catch (err) {
      notify(getApiErrorMessage(err, t("groupBuilder.toast.unlockError")), "error");
    }
  };

  const sharedLessons = lessons.filter((l) => l.source === "shared");
  const customLessons = lessons.filter((l) => l.source !== "shared");

  // Group shared lessons by module (level) while preserving order
  const sharedByModule: Array<{
    moduleId: string;
    moduleTitle: string;
    levelStatus: Lesson["level_status"];
    items: Lesson[];
  }> = [];
  for (const l of sharedLessons) {
    const mid = l.module_id ?? "default";
    let bucket = sharedByModule.find((b) => b.moduleId === mid);
    if (!bucket) {
      bucket = {
        moduleId: mid,
        moduleTitle: l.module_title ?? t("groupBuilder.defaultLevel"),
        levelStatus: l.level_status,
        items: [],
      };
      sharedByModule.push(bucket);
    }
    bucket.items.push(l);
  }

  const courseModules = group?.course_modules ?? [];
  const currentModIdx = courseModules.findIndex((m) => m.id === group?.course_module_id);
  const nextLevelModule =
    currentModIdx >= 0 && currentModIdx + 1 < courseModules.length
      ? courseModules[currentModIdx + 1]
      : null;

  const allowVideo = Boolean(group?.effective_features.server_video_upload_enabled);
  const acceptString = allowVideo
    ? ".html,.htm,.pdf,.docx,.jpg,.jpeg,.png,.mp4,.webm"
    : ".html,.htm,.pdf,.docx,.jpg,.jpeg,.png";

  const getMaterialTypeLabel = (materialType: string): string => {
    const key = `groupBuilder.materials.types.${materialType}`;
    const translated = t(key, { defaultValue: "" });
    return translated || materialType;
  };

  const getAssignmentTypeLabel = (assignmentType: string): string => {
    const key = `groupBuilder.assignments.types.${assignmentType}`;
    const translated = t(key, { defaultValue: "" });
    return translated || assignmentType;
  };

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Link
            to="/teacher"
            className="text-xs text-slate-500 hover:text-indigo-600 inline-flex items-center gap-1 mb-1"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> {t("groupBuilder.backToDashboard")}
          </Link>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-bold text-slate-900">
              {group?.name ?? t("groupBuilder.defaultGroupName")}
            </h1>
            {group?.module_title && (
              <span className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-full bg-indigo-50 text-indigo-700 font-medium">
                <BookCopy className="w-3.5 h-3.5" />
                {group.course_title ? `${group.course_title} → ` : ""}
                {group.module_title}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500">{group?.subject || group?.code}</p>

          {/* Teacher Group Level Selector & Upgrade Bar */}
          {availableLevels.length > 0 && (
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-semibold text-slate-500">
                {t("groupBuilder.groupLevel")}
              </span>
              <select
                disabled={updatingLevel}
                value={group?.course_module_id ?? ""}
                onChange={(e) => void handleChangeGroupLevel(e.target.value || null)}
                className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white text-slate-800"
              >
                <option value="">{t("groupBuilder.noLevelAssigned")}</option>
                {availableLevels.map((c) => (
                  <optgroup key={c.course_id} label={`${c.course_title} (${c.course_code})`}>
                    {c.modules.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.title}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
              {nextLevelModule && (
                <button
                  type="button"
                  disabled={updatingLevel}
                  onClick={() => void handleChangeGroupLevel(nextLevelModule.id)}
                  className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <ArrowUpCircle className="w-3.5 h-3.5" />
                  {t("groupBuilder.upgradeLevel", { title: nextLevelModule.title })}
                </button>
              )}
            </div>
          )}
        </div>

        <div className="inline-flex bg-white border border-slate-200 rounded-lg p-1">
          <button
            onClick={() => setTab("lessons")}
            className={`px-4 py-1.5 rounded-md text-sm font-medium cursor-pointer ${
              tab === "lessons" ? "bg-indigo-600 text-white" : "text-slate-600"
            }`}
          >
            {t("groupBuilder.tabs.lessons")}
          </button>
          <button
            onClick={() => setTab("assignments")}
            className={`px-4 py-1.5 rounded-md text-sm font-medium cursor-pointer ${
              tab === "assignments" ? "bg-indigo-600 text-white" : "text-slate-600"
            }`}
          >
            {t("groupBuilder.tabs.assignments", { count: assignments.length })}
          </button>
          <button
            onClick={() => setTab("attendance")}
            className={`px-4 py-1.5 rounded-md text-sm font-medium cursor-pointer ${
              tab === "attendance" ? "bg-indigo-600 text-white" : "text-slate-600"
            }`}
          >
            {t("groupBuilder.tabs.attendance")}
          </button>
          <button
            onClick={() => setTab("leaderboard")}
            className={`px-3.5 py-1.5 rounded-md text-sm font-medium inline-flex items-center gap-1 cursor-pointer ${
              tab === "leaderboard" ? "bg-amber-500 text-white" : "text-slate-600"
            }`}
          >
            <Trophy className="w-3.5 h-3.5" /> {t("groupBuilder.tabs.leaderboard")}
          </button>
        </div>
      </div>

      {tab === "leaderboard" ? (
        <GroupLeaderboardPanel groupId={groupId} />
      ) : tab === "attendance" ? (
        <AttendanceTab groupId={groupId} />
      ) : tab === "lessons" ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-4 h-fit">
            {sharedByModule.length > 0 && (
              <div className="space-y-3">
                {sharedByModule.map((section) => (
                  <div key={section.moduleId} className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-[11px] font-semibold uppercase tracking-wider text-indigo-700 truncate">
                        {section.moduleTitle} ({section.items.length})
                      </div>
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded font-semibold shrink-0 ${
                          section.levelStatus === "previous_level"
                            ? "bg-emerald-100 text-emerald-700"
                            : section.levelStatus === "current_level"
                              ? "bg-indigo-100 text-indigo-700"
                              : "bg-slate-200 text-slate-600"
                        }`}
                      >
                        {section.levelStatus === "previous_level"
                          ? t("groupBuilder.levelStatus.previous")
                          : section.levelStatus === "current_level"
                            ? t("groupBuilder.levelStatus.current")
                            : t("groupBuilder.levelStatus.future")}
                      </span>
                    </div>
                    {section.items.map((l, idx) => (
                      <div
                        key={l.id}
                        className={`rounded-lg px-2.5 py-2 transition flex items-center justify-between gap-1 ${
                          l.id === activeLessonId
                            ? "bg-indigo-50 text-indigo-700"
                            : "hover:bg-slate-50 text-slate-700"
                        } ${l.is_hidden || l.level_status === "future_level" ? "opacity-60" : ""}`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setActiveLessonId(l.id);
                            setPreviewHtml(null);
                          }}
                          className="flex-1 text-left text-sm min-w-0 cursor-pointer"
                        >
                          <div className="font-medium truncate flex items-center gap-1.5">
                            {l.is_completed ? (
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                            ) : l.is_unlocked ? (
                              <Unlock className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                            ) : (
                              <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            )}
                            <span className="truncate">
                              {idx + 1}. {l.title}
                            </span>
                          </div>
                          <div className="text-[10px] text-slate-400 pl-5">
                            {t("groupBuilder.materialsCount", { count: l.materials.length })} •{" "}
                            {l.is_completed
                              ? t("groupBuilder.lessonStatus.completedOpen")
                              : l.is_unlocked
                                ? t("groupBuilder.lessonStatus.manuallyUnlocked")
                                : t("groupBuilder.lessonStatus.locked")}
                            {l.is_hidden ? ` • ${t("groupBuilder.lessonStatus.hidden")}` : ""}
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleToggleHideShared(l)}
                          className="p-1 text-slate-400 hover:text-indigo-600 cursor-pointer"
                          title={
                            l.is_hidden
                              ? t("groupBuilder.unhideForGroup")
                              : t("groupBuilder.hideForGroup")
                          }
                          aria-label={
                            l.is_hidden
                              ? t("groupBuilder.unhideForGroup")
                              : t("groupBuilder.hideForGroup")
                          }
                        >
                          {l.is_hidden ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-2.5 pt-2 border-t border-slate-100">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                {t("groupBuilder.customLessonsTitle", { count: customLessons.length })}
              </div>
              <form onSubmit={handleCreateLesson} className="flex gap-2">
                <input
                  placeholder={t("groupBuilder.addCustomLessonPlaceholder")}
                  value={lessonTitle}
                  onChange={(e) => setLessonTitle(e.target.value)}
                  className="flex-1 px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
                />
                <button
                  type="submit"
                  title={t("groupBuilder.addLessonTitle")}
                  aria-label={t("groupBuilder.addLessonTitle")}
                  className="px-3 py-1.5 bg-indigo-600 text-white rounded-lg text-xs font-medium cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                </button>
              </form>

              <div className="space-y-1.5">
                {customLessons.map((l, i) => (
                  <div
                    key={l.id}
                    className={`rounded-lg px-2.5 py-2 transition flex items-center justify-between gap-1 ${
                      l.id === activeLessonId
                        ? "bg-indigo-50 text-indigo-700"
                        : "hover:bg-slate-50 text-slate-700"
                    }`}
                  >
                    {editingLessonId === l.id ? (
                      <div className="flex items-center gap-1 flex-1">
                        <input
                          value={editingTitle}
                          onChange={(e) => setEditingTitle(e.target.value)}
                          className="flex-1 px-2 py-1 text-xs border border-indigo-300 rounded bg-white text-slate-900"
                        />
                        <button
                          type="button"
                          onClick={() => void handleRenameLesson(l.id)}
                          title={t("groupBuilder.saveRenameTitle")}
                          aria-label={t("groupBuilder.saveRenameTitle")}
                          className="p-1 text-emerald-600 cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setActiveLessonId(l.id);
                          setPreviewHtml(null);
                        }}
                        className="flex-1 text-left text-sm min-w-0 cursor-pointer"
                      >
                        <div className="font-medium truncate flex items-center gap-1.5">
                          {l.is_completed ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          ) : l.is_unlocked ? (
                            <Unlock className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                          ) : (
                            <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          )}
                          <span className="truncate">
                            {i + 1}. {l.title}
                          </span>
                        </div>
                        <div className="text-[10px] text-slate-400 pl-5">
                          {t("groupBuilder.materialsCount", { count: l.materials.length })} •{" "}
                          {l.is_completed
                            ? t("groupBuilder.lessonStatus.completed")
                            : l.is_unlocked
                              ? t("groupBuilder.lessonStatus.open")
                              : t("groupBuilder.lessonStatus.locked")}
                        </div>
                      </button>
                    )}

                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        type="button"
                        disabled={i === 0}
                        onClick={() => void handleMoveCustomLesson(i, -1)}
                        title={t("groupBuilder.moveUpTitle")}
                        aria-label={t("groupBuilder.moveUpTitle")}
                        className="p-1 text-slate-400 hover:text-slate-700 disabled:opacity-30 cursor-pointer"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={i === customLessons.length - 1}
                        onClick={() => void handleMoveCustomLesson(i, 1)}
                        title={t("groupBuilder.moveDownTitle")}
                        aria-label={t("groupBuilder.moveDownTitle")}
                        className="p-1 text-slate-400 hover:text-slate-700 disabled:opacity-30 cursor-pointer"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingLessonId(l.id);
                          setEditingTitle(l.title);
                        }}
                        title={t("groupBuilder.renameLessonTitle")}
                        aria-label={t("groupBuilder.renameLessonTitle")}
                        className="p-1 text-slate-400 hover:text-indigo-600 cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteLesson(l.id)}
                        title={t("groupBuilder.deleteLessonTitle")}
                        aria-label={t("groupBuilder.deleteLessonTitle")}
                        className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="lg:col-span-2 space-y-5">
            {activeLesson ? (
              <>
                {/* Lesson Progression & Unlock Controls */}
                <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-semibold text-slate-900 flex items-center gap-2">
                      {activeLesson.is_completed ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700">
                          <CheckCircle2 className="w-3.5 h-3.5" />{" "}
                          {t("groupBuilder.progress.completedBadge")}
                        </span>
                      ) : activeLesson.is_unlocked ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700">
                          <Unlock className="w-3.5 h-3.5" />{" "}
                          {t("groupBuilder.progress.unlockedBadge")}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">
                          <Lock className="w-3.5 h-3.5" />{" "}
                          {t("groupBuilder.progress.lockedBadge")}
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-slate-500 mt-1">
                      {activeLesson.level_status === "future_level"
                        ? t("groupBuilder.progress.futureLevelHint")
                        : t("groupBuilder.progress.completedHint")}
                    </p>
                  </div>

                  {activeLesson.level_status !== "future_level" && (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleToggleCompleted(activeLesson)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition ${
                          activeLesson.is_completed
                            ? "bg-emerald-600 hover:bg-emerald-700 text-white"
                            : "bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-300"
                        }`}
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        {activeLesson.is_completed
                          ? t("groupBuilder.progress.completedButton")
                          : t("groupBuilder.progress.markCompletedButton")}
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleToggleManualUnlock(activeLesson)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 border cursor-pointer transition ${
                          activeLesson.is_unlocked
                            ? "bg-white hover:bg-rose-50 text-slate-700 border-slate-300"
                            : "bg-indigo-600 hover:bg-indigo-700 text-white border-indigo-600"
                        }`}
                      >
                        {activeLesson.is_unlocked ? (
                          <>
                            <Lock className="w-3.5 h-3.5" /> {t("groupBuilder.progress.lockButton")}
                          </>
                        ) : (
                          <>
                            <Unlock className="w-3.5 h-3.5" />{" "}
                            {t("groupBuilder.progress.unlockManuallyButton")}
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleUnlockUpTo(activeLesson, false)}
                        className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-700 cursor-pointer"
                        title={t("groupBuilder.progress.unlockUpToTitle")}
                      >
                        {t("groupBuilder.progress.unlockUpToButton")}
                      </button>
                    </div>
                  )}
                </div>

                {activeLesson.source === "shared" && (
                  <form
                    onSubmit={handleSaveSharedCustomization}
                    className="bg-indigo-50/60 border border-indigo-200 rounded-xl p-4 space-y-3"
                  >
                    <div className="flex items-center justify-between">
                      <div className="text-xs font-semibold text-indigo-900">
                        {t("groupBuilder.override.title")}
                      </div>
                      <span className="text-[11px] text-indigo-600">
                        {t("groupBuilder.override.original", { title: activeLesson.original_title })}
                      </span>
                    </div>
                    <input
                      placeholder={t("groupBuilder.override.customTitlePlaceholder")}
                      value={customTitle}
                      onChange={(e) => setCustomTitle(e.target.value)}
                      className="w-full px-3 py-1.5 text-xs border border-indigo-200 rounded-lg bg-white"
                    />
                    <textarea
                      rows={2}
                      placeholder={t("groupBuilder.override.customNotesPlaceholder")}
                      value={customNotes}
                      onChange={(e) => setCustomNotes(e.target.value)}
                      className="w-full px-3 py-1.5 text-xs border border-indigo-200 rounded-lg bg-white resize-none"
                    />
                    <button
                      type="submit"
                      className="px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Save className="w-3.5 h-3.5" /> {t("groupBuilder.override.save")}
                    </button>
                  </form>
                )}

                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                  <h3 className="font-semibold text-slate-900">
                    {activeLesson.title} —{" "}
                    {activeLesson.source === "shared"
                      ? t("groupBuilder.materials.addGroupOnly")
                      : t("groupBuilder.materials.upload")}
                  </h3>

                  <FileDropzone
                    accept={acceptString}
                    multiple
                    uploading={uploading}
                    progress={uploadProgress}
                    helperText={
                      activeLesson.source === "shared"
                        ? t("groupBuilder.materials.helperShared")
                        : allowVideo
                          ? t("groupBuilder.materials.helperVideo")
                          : t("groupBuilder.materials.helperStandard")
                    }
                    onFilesSelected={(files) => void handleUploadFiles(files)}
                  />

                  <form onSubmit={handleAddYouTube} className="pt-3 border-t border-slate-100 flex flex-wrap gap-2">
                    <input
                      placeholder={t("groupBuilder.materials.youtubeTitlePlaceholder")}
                      value={ytTitle}
                      onChange={(e) => setYtTitle(e.target.value)}
                      className="flex-1 min-w-[160px] px-3 py-2 text-xs border border-slate-300 rounded-lg"
                    />
                    <input
                      placeholder={t("groupBuilder.materials.youtubeUrlPlaceholder")}
                      value={ytUrl}
                      onChange={(e) => setYtUrl(e.target.value)}
                      className="flex-[2] min-w-[220px] px-3 py-2 text-xs border border-slate-300 rounded-lg"
                    />
                    <button
                      type="submit"
                      className="px-3.5 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Youtube className="w-4 h-4" /> {t("groupBuilder.materials.attachYoutube")}
                    </button>
                  </form>
                </div>

                <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
                  {activeLesson.materials.map((m) => (
                    <div key={m.id} className="p-4 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        {m.material_type === "html_presentation" ? (
                          <FileCode2 className="w-5 h-5 text-indigo-600 shrink-0" />
                        ) : m.material_type === "youtube_video" || m.material_type === "server_video" ? (
                          <Film className="w-5 h-5 text-rose-600 shrink-0" />
                        ) : (
                          <FileText className="w-5 h-5 text-slate-500 shrink-0" />
                        )}
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-medium text-slate-900 truncate">{m.title}</span>
                            {activeLesson.source === "shared" && (
                              <span
                                className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${
                                  m.is_group_addition
                                    ? "bg-emerald-100 text-emerald-700"
                                    : "bg-indigo-100 text-indigo-700"
                                }`}
                              >
                                {m.is_group_addition
                                  ? t("groupBuilder.materials.groupExtraBadge")
                                  : t("groupBuilder.materials.sharedBadge")}
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-slate-400">
                            {getMaterialTypeLabel(m.material_type)}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {m.material_type === "html_presentation" && (
                          <button
                            onClick={() => setPreviewHtml(m)}
                            className="px-3 py-1.5 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 rounded-lg text-xs font-medium cursor-pointer"
                          >
                            {t("groupBuilder.materials.previewHtml")}
                          </button>
                        )}
                        {(activeLesson.source !== "shared" || m.is_group_addition) && (
                          <button
                            type="button"
                            onClick={() => void handleDeleteMaterial(m.id)}
                            className="p-1.5 text-slate-400 hover:text-rose-600 cursor-pointer"
                            title={t("groupBuilder.materials.deleteTitle")}
                            aria-label={t("groupBuilder.materials.deleteTitle")}
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                  {activeLesson.materials.length === 0 && (
                    <div className="p-6 text-center text-xs text-slate-400">
                      {t("groupBuilder.materials.empty")}
                    </div>
                  )}
                </div>

                {previewHtml && (
                  <HtmlPresentationFrame materialId={previewHtml.id} title={previewHtml.title} />
                )}
              </>
            ) : (
              <div className="bg-white border border-dashed border-slate-300 rounded-xl p-10 text-center text-sm text-slate-400">
                {t("groupBuilder.selectLessonEmpty")}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-semibold text-base text-slate-900">
                {t("groupBuilder.assignments.title", { count: assignments.length })}
              </h2>
              <p className="text-xs text-slate-500">
                {t("groupBuilder.assignments.subtitle")}
              </p>
            </div>
            <button
              onClick={() => setShowAssignmentModal(true)}
              className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" /> {t("groupBuilder.assignments.newAssignment")}
            </button>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-[11px] uppercase text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3 w-12">{t("groupBuilder.assignments.table.number")}</th>
                    <th className="px-4 py-3">{t("groupBuilder.assignments.table.name")}</th>
                    <th className="px-4 py-3">{t("groupBuilder.assignments.table.type")}</th>
                    <th className="px-4 py-3">{t("groupBuilder.assignments.table.gradingMode")}</th>
                    <th className="px-4 py-3 text-center">
                      {t("groupBuilder.assignments.table.maxScore")}
                    </th>
                    <th className="px-4 py-3">{t("groupBuilder.assignments.table.dueDate")}</th>
                    <th className="px-4 py-3 text-center">
                      {t("groupBuilder.assignments.table.progress")}
                    </th>
                    <th className="px-4 py-3 text-right">
                      {t("groupBuilder.assignments.table.actions")}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {assignments.map((a, idx) => (
                    <tr key={a.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3 text-slate-400 font-medium">{idx + 1}</td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-900">{a.title}</div>
                        {a.lesson_title && (
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            {t("groupBuilder.assignments.lessonLabel")}{" "}
                            <span className="text-indigo-700 font-medium">{a.lesson_title}</span> (
                            {a.is_unlocked
                              ? t("groupBuilder.assignments.unlocked")
                              : t("groupBuilder.assignments.unlocksWhenCompleted")}
                            )
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`px-2 py-0.5 rounded-md font-semibold uppercase text-[10px] ${
                            a.assignment_type === "ielts"
                              ? "bg-blue-50 text-blue-700"
                              : a.assignment_type === "python"
                                ? "bg-emerald-50 text-emerald-700"
                                : "bg-indigo-50 text-indigo-700"
                          }`}
                        >
                          {getAssignmentTypeLabel(a.assignment_type)}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                            a.grading_mode === "auto"
                              ? "bg-emerald-100 text-emerald-700"
                              : "bg-slate-100 text-slate-700"
                          }`}
                        >
                          {a.grading_mode === "auto"
                            ? t("groupBuilder.assignments.gradingMode.auto")
                            : t("groupBuilder.assignments.gradingMode.manual")}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-center font-semibold text-slate-800">
                        {a.max_score}
                      </td>
                      <td className="px-4 py-3 text-slate-500 whitespace-nowrap">
                        {a.due_at
                          ? formatDateTime(a.due_at)
                          : t("groupBuilder.assignments.noDueDate")}
                      </td>
                      <td className="px-4 py-3 text-center whitespace-nowrap">
                        <span className="font-semibold text-indigo-700">{a.submitted_count ?? 0}</span>
                        <span className="text-slate-400"> / {a.total_students ?? 0}</span>
                        <div className="text-[10px] text-emerald-700">
                          {t("groupBuilder.assignments.gradedCount", { count: a.graded_count ?? 0 })}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <Link
                            to={`/teacher/assignments/${a.id}/submissions`}
                            className="px-3 py-1.5 bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 rounded-lg text-xs font-semibold inline-flex items-center gap-1"
                          >
                            <ClipboardCheck className="w-3.5 h-3.5" />{" "}
                            {t("groupBuilder.assignments.viewResults")}
                          </Link>
                          <button
                            type="button"
                            onClick={() => void handleSaveToTemplateBank(a.id)}
                            className="p-1.5 text-slate-400 hover:text-emerald-600 cursor-pointer"
                            title={t("groupBuilder.assignments.saveToBankTitle")}
                            aria-label={t("groupBuilder.assignments.saveToBankTitle")}
                          >
                            <BookmarkPlus className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingAssignmentId(a.id);
                              setShowAssignmentModal(true);
                            }}
                            className="p-1.5 text-slate-400 hover:text-indigo-600 cursor-pointer"
                            title={t("groupBuilder.assignments.editTitle")}
                            aria-label={t("groupBuilder.assignments.editTitle")}
                          >
                            <Pencil className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteAssignment(a.id)}
                            className="p-1.5 text-slate-400 hover:text-rose-600 cursor-pointer"
                            title={t("groupBuilder.assignments.deleteTitle")}
                            aria-label={t("groupBuilder.assignments.deleteTitle")}
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {assignments.length === 0 && (
                    <tr>
                      <td colSpan={8} className="px-4 py-10 text-center text-sm text-slate-400">
                        {t("groupBuilder.assignments.empty")}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {showAssignmentModal && group && (
        <AssignmentBuilderModal
          groupId={groupId}
          features={group.effective_features}
          lessons={lessons}
          editingAssignmentId={editingAssignmentId}
          onClose={() => {
            setShowAssignmentModal(false);
            setEditingAssignmentId(null);
          }}
          onSaved={() => {
            void loadData();
          }}
        />
      )}
    </div>
  );
};
