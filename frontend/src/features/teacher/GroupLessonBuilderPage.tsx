import React, { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  BookCopy,
  Check,
  ClipboardCheck,
  Eye,
  EyeOff,
  FileCode2,
  FileText,
  Film,
  Pencil,
  Plus,
  Save,
  Trash2,
  Youtube,
} from "lucide-react";
import { getApiErrorMessage } from "../../api/client";
import { lmsApi, type AssignmentSummary } from "../../api/endpoints";
import { useToast } from "../../components/ui/ToastContext";
import type { Lesson, LessonMaterial, StudyGroup } from "../../types/lms";
import { FileDropzone } from "../../components/viewers/FileDropzone";
import { HtmlPresentationFrame } from "../../components/viewers/HtmlPresentationFrame";
import { AssignmentBuilderModal } from "./assignments/AssignmentBuilderModal";
import { AttendanceTab } from "./AttendanceTab";

export const GroupLessonBuilderPage: React.FC = () => {
  const { groupId = "" } = useParams();
  const { notify } = useToast();
  const [group, setGroup] = useState<StudyGroup | null>(null);
  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [assignments, setAssignments] = useState<AssignmentSummary[]>([]);
  const [tab, setTab] = useState<"lessons" | "assignments" | "attendance">("lessons");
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
    const [myGroups, gLessons, gAssignments] = await Promise.all([
      lmsApi.listMyGroups(),
      lmsApi.listGroupLessons(groupId),
      lmsApi.listGroupAssignments(groupId),
    ]);
    setGroup(myGroups.find((g) => g.id === groupId) ?? null);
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
      notify("Individual guruh darsligi yaratildi.", "success");
      await loadData();
    } catch (err) {
      notify(getApiErrorMessage(err, "Failed to create lesson."), "error");
    }
  };

  const handleRenameLesson = async (lessonId: string) => {
    if (!editingTitle.trim()) return;
    try {
      await lmsApi.updateLesson(lessonId, { title: editingTitle.trim() });
      setEditingLessonId(null);
      notify("Lesson renamed.", "success");
      await loadData();
    } catch (err) {
      notify(getApiErrorMessage(err, "Failed to rename lesson."), "error");
    }
  };

  const handleDeleteLesson = async (lessonId: string) => {
    try {
      await lmsApi.deleteLesson(lessonId);
      if (activeLessonId === lessonId) setActiveLessonId(null);
      notify("Lesson deleted.", "success");
      await loadData();
    } catch (err) {
      notify(getApiErrorMessage(err, "Failed to delete lesson."), "error");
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
          ? "Umumiy dars ushbu guruh uchun yashirildi."
          : "Umumiy dars ushbu guruh uchun qayta yoqildi.",
        "success"
      );
      await loadData();
    } catch (err) {
      notify(getApiErrorMessage(err, "Saqlab bo'lmadi."), "error");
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
      notify("Ushbu guruh uchun individual sozlama saqlandi.", "success");
      await loadData();
    } catch (err) {
      notify(getApiErrorMessage(err, "Saqlab bo'lmadi."), "error");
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
          ? "Qo'shimcha individual material faqat shu guruhga qo'shildi."
          : "Material uploaded.",
        "success"
      );
      await loadData();
    } catch (err) {
      notify(getApiErrorMessage(err, "Upload failed."), "error");
    } finally {
      setUploading(false);
      setUploadProgress(0);
    }
  };

  const handleDeleteMaterial = async (materialId: string) => {
    try {
      await lmsApi.deleteMaterial(materialId);
      if (previewHtml?.id === materialId) setPreviewHtml(null);
      notify("Material deleted.", "success");
      await loadData();
    } catch (err) {
      notify(getApiErrorMessage(err, "Failed to delete material."), "error");
    }
  };

  const handleAddYouTube = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeLesson || !ytUrl.trim()) return;
    try {
      await lmsApi.addYouTubeMaterial(activeLesson.id, {
        title: ytTitle.trim() || "YouTube Lesson Video",
        youtube_url: ytUrl.trim(),
        override_group_id: activeLesson.source === "shared" ? groupId : null,
      });
      setYtTitle("");
      setYtUrl("");
      notify("YouTube video attached.", "success");
      await loadData();
    } catch (err) {
      notify(getApiErrorMessage(err, "Invalid YouTube URL."), "error");
    }
  };

  const handleDeleteAssignment = async (assignmentId: string) => {
    try {
      await lmsApi.deleteAssignment(assignmentId);
      notify("Assignment deleted.", "success");
      await loadData();
    } catch (err) {
      notify(getApiErrorMessage(err, "Failed to delete assignment."), "error");
    }
  };

  const sharedLessons = lessons.filter((l) => l.source === "shared");
  const customLessons = lessons.filter((l) => l.source !== "shared");
  const allowVideo = Boolean(group?.effective_features.server_video_upload_enabled);
  const acceptString = allowVideo
    ? ".html,.htm,.pdf,.docx,.jpg,.jpeg,.png,.mp4,.webm"
    : ".html,.htm,.pdf,.docx,.jpg,.jpeg,.png";

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Link
            to="/teacher"
            className="text-xs text-slate-500 hover:text-indigo-600 inline-flex items-center gap-1 mb-1"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Back to Dashboard
          </Link>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-bold text-slate-900">{group?.name ?? "Study Group"}</h1>
            {group?.module_title && (
              <span className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-full bg-indigo-50 text-indigo-700 font-medium">
                <BookCopy className="w-3.5 h-3.5" />
                {group.course_title ? `${group.course_title} → ` : ""}
                {group.module_title}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500">{group?.subject || group?.code}</p>
        </div>

        <div className="inline-flex bg-white border border-slate-200 rounded-lg p-1">
          <button
            onClick={() => setTab("lessons")}
            className={`px-4 py-1.5 rounded-md text-sm font-medium cursor-pointer ${
              tab === "lessons" ? "bg-indigo-600 text-white" : "text-slate-600"
            }`}
          >
            Lessons & Materials
          </button>
          <button
            onClick={() => setTab("assignments")}
            className={`px-4 py-1.5 rounded-md text-sm font-medium cursor-pointer ${
              tab === "assignments" ? "bg-indigo-600 text-white" : "text-slate-600"
            }`}
          >
            Assignments ({assignments.length})
          </button>
          <button
            onClick={() => setTab("attendance")}
            className={`px-4 py-1.5 rounded-md text-sm font-medium cursor-pointer ${
              tab === "attendance" ? "bg-indigo-600 text-white" : "text-slate-600"
            }`}
          >
            Davomat
          </button>
        </div>
      </div>

      {tab === "attendance" ? (
        <AttendanceTab groupId={groupId} />
      ) : tab === "lessons" ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-4 h-fit">
            {sharedLessons.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-indigo-600">
                  Shared Level Curriculum ({sharedLessons.length})
                </div>
                {sharedLessons.map((l, idx) => (
                  <div
                    key={l.id}
                    className={`rounded-lg px-2.5 py-2 transition flex items-center justify-between gap-1 ${
                      l.id === activeLessonId
                        ? "bg-indigo-50 text-indigo-700"
                        : "hover:bg-slate-50 text-slate-700"
                    } ${l.is_hidden ? "opacity-50" : ""}`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setActiveLessonId(l.id);
                        setPreviewHtml(null);
                      }}
                      className="flex-1 text-left text-sm min-w-0 cursor-pointer"
                    >
                      <div className="font-medium truncate">
                        {idx + 1}. {l.title}
                      </div>
                      <div className="text-[10px] text-slate-400">
                        {l.materials.length} material(s) {l.is_hidden ? "• Hidden for students" : "• Shared"}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleToggleHideShared(l)}
                      className="p-1 text-slate-400 hover:text-indigo-600 cursor-pointer"
                      title={l.is_hidden ? "Unhide for this group" : "Hide for this group"}
                    >
                      {l.is_hidden ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-2.5 pt-2 border-t border-slate-100">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Individual Group Lessons ({customLessons.length})
              </div>
              <form onSubmit={handleCreateLesson} className="flex gap-2">
                <input
                  placeholder="Add custom lesson for this group..."
                  value={lessonTitle}
                  onChange={(e) => setLessonTitle(e.target.value)}
                  className="flex-1 px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
                />
                <button
                  type="submit"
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
                        <div className="font-medium truncate">
                          {i + 1}. {l.title}
                        </div>
                        <div className="text-[10px] text-slate-400">{l.materials.length} material(s)</div>
                      </button>
                    )}

                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        type="button"
                        disabled={i === 0}
                        onClick={() => void handleMoveCustomLesson(i, -1)}
                        className="p-1 text-slate-400 hover:text-slate-700 disabled:opacity-30 cursor-pointer"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={i === customLessons.length - 1}
                        onClick={() => void handleMoveCustomLesson(i, 1)}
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
                        className="p-1 text-slate-400 hover:text-indigo-600 cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteLesson(l.id)}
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
                {activeLesson.source === "shared" && (
                  <form
                    onSubmit={handleSaveSharedCustomization}
                    className="bg-indigo-50/60 border border-indigo-200 rounded-xl p-4 space-y-3"
                  >
                    <div className="flex items-center justify-between">
                      <div className="text-xs font-semibold text-indigo-900">
                        Individual Approach for This Group (Shared Lesson Override)
                      </div>
                      <span className="text-[11px] text-indigo-600">
                        Original: {activeLesson.original_title}
                      </span>
                    </div>
                    <input
                      placeholder="Optional custom title for this group only..."
                      value={customTitle}
                      onChange={(e) => setCustomTitle(e.target.value)}
                      className="w-full px-3 py-1.5 text-xs border border-indigo-200 rounded-lg bg-white"
                    />
                    <textarea
                      rows={2}
                      placeholder="Teacher's custom notes / extra instructions for this group..."
                      value={customNotes}
                      onChange={(e) => setCustomNotes(e.target.value)}
                      className="w-full px-3 py-1.5 text-xs border border-indigo-200 rounded-lg bg-white resize-none"
                    />
                    <button
                      type="submit"
                      className="px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Save className="w-3.5 h-3.5" /> Save Group Customization
                    </button>
                  </form>
                )}

                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                  <h3 className="font-semibold text-slate-900">
                    {activeLesson.title} —{" "}
                    {activeLesson.source === "shared"
                      ? "Add Extra Group-Only Materials"
                      : "Upload Materials"}
                  </h3>

                  <FileDropzone
                    accept={acceptString}
                    multiple
                    uploading={uploading}
                    progress={uploadProgress}
                    helperText={
                      activeLesson.source === "shared"
                        ? "Files dropped here are added ONLY to this group alongside the shared level content."
                        : allowVideo
                          ? "Supports .html presentations, .pdf, .docx, .jpg/.png, and .mp4/.webm videos"
                          : "Supports .html presentations, .pdf, .docx, .jpg/.png"
                    }
                    onFilesSelected={(files) => void handleUploadFiles(files)}
                  />

                  <form onSubmit={handleAddYouTube} className="pt-3 border-t border-slate-100 flex flex-wrap gap-2">
                    <input
                      placeholder="YouTube title"
                      value={ytTitle}
                      onChange={(e) => setYtTitle(e.target.value)}
                      className="flex-1 min-w-[160px] px-3 py-2 text-xs border border-slate-300 rounded-lg"
                    />
                    <input
                      placeholder="https://youtube.com/watch?v=..."
                      value={ytUrl}
                      onChange={(e) => setYtUrl(e.target.value)}
                      className="flex-[2] min-w-[220px] px-3 py-2 text-xs border border-slate-300 rounded-lg"
                    />
                    <button
                      type="submit"
                      className="px-3.5 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Youtube className="w-4 h-4" /> Attach YouTube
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
                                {m.is_group_addition ? "Group Extra" : "Shared"}
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-slate-400">{m.material_type}</div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {m.material_type === "html_presentation" && (
                          <button
                            onClick={() => setPreviewHtml(m)}
                            className="px-3 py-1.5 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 rounded-lg text-xs font-medium cursor-pointer"
                          >
                            Preview HTML
                          </button>
                        )}
                        {(activeLesson.source !== "shared" || m.is_group_addition) && (
                          <button
                            type="button"
                            onClick={() => void handleDeleteMaterial(m.id)}
                            className="p-1.5 text-slate-400 hover:text-rose-600 cursor-pointer"
                            title="Delete material"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                  {activeLesson.materials.length === 0 && (
                    <div className="p-6 text-center text-xs text-slate-400">
                      Drag and drop files above to add materials to this lesson.
                    </div>
                  )}
                </div>

                {previewHtml && (
                  <HtmlPresentationFrame materialId={previewHtml.id} title={previewHtml.title} />
                )}
              </>
            ) : (
              <div className="bg-white border border-dashed border-slate-300 rounded-xl p-10 text-center text-sm text-slate-400">
                Select a shared level lesson or create a custom lesson on the left.
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex justify-end">
            <button
              onClick={() => setShowAssignmentModal(true)}
              className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-sm font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" /> New Assignment
            </button>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
            {assignments.map((a) => (
              <div key={a.id} className="p-4 flex items-center justify-between gap-4">
                <div>
                  <div className="font-semibold text-sm text-slate-900">{a.title}</div>
                  <div className="text-xs text-slate-500 mt-0.5">
                    Type: <span className="font-medium uppercase">{a.assignment_type}</span> • Max Score:{" "}
                    {a.max_score}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingAssignmentId(a.id);
                      setShowAssignmentModal(true);
                    }}
                    className="px-3 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-lg text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                    title="Edit assignment"
                  >
                    <Pencil className="w-3.5 h-3.5" /> Edit
                  </button>
                  <Link
                    to={`/teacher/assignments/${a.id}/submissions`}
                    className="px-3.5 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-medium inline-flex items-center gap-1.5"
                  >
                    <ClipboardCheck className="w-3.5 h-3.5" /> Review Submissions
                  </Link>
                  <button
                    type="button"
                    onClick={() => void handleDeleteAssignment(a.id)}
                    className="p-1.5 text-slate-400 hover:text-rose-600 cursor-pointer"
                    title="Delete assignment"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
            {assignments.length === 0 && (
              <div className="p-8 text-center text-sm text-slate-400">No assignments created yet.</div>
            )}
          </div>
        </div>
      )}

      {showAssignmentModal && group && (
        <AssignmentBuilderModal
          groupId={groupId}
          features={group.effective_features}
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
