import React, { useEffect, useRef, useState } from "react";
import { CheckCircle2, Circle, Clock, MessageSquarePlus, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { lmsApi } from "../../api/endpoints";
import type { LessonMaterial, VideoReminderQuestion } from "../../types/lms";

interface VideoPlayerWithNotesProps {
  material: LessonMaterial;
  canCreateQuestions: boolean;
}

function formatTimestamp(seconds: number | null, generalLabel: string): string {
  if (seconds === null || Number.isNaN(seconds)) return generalLabel;
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function parseTimestampInput(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parts = trimmed.split(":").map((p) => Number(p));
  if (parts.some((n) => Number.isNaN(n) || n < 0)) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return parts[0];
}

export const VideoPlayerWithNotes: React.FC<VideoPlayerWithNotesProps> = ({
  material,
  canCreateQuestions,
}) => {
  const { t } = useTranslation("viewers");
  const videoRef = useRef<HTMLVideoElement>(null);
  const [signedVideoUrl, setSignedVideoUrl] = useState<string | null>(null);
  const [questions, setQuestions] = useState<VideoReminderQuestion[]>([]);
  const [questionText, setQuestionText] = useState("");
  const [timestampInput, setTimestampInput] = useState("");
  const [youtubeStartSec, setYoutubeStartSec] = useState<number>(0);

  useEffect(() => {
    let active = true;
    setSignedVideoUrl(null);
    if (material.material_type === "server_video") {
      void lmsApi
        .getMaterialAccessUrl(material.id)
        .then((res) => {
          if (active) setSignedVideoUrl(res.url);
        })
        .catch(() => {
          if (active) setSignedVideoUrl(null);
        });
    }
    return () => {
      active = false;
    };
  }, [material.id, material.material_type]);

  useEffect(() => {
    if (!canCreateQuestions) return;
    void lmsApi
      .listVideoQuestions(material.id)
      .then(setQuestions)
      .catch(() => setQuestions([]));
  }, [material.id, canCreateQuestions]);

  const captureCurrentVideoTime = () => {
    if (videoRef.current) {
      setTimestampInput(
        formatTimestamp(Math.floor(videoRef.current.currentTime), t("video.generalTimestamp"))
      );
    }
  };

  const handleSaveQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!questionText.trim()) return;
    const timestamp_seconds = parseTimestampInput(timestampInput);
    const created = await lmsApi.createVideoQuestion(material.id, {
      question_text: questionText.trim(),
      timestamp_seconds,
    });
    setQuestions((prev) =>
      [...prev, created].sort((a, b) => (a.timestamp_seconds ?? 999999) - (b.timestamp_seconds ?? 999999))
    );
    setQuestionText("");
    setTimestampInput("");
  };

  const jumpToTimestamp = (sec: number | null) => {
    if (sec === null) return;
    if (videoRef.current) {
      videoRef.current.currentTime = sec;
      void videoRef.current.play();
    } else if (material.material_type === "youtube_video") {
      setYoutubeStartSec(sec);
    }
  };

  const toggleResolved = async (q: VideoReminderQuestion) => {
    await lmsApi.toggleVideoQuestionResolved(q.id, !q.is_resolved);
    setQuestions((prev) =>
      prev.map((item) => (item.id === q.id ? { ...item, is_resolved: !q.is_resolved } : item))
    );
  };

  const handleDeleteQuestion = async (id: string) => {
    await lmsApi.deleteVideoQuestion(id);
    setQuestions((prev) => prev.filter((item) => item.id !== id));
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
      <div className="xl:col-span-2 bg-black rounded-xl overflow-hidden aspect-video shadow-sm flex items-center justify-center">
        {material.material_type === "youtube_video" && material.youtube_video_id ? (
          <iframe
            key={youtubeStartSec}
            title={material.title}
            src={`https://www.youtube-nocookie.com/embed/${material.youtube_video_id}?start=${youtubeStartSec}&rel=0`}
            className="w-full h-full border-0"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
          />
        ) : signedVideoUrl ? (
          <video ref={videoRef} controls className="w-full h-full" src={signedVideoUrl} />
        ) : (
          <div className="text-xs text-slate-400">{t("video.loadingStream")}</div>
        )}
      </div>

      {canCreateQuestions && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col max-h-[520px]">
          <div className="flex items-center gap-2 pb-3 border-b border-slate-100">
            <MessageSquarePlus className="w-4 h-4 text-indigo-600" />
            <div>
              <h3 className="text-sm font-semibold text-slate-900">{t("video.questionsTitle")}</h3>
              <p className="text-xs text-slate-500">{t("video.questionsSubtitle")}</p>
            </div>
          </div>

          <form onSubmit={handleSaveQuestion} className="mt-3 space-y-2.5">
            <div className="flex gap-2">
              <div className="relative flex-1">
                <Clock className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
                <input
                  type="text"
                  value={timestampInput}
                  onChange={(e) => setTimestampInput(e.target.value)}
                  placeholder={t("video.timestampPlaceholder")}
                  className="w-full pl-8 pr-2.5 py-1.5 text-xs border border-slate-300 rounded-lg"
                />
              </div>
              {material.material_type === "server_video" && (
                <button
                  type="button"
                  onClick={captureCurrentVideoTime}
                  className="px-2.5 py-1.5 text-xs bg-slate-100 hover:bg-slate-200 rounded-lg text-slate-700 cursor-pointer"
                >
                  {t("video.stampNow")}
                </button>
              )}
            </div>

            <textarea
              rows={2}
              value={questionText}
              onChange={(e) => setQuestionText(e.target.value)}
              placeholder={t("video.questionPlaceholder")}
              className="w-full p-2.5 text-xs border border-slate-300 rounded-lg resize-none focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
            <button
              type="submit"
              className="w-full py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-medium rounded-lg cursor-pointer"
            >
              {t("video.saveQuestion")}
            </button>
          </form>

          <div className="mt-4 flex-1 overflow-y-auto space-y-2 pr-1">
            {questions.length === 0 ? (
              <p className="text-xs text-slate-400 text-center py-6">
                {t("video.noQuestions")}
              </p>
            ) : (
              questions.map((q) => (
                <div
                  key={q.id}
                  className={`p-2.5 rounded-lg border text-xs ${
                    q.is_resolved
                      ? "bg-slate-50 border-slate-200 text-slate-400 line-through"
                      : "bg-amber-50/50 border-amber-200 text-slate-800"
                  }`}
                >
                  <div className="flex items-center justify-between mb-1">
                    <button
                      type="button"
                      onClick={() => jumpToTimestamp(q.timestamp_seconds)}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-700 font-mono text-[11px] cursor-pointer"
                    >
                      <Clock className="w-3 h-3" />
                      {formatTimestamp(q.timestamp_seconds, t("video.generalTimestamp"))}
                    </button>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void toggleResolved(q)}
                        className="text-slate-400 hover:text-emerald-600 cursor-pointer"
                        title={q.is_resolved ? t("video.markUnresolved") : t("video.markResolved")}
                        aria-label={q.is_resolved ? t("video.markUnresolved") : t("video.markResolved")}
                      >
                        {q.is_resolved ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                        ) : (
                          <Circle className="w-4 h-4" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteQuestion(q.id)}
                        className="text-slate-400 hover:text-rose-600 cursor-pointer"
                        title={t("video.deleteQuestion")}
                        aria-label={t("video.deleteQuestion")}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  <p className="leading-relaxed">{q.question_text}</p>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};
