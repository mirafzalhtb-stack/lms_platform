import React, { useEffect, useState } from "react";
import {
  BookCopy,
  FileCode2,
  FileText,
  Film,
  Layers,
  Plus,
  Sparkles,
  Trash2,
  Youtube,
} from "lucide-react";
import { getApiErrorMessage } from "../../api/client";
import {
  coursesApi,
  lmsApi,
  type CourseDTO,
  type SharedModuleLessonDTO,
} from "../../api/endpoints";
import { useToast } from "../../components/ui/ToastContext";
import { FileDropzone } from "../../components/viewers/FileDropzone";

const ENGLISH_6_LEVELS = [
  "Level 1: Beginner (A1)",
  "Level 2: Elementary (A2)",
  "Level 3: Pre-Intermediate (B1)",
  "Level 4: Intermediate (B1+)",
  "Level 5: Upper-Intermediate (B2)",
  "Level 6: Advanced (C1)",
];

export const CoursesManagerPanel: React.FC<{ onCoursesChanged?: () => void }> = ({
  onCoursesChanged,
}) => {
  const { notify } = useToast();
  const [courses, setCourses] = useState<CourseDTO[]>([]);
  const [selectedCourseId, setSelectedCourseId] = useState<string | null>(null);
  const [selectedModuleId, setSelectedModuleId] = useState<string | null>(null);
  const [moduleLessons, setModuleLessons] = useState<SharedModuleLessonDTO[]>([]);
  const [activeLessonId, setActiveLessonId] = useState<string | null>(null);

  // Create Course form
  const [courseTitle, setCourseTitle] = useState("");
  const [courseCode, setCourseCode] = useState("");
  const [modulesText, setModulesText] = useState(ENGLISH_6_LEVELS.join("\n"));

  // Add single module / lesson
  const [newModTitle, setNewModTitle] = useState("");
  const [newLessonTitle, setNewLessonTitle] = useState("");
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [ytTitle, setYtTitle] = useState("");
  const [ytUrl, setYtUrl] = useState("");

  const loadCourses = async () => {
    const data = await coursesApi.listCourses();
    setCourses(data);
    if (!selectedCourseId && data.length > 0) {
      setSelectedCourseId(data[0].id);
      if (data[0].modules.length > 0) setSelectedModuleId(data[0].modules[0].id);
    }
    onCoursesChanged?.();
  };

  const loadModuleLessons = async (modId: string) => {
    const data = await coursesApi.listModuleLessons(modId);
    setModuleLessons(data);
    if (!activeLessonId || !data.some((l) => l.id === activeLessonId)) {
      setActiveLessonId(data[0]?.id ?? null);
    }
  };

  useEffect(() => {
    void loadCourses();
  }, []);

  useEffect(() => {
    if (selectedModuleId) void loadModuleLessons(selectedModuleId);
    else setModuleLessons([]);
  }, [selectedModuleId]);

  const selectedCourse = courses.find((c) => c.id === selectedCourseId) ?? null;
  const activeLesson = moduleLessons.find((l) => l.id === activeLessonId) ?? null;

  const handleCreateCourse = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const initial_modules = modulesText
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean);
      const created = await coursesApi.createCourse({
        title: courseTitle.trim(),
        code: courseCode.trim(),
        initial_modules,
      });
      setCourseTitle("");
      setCourseCode("");
      setSelectedCourseId(created.id);
      notify("Kurs va level modullari yaratildi.", "success");
      await loadCourses();
    } catch (err) {
      notify(getApiErrorMessage(err, "Kurs yaratib bo'lmadi."), "error");
    }
  };

  const handleAddModule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCourseId || !newModTitle.trim()) return;
    try {
      const created = await coursesApi.addModule(selectedCourseId, { title: newModTitle.trim() });
      setNewModTitle("");
      setSelectedModuleId(created.id);
      notify("Yangi level moduli qo'shildi.", "success");
      await loadCourses();
    } catch (err) {
      notify(getApiErrorMessage(err, "Modul qo'shib bo'lmadi."), "error");
    }
  };

  const handleCreateSharedLesson = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedModuleId || !newLessonTitle.trim()) return;
    try {
      const created = await coursesApi.createModuleLesson(selectedModuleId, {
        title: newLessonTitle.trim(),
      });
      setNewLessonTitle("");
      setActiveLessonId(created.id);
      notify("Umumiy darslik yaratildi.", "success");
      await loadModuleLessons(selectedModuleId);
      await loadCourses();
    } catch (err) {
      notify(getApiErrorMessage(err, "Darslik yaratib bo'lmadi."), "error");
    }
  };

  const handleUploadSharedFiles = async (files: File[]) => {
    if (!activeLessonId || !selectedModuleId) return;
    setUploading(true);
    try {
      for (const f of files) {
        setProgress(0);
        await lmsApi.uploadMaterial(activeLessonId, f, f.name, setProgress);
      }
      notify("Umumiy material yuklandi (barcha shu leveldagi guruhlarda ko'rinadi).", "success");
      await loadModuleLessons(selectedModuleId);
    } catch (err) {
      notify(getApiErrorMessage(err, "Yuklashda xato."), "error");
    } finally {
      setUploading(false);
      setProgress(0);
    }
  };

  const handleAddSharedYouTube = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeLessonId || !selectedModuleId || !ytUrl.trim()) return;
    try {
      await lmsApi.addYouTubeMaterial(activeLessonId, {
        title: ytTitle.trim() || "Shared Lesson Video",
        youtube_url: ytUrl.trim(),
      });
      setYtTitle("");
      setYtUrl("");
      notify("YouTube video umumiy darsga biriktirildi.", "success");
      await loadModuleLessons(selectedModuleId);
    } catch (err) {
      notify(getApiErrorMessage(err, "YouTube link xato."), "error");
    }
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <form
          onSubmit={handleCreateCourse}
          className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 h-fit"
        >
          <div className="flex items-center justify-between">
            <h2 className="font-semibold text-sm text-slate-900 flex items-center gap-2">
              <BookCopy className="w-4 h-4 text-indigo-600" /> Create Course & Levels
            </h2>
            <button
              type="button"
              onClick={() => {
                setCourseTitle("General English");
                setCourseCode("ENG");
                setModulesText(ENGLISH_6_LEVELS.join("\n"));
              }}
              className="text-[11px] text-indigo-600 hover:underline inline-flex items-center gap-1 cursor-pointer"
            >
              <Sparkles className="w-3 h-3" /> 6-Level Preset
            </button>
          </div>

          <input
            required
            placeholder="Course title (e.g. General English)"
            value={courseTitle}
            onChange={(e) => setCourseTitle(e.target.value)}
            className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
          />
          <input
            required
            placeholder="Short code (e.g. ENG)"
            value={courseCode}
            onChange={(e) => setCourseCode(e.target.value)}
            className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
          />
          <div>
            <label className="block text-xs text-slate-500 mb-1">
              Initial Level Modules (one per line)
            </label>
            <textarea
              rows={6}
              value={modulesText}
              onChange={(e) => setModulesText(e.target.value)}
              className="w-full p-2.5 border border-slate-300 rounded-lg text-xs font-mono"
            />
          </div>
          <button
            type="submit"
            className="w-full py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-sm font-medium cursor-pointer"
          >
            Create Course
          </button>
        </form>

        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            {courses.map((c) => (
              <div
                key={c.id}
                className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border text-xs font-medium ${
                  c.id === selectedCourseId
                    ? "bg-indigo-600 text-white border-indigo-600"
                    : "bg-slate-50 text-slate-700 border-slate-200"
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    setSelectedCourseId(c.id);
                    setSelectedModuleId(c.modules[0]?.id ?? null);
                  }}
                  className="cursor-pointer"
                >
                  {c.title} ({c.code})
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await coursesApi.deleteCourse(c.id);
                    if (selectedCourseId === c.id) {
                      setSelectedCourseId(null);
                      setSelectedModuleId(null);
                    }
                    notify("Kurs o'chirildi.", "success");
                    await loadCourses();
                  }}
                  className="opacity-70 hover:opacity-100 cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            ))}
            {courses.length === 0 && (
              <span className="text-xs text-slate-400">Hali kurs yaratilmagan.</span>
            )}
          </div>

          {selectedCourse && (
            <div className="space-y-4 pt-3 border-t border-slate-100">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-semibold text-sm text-slate-900 flex items-center gap-1.5">
                  <Layers className="w-4 h-4 text-indigo-600" /> {selectedCourse.title} — Level Modules
                </h3>
                <form onSubmit={handleAddModule} className="flex gap-1.5">
                  <input
                    placeholder="Add level module..."
                    value={newModTitle}
                    onChange={(e) => setNewModTitle(e.target.value)}
                    className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg"
                  />
                  <button
                    type="submit"
                    className="px-2.5 py-1.5 bg-slate-900 text-white rounded-lg text-xs cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </form>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {selectedCourse.modules.map((m) => (
                  <div
                    key={m.id}
                    onClick={() => setSelectedModuleId(m.id)}
                    className={`p-3 rounded-lg border cursor-pointer transition flex items-start justify-between gap-2 ${
                      m.id === selectedModuleId
                        ? "bg-indigo-50 border-indigo-400"
                        : "bg-slate-50/70 border-slate-200 hover:border-indigo-300"
                    }`}
                  >
                    <div>
                      <div className="text-xs font-semibold text-slate-900">{m.title}</div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {m.lesson_count} lesson(s) • {m.group_count} group(s)
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={async (e) => {
                        e.stopPropagation();
                        await coursesApi.deleteModule(m.id);
                        if (selectedModuleId === m.id) setSelectedModuleId(null);
                        await loadCourses();
                      }}
                      className="text-slate-400 hover:text-rose-600 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {selectedModuleId && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="space-y-3">
            <h3 className="font-semibold text-sm text-slate-900">
              Shared Curriculum Lessons (Umumiy darsliklar)
            </h3>
            <form onSubmit={handleCreateSharedLesson} className="flex gap-2">
              <input
                placeholder="New shared lesson..."
                value={newLessonTitle}
                onChange={(e) => setNewLessonTitle(e.target.value)}
                className="flex-1 px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
              />
              <button
                type="submit"
                className="px-3 py-1.5 bg-indigo-600 text-white rounded-lg text-xs cursor-pointer"
              >
                <Plus className="w-4 h-4" />
              </button>
            </form>

            <div className="space-y-1.5">
              {moduleLessons.map((l, idx) => (
                <div
                  key={l.id}
                  onClick={() => setActiveLessonId(l.id)}
                  className={`p-2.5 rounded-lg text-xs cursor-pointer flex items-center justify-between ${
                    l.id === activeLessonId
                      ? "bg-indigo-50 text-indigo-700 font-medium"
                      : "hover:bg-slate-50 text-slate-700"
                  }`}
                >
                  <div>
                    <div>
                      {idx + 1}. {l.title}
                    </div>
                    <div className="text-[10px] text-slate-400">{l.materials.length} shared file(s)</div>
                  </div>
                  <button
                    type="button"
                    onClick={async (e) => {
                      e.stopPropagation();
                      await lmsApi.deleteLesson(l.id);
                      await loadModuleLessons(selectedModuleId);
                      await loadCourses();
                    }}
                    className="text-slate-400 hover:text-rose-600 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
              {moduleLessons.length === 0 && (
                <p className="text-xs text-slate-400 py-4 text-center">
                  No shared lessons in this level yet.
                </p>
              )}
            </div>
          </div>

          <div className="lg:col-span-2 space-y-4">
            {activeLesson ? (
              <>
                <div className="text-sm font-semibold text-slate-900">
                  Shared Materials for: {activeLesson.title}
                </div>
                <FileDropzone
                  accept=".html,.htm,.pdf,.docx,.jpg,.jpeg,.png,.mp4,.webm"
                  multiple
                  uploading={uploading}
                  progress={progress}
                  helperText="Uploaded files here automatically appear in ALL groups linked to this level module."
                  onFilesSelected={(files) => void handleUploadSharedFiles(files)}
                />
                <form onSubmit={handleAddSharedYouTube} className="flex flex-wrap gap-2">
                  <input
                    placeholder="Video title"
                    value={ytTitle}
                    onChange={(e) => setYtTitle(e.target.value)}
                    className="flex-1 min-w-[140px] px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
                  />
                  <input
                    placeholder="https://youtube.com/watch?v=..."
                    value={ytUrl}
                    onChange={(e) => setYtUrl(e.target.value)}
                    className="flex-[2] min-w-[200px] px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
                  />
                  <button
                    type="submit"
                    className="px-3 py-1.5 bg-rose-600 text-white rounded-lg text-xs inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Youtube className="w-3.5 h-3.5" /> Add YouTube
                  </button>
                </form>

                <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                  {activeLesson.materials.map((m) => (
                    <div key={m.id} className="px-3.5 py-2.5 flex items-center justify-between text-xs">
                      <div className="flex items-center gap-2 min-w-0">
                        {m.material_type === "html_presentation" ? (
                          <FileCode2 className="w-4 h-4 text-indigo-600" />
                        ) : m.material_type.includes("video") ? (
                          <Film className="w-4 h-4 text-rose-600" />
                        ) : (
                          <FileText className="w-4 h-4 text-slate-500" />
                        )}
                        <span className="truncate font-medium text-slate-800">{m.title}</span>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          await lmsApi.deleteMaterial(m.id);
                          await loadModuleLessons(selectedModuleId);
                        }}
                        className="text-slate-400 hover:text-rose-600 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                  {activeLesson.materials.length === 0 && (
                    <div className="p-4 text-center text-xs text-slate-400">No shared materials yet.</div>
                  )}
                </div>
              </>
            ) : (
              <div className="p-8 text-center text-xs text-slate-400 border border-dashed border-slate-300 rounded-xl">
                Create or select a shared lesson on the left to attach common curriculum files.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
