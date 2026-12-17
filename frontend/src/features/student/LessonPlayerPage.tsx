import React, { useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import axios from "axios";
import { ArrowLeft, BookOpen, CheckCircle2, ClipboardList, Download, FileCode2, FileText, Film, Lock, Receipt, Trophy } from "lucide-react";
import { getApiErrorMessage } from "../../api/client";
import { lmsApi, type AssignmentSummary } from "../../api/endpoints";
import type { Lesson, LessonMaterial, StudyGroup } from "../../types/lms";
import { GroupLeaderboardPanel } from "../../components/analytics/GroupLeaderboardPanel";
import { HtmlPresentationFrame } from "../../components/viewers/HtmlPresentationFrame";
import { VideoPlayerWithNotes } from "../../components/viewers/VideoPlayerWithNotes";
import { PaymentSubmitModal } from "./PaymentSubmitModal";

export const LessonPlayerPage: React.FC = () => {
  const { t } = useTranslation("student");
  const { groupId = "" } = useParams();
  const [searchParams] = useSearchParams();
  const [viewTab, setViewTab] = useState<"lessons" | "leaderboard">("lessons");
  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [assignments, setAssignments] = useState<AssignmentSummary[]>([]);
  const [activeMaterial, setActiveMaterial] = useState<LessonMaterial | null>(null);
  const [signedMediaUrl, setSignedMediaUrl] = useState<string | null>(null);
  const [isPaymentBlocked, setIsPaymentBlocked] = useState(false);
  const [paymentBlockReason, setPaymentBlockReason] = useState<string | null>(null);
  const [myGroups, setMyGroups] = useState<StudyGroup[]>([]);
  const [showPaymentModal, setShowPaymentModal] = useState(false);

  useEffect(() => {
    void lmsApi.listMyGroups().then(setMyGroups).catch(() => []);
  }, []);

  useEffect(() => {
    if (!groupId) return;
    setIsPaymentBlocked(false);
    setPaymentBlockReason(null);
    void Promise.all([
      lmsApi.listGroupLessons(groupId),
      lmsApi.listGroupAssignments(groupId),
    ])
      .then(([l, a]) => {
        setLessons(l);
        setAssignments(a);
        const requestedMatId = searchParams.get("materialId");
        const allMats = l.flatMap((x) => x.materials);
        const target =
          (requestedMatId && allMats.find((m) => m.id === requestedMatId)) || allMats[0] || null;
        setActiveMaterial(target);
      })
      .catch((err) => {
        if (axios.isAxiosError(err) && err.response?.status === 402) {
          setIsPaymentBlocked(true);
          setPaymentBlockReason(getApiErrorMessage(err, ""));
        }
      });
  }, [groupId, searchParams]);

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

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link
            to="/student"
            className="text-xs text-slate-500 hover:text-indigo-600 inline-flex items-center gap-1 mb-1"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> {t("lessonPlayer.backToCourses")}
          </Link>
          <h1 className="text-2xl font-bold text-slate-900">{t("lessonPlayer.title")}</h1>
        </div>

        <div className="inline-flex bg-white border border-slate-200 rounded-lg p-1">
          <button
            type="button"
            onClick={() => setViewTab("lessons")}
            className={`px-3.5 py-1.5 rounded-md text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
              viewTab === "lessons" ? "bg-indigo-600 text-white" : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <BookOpen className="w-3.5 h-3.5" /> {t("lessonPlayer.tabs.lessons")}
          </button>
          <button
            type="button"
            onClick={() => setViewTab("leaderboard")}
            className={`px-3.5 py-1.5 rounded-md text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
              viewTab === "leaderboard" ? "bg-amber-500 text-white" : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <Trophy className="w-3.5 h-3.5" /> {t("lessonPlayer.tabs.leaderboard")}
          </button>
        </div>
      </div>

      {viewTab === "leaderboard" ? (
        <GroupLeaderboardPanel groupId={groupId} />
      ) : isPaymentBlocked ? (
        <div className="bg-white border border-rose-200 rounded-2xl p-10 max-w-xl mx-auto text-center space-y-4 shadow-sm">
          <div className="w-14 h-14 rounded-full bg-rose-100 text-rose-600 flex items-center justify-center mx-auto">
            <Lock className="w-7 h-7" />
          </div>
          <h2 className="text-xl font-bold text-slate-900">{t("lessonPlayer.blockedTitle")}</h2>
          <p className="text-sm text-slate-600 leading-relaxed">
            {paymentBlockReason || t("lessonPlayer.paymentBlockedFallback")}
          </p>
          <p className="text-xs text-slate-500">
            {t("lessonPlayer.blockedHint")}
          </p>
          <div className="pt-2 flex flex-wrap justify-center gap-3">
            <button
              type="button"
              onClick={() => setShowPaymentModal(true)}
              className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-sm font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Receipt className="w-4 h-4" /> {t("lessonPlayer.submitReceipt")}
            </button>
            <Link
              to="/student"
              className="px-4 py-2 bg-slate-900 text-white rounded-lg text-sm font-medium"
            >
              {t("lessonPlayer.returnToCourses")}
            </Link>
            <Link
              to="/schedule"
              className="px-4 py-2 bg-slate-100 text-slate-700 rounded-lg text-sm font-medium"
            >
              {t("lessonPlayer.viewSchedule")}
            </Link>
          </div>
          {showPaymentModal && (
            <PaymentSubmitModal
              groups={myGroups}
              defaultGroupId={groupId}
              onClose={() => setShowPaymentModal(false)}
            />
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
            <h2 className="font-semibold text-sm text-slate-900">{t("lessonPlayer.lessonsAndMaterials")}</h2>
            {lessons.map((lesson, idx) => {
              const prevLesson = idx > 0 ? lessons[idx - 1] : null;
              const showLevelHeader =
                lesson.module_title && lesson.module_id !== prevLesson?.module_id;
              const isLocked = lesson.is_unlocked === false;
              return (
                <div key={lesson.id} className="space-y-1">
                  {showLevelHeader && (
                    <div className="pt-2 first:pt-0 pb-1 border-b border-slate-100 flex items-center justify-between gap-2">
                      <span className="text-[11px] font-bold text-indigo-700 uppercase">
                        {lesson.module_title}
                      </span>
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded font-semibold ${
                          lesson.level_status === "previous_level"
                            ? "bg-emerald-100 text-emerald-700"
                            : lesson.level_status === "current_level"
                              ? "bg-indigo-100 text-indigo-700"
                              : "bg-slate-200 text-slate-600"
                        }`}
                      >
                        {lesson.level_status === "previous_level"
                          ? t("lessonPlayer.levelStatus.previous")
                          : lesson.level_status === "current_level"
                            ? t("lessonPlayer.levelStatus.current")
                            : t("lessonPlayer.levelStatus.next")}
                      </span>
                    </div>
                  )}
                  <div
                    className={`text-xs font-semibold flex items-center justify-between gap-1.5 ${
                      isLocked ? "text-slate-400" : "text-slate-600"
                    }`}
                  >
                    <span className="truncate flex items-center gap-1.5">
                      {isLocked ? (
                        <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      ) : lesson.is_completed ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      ) : null}
                      <span>
                        {t("lessonPlayer.lessonPrefix", { num: idx + 1, title: lesson.title })}
                      </span>
                    </span>
                  </div>
                  {isLocked ? (
                    <div className="px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200/80 text-[11px] text-slate-400">
                      {lesson.lock_reason || t("lessonPlayer.lessonLockedFallback")}
                    </div>
                  ) : (
                    lesson.materials.map((m) => (
                      <button
                        key={m.id}
                        onClick={() => setActiveMaterial(m)}
                        className={`w-full text-left px-2.5 py-2 rounded-lg text-xs flex items-center gap-2 cursor-pointer transition ${
                          activeMaterial?.id === m.id
                            ? "bg-indigo-50 text-indigo-700 font-medium"
                            : "hover:bg-slate-50 text-slate-700"
                        }`}
                      >
                        {m.material_type === "html_presentation" ? (
                          <FileCode2 className="w-4 h-4 shrink-0" />
                        ) : m.material_type === "youtube_video" || m.material_type === "server_video" ? (
                          <Film className="w-4 h-4 shrink-0" />
                        ) : (
                          <FileText className="w-4 h-4 shrink-0" />
                        )}
                        <span className="truncate">{m.title}</span>
                      </button>
                    ))
                  )}
                </div>
              );
            })}
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
            <h2 className="font-semibold text-sm text-slate-900 flex items-center gap-1.5">
              <ClipboardList className="w-4 h-4 text-indigo-600" /> {t("lessonPlayer.assignmentsTitle")}
            </h2>
            {assignments.map((a) =>
              a.is_unlocked === false ? (
                <div
                  key={a.id}
                  className="p-2.5 rounded-lg border border-slate-200 bg-slate-50 opacity-75 space-y-1"
                >
                  <div className="text-xs font-medium text-slate-500 flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{a.title}</span>
                  </div>
                  <div className="text-[10px] text-slate-400">
                    {a.lesson_title
                      ? t("lessonPlayer.unlocksAfterLesson", { lesson: a.lesson_title })
                      : t("lessonPlayer.unlocksAfterLessonGeneric")}
                  </div>
                </div>
              ) : (
                <Link
                  key={a.id}
                  to={`/student/assignments/${a.id}`}
                  className="block p-2.5 rounded-lg border border-slate-200 hover:border-indigo-300 transition"
                >
                  <div className="text-xs font-medium text-slate-900">{a.title}</div>
                  <div className="text-[11px] text-slate-500 uppercase mt-0.5">
                    {t(`assignmentTypes.${a.assignment_type}`, { defaultValue: a.assignment_type })}
                    {a.lesson_title ? ` • ${a.lesson_title}` : ""}
                  </div>
                </Link>
              )
            )}
            {assignments.length === 0 && (
              <p className="text-xs text-slate-400">{t("lessonPlayer.emptyAssignments")}</p>
            )}
          </div>
        </div>

          <div className="lg:col-span-3 space-y-4">
            {(() => {
              const parentLesson = lessons.find((l) =>
                l.materials.some((m) => m.id === activeMaterial?.id)
              );
              if (!parentLesson?.custom_notes) return null;
              return (
                <div className="p-4 rounded-xl bg-indigo-50 border border-indigo-200 text-sm text-indigo-950">
                  <div className="text-xs font-semibold text-indigo-700 mb-1">
                    {t("lessonPlayer.teacherNotes", { title: parentLesson.title })}
                  </div>
                  <p className="whitespace-pre-wrap">{parentLesson.custom_notes}</p>
                </div>
              );
            })()}
          {!activeMaterial ? (
            <div className="bg-white border border-dashed border-slate-300 rounded-xl p-12 text-center text-sm text-slate-400">
              {t("lessonPlayer.selectMaterialPrompt")}
            </div>
          ) : activeMaterial.material_type === "html_presentation" ? (
            <HtmlPresentationFrame materialId={activeMaterial.id} title={activeMaterial.title} />
          ) : activeMaterial.material_type === "youtube_video" ||
            activeMaterial.material_type === "server_video" ? (
            <VideoPlayerWithNotes material={activeMaterial} canCreateQuestions />
          ) : !signedMediaUrl ? (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-400">
              {t("lessonPlayer.loadingFile")}
            </div>
          ) : activeMaterial.material_type === "image" ? (
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="flex items-center justify-between mb-3">
                <h3 className="font-semibold text-sm">{activeMaterial.title}</h3>
                <a
                  href={signedMediaUrl}
                  download
                  className="text-xs text-indigo-600 inline-flex items-center gap-1"
                >
                  <Download className="w-3.5 h-3.5" /> {t("lessonPlayer.download")}
                </a>
              </div>
              <img src={signedMediaUrl} alt={activeMaterial.title} className="max-w-full rounded-lg" />
            </div>
          ) : activeMaterial.material_type === "pdf" ? (
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
                <span className="font-semibold text-sm">{activeMaterial.title}</span>
                <a
                  href={signedMediaUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs text-indigo-600 inline-flex items-center gap-1"
                >
                  <Download className="w-3.5 h-3.5" /> {t("lessonPlayer.openOrDownload")}
                </a>
              </div>
              <iframe title={activeMaterial.title} src={signedMediaUrl} className="w-full h-[640px] border-0" />
            </div>
          ) : (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-3">
              <FileText className="w-10 h-10 text-indigo-600 mx-auto" />
              <div className="font-semibold text-slate-900">{activeMaterial.title}</div>
              <a
                href={signedMediaUrl}
                download
                className="inline-flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white rounded-lg text-sm font-medium"
              >
                <Download className="w-4 h-4" /> {t("lessonPlayer.downloadDocx")}
              </a>
            </div>
          )}
        </div>
      </div>
      )}
    </div>
  );
};
