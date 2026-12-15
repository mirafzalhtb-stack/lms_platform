import React, { useEffect, useState } from "react";
import { CalendarDays, Clock, MapPin, Plus, Trash2 } from "lucide-react";
import { getApiErrorMessage } from "../../api/client";
import { lmsApi, type ScheduleEntryItem } from "../../api/endpoints";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../components/ui/ToastContext";
import type { StudyGroup } from "../../types/lms";

const DAYS = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];

export const SchedulePage: React.FC = () => {
  const { user } = useAuth();
  const { notify } = useToast();
  const canEdit =
    user?.role === "super_admin" || user?.role === "admin" || user?.role === "teacher";

  const [entries, setEntries] = useState<ScheduleEntryItem[]>([]);
  const [groups, setGroups] = useState<StudyGroup[]>([]);

  const [groupId, setGroupId] = useState("");
  const [dayOfWeek, setDayOfWeek] = useState(0);
  const [startTime, setStartTime] = useState("14:00");
  const [endTime, setEndTime] = useState("15:30");
  const [roomOrLink, setRoomOrLink] = useState("");
  const [note, setNote] = useState("");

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
      notify("Dars jadvali qo'shildi.", "success");
      await load();
    } catch (err) {
      notify(getApiErrorMessage(err, "Jadval qo'shib bo'lmadi."), "error");
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await lmsApi.deleteSchedule(id);
      notify("Jadval o'chirildi.", "success");
      await load();
    } catch (err) {
      notify(getApiErrorMessage(err, "O'chirib bo'lmadi."), "error");
    }
  };

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
          <CalendarDays className="w-6 h-6 text-indigo-600" />
          Weekly Class Schedule (Raspisaniya)
        </h1>
        <p className="text-sm text-slate-500">
          {canEdit
            ? "Create and manage weekly class times and rooms/online links for study groups."
            : "Your weekly timetable across all enrolled study groups."}
        </p>
      </div>

      {canEdit && (
        <form
          onSubmit={handleAdd}
          className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end"
        >
          <div className="lg:col-span-2">
            <label className="block text-xs font-medium text-slate-600 mb-1">Study Group</label>
            <select
              required
              value={groupId}
              onChange={(e) => setGroupId(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
            >
              <option value="">Select group...</option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name} ({g.code})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Day</label>
            <select
              value={dayOfWeek}
              onChange={(e) => setDayOfWeek(Number(e.target.value))}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
            >
              {DAYS.map((d, idx) => (
                <option key={d} value={idx}>
                  {d}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Start – End</label>
            <div className="flex gap-1.5">
              <input
                type="time"
                required
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
                className="w-full px-2 py-2 border border-slate-300 rounded-lg text-xs"
              />
              <input
                type="time"
                required
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
                className="w-full px-2 py-2 border border-slate-300 rounded-lg text-xs"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Room / Link</label>
            <input
              placeholder="Room 204 / Zoom"
              value={roomOrLink}
              onChange={(e) => setRoomOrLink(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
            />
          </div>

          <button
            type="submit"
            className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-sm font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-4 h-4" /> Add Slot
          </button>
        </form>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
        {DAYS.map((dayName, dayIdx) => {
          const dayItems = entries.filter((e) => e.day_of_week === dayIdx);
          return (
            <div
              key={dayName}
              className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col"
            >
              <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                <span className="font-semibold text-sm text-slate-800">{dayName}</span>
                <span className="text-xs text-slate-400">{dayItems.length}</span>
              </div>
              <div className="p-3 space-y-2.5 flex-1">
                {dayItems.length === 0 ? (
                  <p className="text-xs text-slate-400 text-center py-6">No classes</p>
                ) : (
                  dayItems.map((item) => (
                    <div
                      key={item.id}
                      className="p-3 rounded-lg bg-indigo-50/60 border border-indigo-100 space-y-1.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="font-semibold text-xs text-slate-900">{item.group_name}</div>
                        {canEdit && (
                          <button
                            type="button"
                            onClick={() => void handleDelete(item.id)}
                            className="text-slate-400 hover:text-rose-600 cursor-pointer"
                            title="Delete slot"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 text-xs font-mono text-indigo-700">
                        <Clock className="w-3.5 h-3.5" />
                        {item.start_time} – {item.end_time}
                      </div>
                      {item.room_or_link && (
                        <div className="flex items-center gap-1.5 text-[11px] text-slate-600">
                          <MapPin className="w-3 h-3 text-slate-400" />
                          <span className="truncate">{item.room_or_link}</span>
                        </div>
                      )}
                      {item.teacher_name && (
                        <div className="text-[11px] text-slate-500">Teacher: {item.teacher_name}</div>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
