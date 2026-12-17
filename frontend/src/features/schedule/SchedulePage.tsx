import React, { useEffect, useMemo, useState } from "react";
import {
  CalendarDays,
  Clock,
  LayoutGrid,
  MapPin,
  Plus,
  Table2,
  Trash2,
  User as UserIcon,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { getApiErrorMessage } from "../../api/client";
import { lmsApi, type ScheduleEntryItem } from "../../api/endpoints";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../components/ui/ToastContext";
import type { StudyGroup } from "../../types/lms";

const DAY_INDICES = [0, 1, 2, 3, 4, 5, 6] as const;

interface SubjectTheme {
  card: string;
  dot: string;
  badge: string;
  time: string;
  pillActive: string;
}

const SUBJECT_PALETTE: SubjectTheme[] = [
  {
    card: "bg-blue-50/85 border-blue-200 border-l-blue-500",
    dot: "bg-blue-500",
    badge: "bg-blue-100 text-blue-800",
    time: "text-blue-700",
    pillActive: "bg-blue-600 text-white border-blue-600",
  },
  {
    card: "bg-emerald-50/85 border-emerald-200 border-l-emerald-500",
    dot: "bg-emerald-500",
    badge: "bg-emerald-100 text-emerald-800",
    time: "text-emerald-700",
    pillActive: "bg-emerald-600 text-white border-emerald-600",
  },
  {
    card: "bg-amber-50/85 border-amber-200 border-l-amber-500",
    dot: "bg-amber-500",
    badge: "bg-amber-100 text-amber-800",
    time: "text-amber-700",
    pillActive: "bg-amber-600 text-white border-amber-600",
  },
  {
    card: "bg-rose-50/85 border-rose-200 border-l-rose-500",
    dot: "bg-rose-500",
    badge: "bg-rose-100 text-rose-800",
    time: "text-rose-700",
    pillActive: "bg-rose-600 text-white border-rose-600",
  },
  {
    card: "bg-violet-50/85 border-violet-200 border-l-violet-500",
    dot: "bg-violet-500",
    badge: "bg-violet-100 text-violet-800",
    time: "text-violet-700",
    pillActive: "bg-violet-600 text-white border-violet-600",
  },
  {
    card: "bg-cyan-50/85 border-cyan-200 border-l-cyan-500",
    dot: "bg-cyan-500",
    badge: "bg-cyan-100 text-cyan-800",
    time: "text-cyan-700",
    pillActive: "bg-cyan-600 text-white border-cyan-600",
  },
  {
    card: "bg-fuchsia-50/85 border-fuchsia-200 border-l-fuchsia-500",
    dot: "bg-fuchsia-500",
    badge: "bg-fuchsia-100 text-fuchsia-800",
    time: "text-fuchsia-700",
    pillActive: "bg-fuchsia-600 text-white border-fuchsia-600",
  },
  {
    card: "bg-orange-50/85 border-orange-200 border-l-orange-500",
    dot: "bg-orange-500",
    badge: "bg-orange-100 text-orange-800",
    time: "text-orange-700",
    pillActive: "bg-orange-600 text-white border-orange-600",
  },
  {
    card: "bg-teal-50/85 border-teal-200 border-l-teal-500",
    dot: "bg-teal-500",
    badge: "bg-teal-100 text-teal-800",
    time: "text-teal-700",
    pillActive: "bg-teal-600 text-white border-teal-600",
  },
];

function getSubjectLabel(item: ScheduleEntryItem, fallback: string): string {
  return (item.subject || item.course_title || fallback).trim();
}

function getSubjectTheme(subject: string): SubjectTheme {
  const s = subject.toLowerCase();
  if (s.includes("ingliz") || s.includes("english") || s.includes("ielts")) return SUBJECT_PALETTE[0];
  if (s.includes("python") || s.includes("dastur") || s === "it" || s.includes("kompyuter") || s.includes("coding")) {
    return SUBJECT_PALETTE[1];
  }
  if (s.includes("matemat") || s.includes("math") || s.includes("fizik")) return SUBJECT_PALETTE[2];
  if (s.includes("rus") || s.includes("russian")) return SUBJECT_PALETTE[3];
  if (s.includes("arab") || s.includes("korey") || s.includes("nemis") || s.includes("turk")) {
    return SUBJECT_PALETTE[4];
  }
  if (s.includes("kimyo") || s.includes("biolog")) return SUBJECT_PALETTE[5];
  if (s.includes("tarix") || s.includes("huquq") || s.includes("ona tili")) return SUBJECT_PALETTE[6];

  let hash = 0;
  for (let i = 0; i < s.length; i += 1) {
    hash = (hash * 31 + s.charCodeAt(i)) >>> 0;
  }
  return SUBJECT_PALETTE[hash % SUBJECT_PALETTE.length];
}

function shortTeacherName(fullName: string | null): string {
  if (!fullName) return "";
  const parts = fullName.trim().split(/\s+/);
  if (parts.length <= 1) return parts[0] ?? "";
  return `${parts[0]} ${parts[1][0]}.`;
}

export const SchedulePage: React.FC = () => {
  const { user } = useAuth();
  const { t } = useTranslation(["schedule", "common"]);
  const { notify } = useToast();
  const canEdit =
    user?.role === "super_admin" || user?.role === "admin" || user?.role === "teacher";

  const generalSubject = t("schedule:generalSubject");

  const [entries, setEntries] = useState<ScheduleEntryItem[]>([]);
  const [groups, setGroups] = useState<StudyGroup[]>([]);

  const [viewMode, setViewMode] = useState<"board" | "matrix">("board");
  const [showAddForm, setShowAddForm] = useState(false);
  const [selectedSubject, setSelectedSubject] = useState<string>("all");
  const [selectedTeacher, setSelectedTeacher] = useState<string>("all");
  const [selectedRoom, setSelectedRoom] = useState<string>("all");

  const [groupId, setGroupId] = useState("");
  const [dayOfWeek, setDayOfWeek] = useState(0);
  const [startTime, setStartTime] = useState("14:00");
  const [endTime, setEndTime] = useState("15:30");
  const [roomOrLink, setRoomOrLink] = useState("");
  const [note, setNote] = useState("");

  // JS getDay(): 0=Sun..6=Sat -> our day_of_week: 0=Mon..6=Sun
  const todayIdx = (new Date().getDay() + 6) % 7;

  const load = async () => {
    const [sched, myGroups] = await Promise.all([
      lmsApi.listSchedule(),
      lmsApi.listMyGroups(),
    ]);
    setEntries(sched);
    setGroups(myGroups);
    if (!groupId && myGroups.length > 0) setGroupId(myGroups[0].id);
  };

  useEffect(() => {
    void load();
  }, []);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!groupId) return;
    try {
      await lmsApi.createSchedule({
        group_id: groupId,
        day_of_week: dayOfWeek,
        start_time: startTime,
        end_time: endTime,
        room_or_link: roomOrLink.trim() || undefined,
        note: note.trim() || undefined,
      });
      setRoomOrLink("");
      setNote("");
      notify(t("schedule:toast.added"), "success");
      await load();
    } catch (err) {
      notify(getApiErrorMessage(err, t("schedule:toast.addError")), "error");
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await lmsApi.deleteSchedule(id);
      notify(t("schedule:toast.deleted"), "success");
      await load();
    } catch (err) {
      notify(getApiErrorMessage(err, t("schedule:toast.deleteError")), "error");
    }
  };

  // Distinct subjects, teachers, rooms for compact filter & color legend
  const subjectStats = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of entries) {
      const label = getSubjectLabel(item, generalSubject);
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .map(([name, count]) => ({ name, count, theme: getSubjectTheme(name) }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }, [entries, generalSubject]);

  const teacherOptions = useMemo(() => {
    const set = new Set<string>();
    entries.forEach((e) => {
      if (e.teacher_name) set.add(e.teacher_name);
    });
    return Array.from(set).sort();
  }, [entries]);

  const roomOptions = useMemo(() => {
    const set = new Set<string>();
    entries.forEach((e) => {
      if (e.room_or_link) set.add(e.room_or_link);
    });
    return Array.from(set).sort();
  }, [entries]);

  const filteredEntries = useMemo(() => {
    return entries.filter((item) => {
      if (selectedSubject !== "all" && getSubjectLabel(item, generalSubject) !== selectedSubject) {
        return false;
      }
      if (selectedTeacher !== "all" && item.teacher_name !== selectedTeacher) return false;
      if (selectedRoom !== "all" && item.room_or_link !== selectedRoom) return false;
      return true;
    });
  }, [entries, selectedSubject, selectedTeacher, selectedRoom, generalSubject]);

  const hasSunday = filteredEntries.some((e) => e.day_of_week === 6);
  const visibleDayIndices = hasSunday ? [0, 1, 2, 3, 4, 5, 6] : [0, 1, 2, 3, 4, 5];

  const timeSlots = useMemo(() => {
    const keys = new Set<string>();
    filteredEntries.forEach((e) => keys.add(`${e.start_time}–${e.end_time}`));
    return Array.from(keys).sort();
  }, [filteredEntries]);

  return (
    <div className="max-w-[1440px] mx-auto space-y-4">
      {/* Compact Header & Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <CalendarDays className="w-5 h-5 text-indigo-600" />
            {t("schedule:title")}
          </h1>
          <p className="text-xs text-slate-500">
            {t("schedule:subtitle", { count: filteredEntries.length })}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {teacherOptions.length > 1 && (
            <select
              value={selectedTeacher}
              onChange={(e) => setSelectedTeacher(e.target.value)}
              className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-700"
            >
              <option value="all">{t("schedule:filters.allTeachers")}</option>
              {teacherOptions.map((teacher) => (
                <option key={teacher} value={teacher}>
                  {teacher}
                </option>
              ))}
            </select>
          )}
          {roomOptions.length > 1 && (
            <select
              value={selectedRoom}
              onChange={(e) => setSelectedRoom(e.target.value)}
              className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-700"
            >
              <option value="all">{t("schedule:filters.allRooms")}</option>
              {roomOptions.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          )}

          <div className="inline-flex bg-white border border-slate-200 rounded-lg p-0.5">
            <button
              type="button"
              onClick={() => setViewMode("board")}
              className={`px-2.5 py-1 rounded-md text-xs font-medium inline-flex items-center gap-1 cursor-pointer ${
                viewMode === "board" ? "bg-indigo-600 text-white" : "text-slate-600 hover:text-slate-900"
              }`}
              title={t("schedule:views.boardTitle")}
            >
              <LayoutGrid className="w-3.5 h-3.5" /> {t("schedule:views.board")}
            </button>
            <button
              type="button"
              onClick={() => setViewMode("matrix")}
              className={`px-2.5 py-1 rounded-md text-xs font-medium inline-flex items-center gap-1 cursor-pointer ${
                viewMode === "matrix" ? "bg-indigo-600 text-white" : "text-slate-600 hover:text-slate-900"
              }`}
              title={t("schedule:views.matrixTitle")}
            >
              <Table2 className="w-3.5 h-3.5" /> {t("schedule:views.matrix")}
            </button>
          </div>

          {canEdit && (
            <button
              type="button"
              onClick={() => setShowAddForm((v) => !v)}
              className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
            >
              {showAddForm ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
              {showAddForm ? t("common:close") : t("schedule:addLesson")}
            </button>
          )}
        </div>
      </div>

      {/* Subject Color Legend & Instant Filter Bar */}
      {subjectStats.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl px-3 py-2 flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSelectedSubject("all")}
            className={`px-2.5 py-1 rounded-full text-xs font-medium border cursor-pointer transition ${
              selectedSubject === "all"
                ? "bg-slate-900 text-white border-slate-900"
                : "bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100"
            }`}
          >
            {t("schedule:filters.allCount", { count: entries.length })}
          </button>
          {subjectStats.map(({ name, count, theme }) => {
            const active = selectedSubject === name;
            return (
              <button
                key={name}
                type="button"
                onClick={() => setSelectedSubject(active ? "all" : name)}
                className={`px-2.5 py-1 rounded-full text-xs font-medium border inline-flex items-center gap-1.5 cursor-pointer transition ${
                  active
                    ? theme.pillActive
                    : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full ${active ? "bg-white" : theme.dot}`}
                />
                <span>{name}</span>
                <span className={`text-[10px] ${active ? "opacity-90" : "text-slate-400"}`}>
                  ({count})
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Collapsible Compact Add Form */}
      {canEdit && showAddForm && (
        <form
          onSubmit={handleAdd}
          className="bg-white border border-indigo-200 rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 items-end shadow-xs"
        >
          <div className="lg:col-span-2">
            <label className="block text-[11px] font-medium text-slate-600 mb-1">
              {t("schedule:form.group")}
            </label>
            <select
              required
              value={groupId}
              onChange={(e) => setGroupId(e.target.value)}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs"
            >
              <option value="">{t("schedule:form.selectGroup")}</option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name} ({g.code})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-600 mb-1">
              {t("schedule:form.day")}
            </label>
            <select
              value={dayOfWeek}
              onChange={(e) => setDayOfWeek(Number(e.target.value))}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs"
            >
              {DAY_INDICES.map((idx) => (
                <option key={idx} value={idx}>
                  {t(`schedule:days.${idx}.full`)}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-600 mb-1">
              {t("schedule:form.time")}
            </label>
            <div className="flex gap-1">
              <input
                type="time"
                required
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
                className="w-full px-1.5 py-1.5 border border-slate-300 rounded-lg text-xs"
              />
              <input
                type="time"
                required
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
                className="w-full px-1.5 py-1.5 border border-slate-300 rounded-lg text-xs"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-600 mb-1">
              {t("schedule:form.roomOrLink")}
            </label>
            <input
              placeholder={t("schedule:form.roomPlaceholder")}
              value={roomOrLink}
              onChange={(e) => setRoomOrLink(e.target.value)}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs"
            />
          </div>

          <button
            type="submit"
            className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" /> {t("common:save")}
          </button>
        </form>
      )}

      {/* VIEW 1: Compact Weekly Board (6 cols Mon-Sat, or 7 if Sunday has classes) */}
      {viewMode === "board" ? (
        <div
          className={`grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 ${
            visibleDayIndices.length === 7 ? "xl:grid-cols-7" : "xl:grid-cols-6"
          } gap-2.5`}
        >
          {visibleDayIndices.map((dayIdx) => {
            const dayFull = t(`schedule:days.${dayIdx}.full`);
            const isToday = dayIdx === todayIdx;
            const dayItems = filteredEntries.filter((e) => e.day_of_week === dayIdx);
            return (
              <div
                key={dayIdx}
                className={`bg-white border rounded-xl overflow-hidden flex flex-col ${
                  isToday ? "border-indigo-400 ring-1 ring-indigo-100" : "border-slate-200"
                }`}
              >
                <div
                  className={`px-3 py-2 border-b flex items-center justify-between ${
                    isToday
                      ? "bg-indigo-600 text-white border-indigo-600"
                      : "bg-slate-50 text-slate-800 border-slate-200"
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    <span className="font-semibold text-xs">{dayFull}</span>
                    {isToday && (
                      <span className="text-[9px] uppercase font-bold px-1.5 py-0.5 rounded bg-white/20">
                        {t("schedule:today")}
                      </span>
                    )}
                  </div>
                  <span
                    className={`text-[11px] font-semibold px-1.5 py-0.5 rounded-full ${
                      isToday ? "bg-white/20 text-white" : "bg-slate-200/70 text-slate-600"
                    }`}
                  >
                    {dayItems.length}
                  </span>
                </div>

                <div className="p-2 space-y-1.5 flex-1">
                  {dayItems.length === 0 ? (
                    <p className="text-[11px] text-slate-400 text-center py-6">
                      {t("schedule:noClasses")}
                    </p>
                  ) : (
                    dayItems.map((item) => {
                      const subject = getSubjectLabel(item, generalSubject);
                      const theme = getSubjectTheme(subject);
                      return (
                        <div
                          key={item.id}
                          className={`group p-2 rounded-lg border border-l-4 ${theme.card} space-y-1 transition`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className={`text-[11px] font-mono font-bold flex items-center gap-1 ${theme.time}`}>
                              <Clock className="w-3 h-3 shrink-0" />
                              {item.start_time}–{item.end_time}
                            </span>
                            {canEdit && (
                              <button
                                type="button"
                                onClick={() => void handleDelete(item.id)}
                                className="opacity-0 group-hover:opacity-100 text-slate-400 hover:text-rose-600 transition cursor-pointer"
                                title={t("common:delete")}
                                aria-label={t("common:delete")}
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            )}
                          </div>

                          <div className="font-semibold text-xs text-slate-900 leading-tight truncate" title={item.group_name}>
                            {item.group_name}
                          </div>

                          <div className="flex flex-wrap items-center gap-1">
                            <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium truncate max-w-full ${theme.badge}`}>
                              {subject}
                            </span>
                            {item.module_title && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/80 text-slate-600 border border-slate-200/70 truncate">
                                {item.module_title}
                              </span>
                            )}
                          </div>

                          {(item.room_or_link || item.teacher_name) && (
                            <div className="flex items-center justify-between gap-1 pt-0.5 text-[10px] text-slate-600">
                              {item.teacher_name ? (
                                <span className="inline-flex items-center gap-0.5 truncate" title={item.teacher_name}>
                                  <UserIcon className="w-2.5 h-2.5 text-slate-400 shrink-0" />
                                  <span className="truncate">{shortTeacherName(item.teacher_name)}</span>
                                </span>
                              ) : (
                                <span />
                              )}
                              {item.room_or_link && (
                                <span className="inline-flex items-center gap-0.5 shrink-0 font-medium text-slate-700">
                                  <MapPin className="w-2.5 h-2.5 text-slate-400" />
                                  {item.room_or_link}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        /* VIEW 2: Ultra-Compact Time-Slot Matrix Table */
        <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[780px]">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                <th className="px-3 py-2.5 font-semibold w-28 border-r border-slate-200">
                  {t("schedule:form.time")}
                </th>
                {visibleDayIndices.map((dayIdx) => {
                  const isToday = dayIdx === todayIdx;
                  return (
                    <th
                      key={dayIdx}
                      className={`px-2.5 py-2.5 font-semibold border-r last:border-r-0 border-slate-200 ${
                        isToday ? "bg-indigo-50 text-indigo-700" : ""
                      }`}
                    >
                      {t(`schedule:days.${dayIdx}.full`)}
                      {isToday && (
                        <span className="ml-1 text-[10px] font-bold">({t("schedule:today")})</span>
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {timeSlots.map((slot) => (
                <tr key={slot} className="align-top">
                  <td className="px-3 py-2 font-mono text-[11px] font-bold text-slate-700 bg-slate-50/60 border-r border-slate-200 whitespace-nowrap">
                    {slot}
                  </td>
                  {visibleDayIndices.map((dayIdx) => {
                    const cellItems = filteredEntries.filter(
                      (e) => e.day_of_week === dayIdx && `${e.start_time}–${e.end_time}` === slot
                    );
                    return (
                      <td
                        key={dayIdx}
                        className="p-1.5 border-r last:border-r-0 border-slate-100 space-y-1"
                      >
                        {cellItems.map((item) => {
                          const subject = getSubjectLabel(item, generalSubject);
                          const theme = getSubjectTheme(subject);
                          return (
                            <div
                              key={item.id}
                              className={`group px-2 py-1.5 rounded-md border border-l-4 ${theme.card}`}
                            >
                              <div className="flex items-center justify-between gap-1">
                                <span className="text-[11px] font-semibold text-slate-900 truncate">
                                  {item.group_name}
                                </span>
                                {canEdit && (
                                  <button
                                    type="button"
                                    onClick={() => void handleDelete(item.id)}
                                    className="opacity-0 group-hover:opacity-100 text-slate-400 hover:text-rose-600 cursor-pointer"
                                    title={t("common:delete")}
                                    aria-label={t("common:delete")}
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </button>
                                )}
                              </div>
                              <div className="flex items-center justify-between gap-1 text-[10px] text-slate-600 mt-0.5">
                                <span className="truncate">{subject}</span>
                                {item.room_or_link && (
                                  <span className="font-medium shrink-0">{item.room_or_link}</span>
                                )}
                              </div>
                              {item.teacher_name && (
                                <div className="text-[10px] text-slate-500 truncate">
                                  {shortTeacherName(item.teacher_name)}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </td>
                    );
                  })}
                </tr>
              ))}
              {timeSlots.length === 0 && (
                <tr>
                  <td
                    colSpan={visibleDayIndices.length + 1}
                    className="px-4 py-10 text-center text-xs text-slate-400"
                  >
                    {t("schedule:noFilteredClasses")}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
