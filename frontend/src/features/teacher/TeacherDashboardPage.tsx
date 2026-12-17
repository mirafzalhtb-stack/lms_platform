import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowRight, BookOpen, Code2, Film, FolderKanban } from "lucide-react";
import { lmsApi } from "../../api/endpoints";
import type { StudyGroup } from "../../types/lms";
import { RemindersPanel } from "./RemindersPanel";

export const TeacherDashboardPage: React.FC = () => {
  const { t } = useTranslation("teacher");
  const [groups, setGroups] = useState<StudyGroup[]>([]);

  useEffect(() => {
    void lmsApi.listMyGroups().then(setGroups);
  }, []);

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">{t("dashboard.title")}</h1>
        <p className="text-sm text-slate-500">{t("dashboard.subtitle")}</p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold text-slate-900 flex items-center gap-2">
              <FolderKanban className="w-4 h-4 text-indigo-600" />{" "}
              {t("dashboard.assignedGroups", { count: groups.length })}
            </h2>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {groups.map((g) => (
              <Link
                key={g.id}
                to={`/teacher/groups/${g.id}`}
                className="bg-white border border-slate-200 hover:border-indigo-300 rounded-xl p-5 flex flex-col justify-between transition shadow-xs group"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-mono px-2 py-0.5 rounded bg-slate-100 text-slate-600">
                      {g.code}
                    </span>
                    <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-indigo-600 transition" />
                  </div>
                  <h3 className="font-semibold text-slate-900 mt-3">{g.name}</h3>
                  <p className="text-xs text-slate-500 mt-1">
                    {g.subject || t("dashboard.generalCourse")}
                  </p>
                  {g.module_title && (
                    <div className="mt-2 inline-flex items-center text-[11px] px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 font-medium">
                      {g.course_title ? `${g.course_title} → ` : ""}
                      {g.module_title}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap gap-1.5 mt-4 pt-3 border-t border-slate-100">
                  {g.effective_features.python_compiler_enabled && (
                    <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700">
                      <Code2 className="w-3 h-3" /> {t("dashboard.features.python")}
                    </span>
                  )}
                  {g.effective_features.ielts_module_enabled && (
                    <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-blue-50 text-blue-700">
                      <BookOpen className="w-3 h-3" /> {t("dashboard.features.ielts")}
                    </span>
                  )}
                  {g.effective_features.server_video_upload_enabled && (
                    <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-purple-50 text-purple-700">
                      <Film className="w-3 h-3" /> {t("dashboard.features.videoUpload")}
                    </span>
                  )}
                </div>
              </Link>
            ))}

            {groups.length === 0 && (
              <div className="sm:col-span-2 bg-white border border-dashed border-slate-300 rounded-xl p-8 text-center text-sm text-slate-500">
                {t("dashboard.emptyGroups")}
              </div>
            )}
          </div>
        </div>

        <RemindersPanel groups={groups} />
      </div>
    </div>
  );
};
