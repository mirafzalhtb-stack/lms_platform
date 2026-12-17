import React, { useEffect, useState } from "react";
import { Award, Medal, Sparkles, Trophy } from "lucide-react";
import { centerApi, type GroupLeaderboardResponse } from "../../api/endpoints";

export const GroupLeaderboardPanel: React.FC<{ groupId: string }> = ({ groupId }) => {
  const [data, setData] = useState<GroupLeaderboardResponse | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!groupId) return;
    setLoading(true);
    void centerApi
      .getGroupLeaderboard(groupId)
      .then(setData)
      .catch(() => setData(null))
      .finally(() => setLoading(false));
  }, [groupId]);

  if (loading) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-400">
        Guruh reytingi yuklanmoqda...
      </div>
    );
  }

  if (!data) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
        Reyting ma&apos;lumotlari topilmadi.
      </div>
    );
  }

  const top3 = data.leaderboard.slice(0, 3);
  const podiumStyles = [
    {
      ring: "border-amber-300 bg-gradient-to-b from-amber-50 to-white",
      badge: "bg-amber-400 text-amber-950",
      label: "1-o'rin",
    },
    {
      ring: "border-slate-300 bg-gradient-to-b from-slate-50 to-white",
      badge: "bg-slate-300 text-slate-900",
      label: "2-o'rin",
    },
    {
      ring: "border-orange-300 bg-gradient-to-b from-orange-50 to-white",
      badge: "bg-orange-300 text-orange-950",
      label: "3-o'rin",
    },
  ];

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <div className="bg-gradient-to-r from-indigo-600 via-blue-600 to-emerald-600 rounded-2xl p-5 text-white flex flex-wrap items-center justify-between gap-4 shadow-sm">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-xl bg-white/20 flex items-center justify-center shrink-0">
            <Trophy className="w-6 h-6 text-amber-300" />
          </div>
          <div>
            <h2 className="text-lg font-bold">{data.group.name} — Guruh Reytingi</h2>
            <p className="text-xs text-white/85">
              Umumiy ball = Vazifalar bali + Darsdagi faollik ballari • Jami {data.total_students} talaba
            </p>
          </div>
        </div>
        {data.my_rank !== null && (
          <div className="px-4 py-2 rounded-xl bg-white/15 backdrop-blur-xs border border-white/25 text-right">
            <div className="text-[11px] text-white/80">Sizning o&apos;rningiz</div>
            <div className="text-lg font-extrabold">
              #{data.my_rank} <span className="text-sm font-medium text-amber-200">({data.my_points} ball)</span>
            </div>
          </div>
        )}
      </div>

      {/* Top 3 Podium */}
      {top3.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          {top3.map((st, idx) => {
            const style = podiumStyles[idx];
            return (
              <div
                key={st.student_id ?? `${st.rank}-${st.full_name}`}
                className={`rounded-xl border-2 p-4 flex flex-col items-center text-center space-y-2 ${style.ring} ${
                  st.is_me ? "ring-2 ring-indigo-500" : ""
                }`}
              >
                <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold inline-flex items-center gap-1 ${style.badge}`}>
                  <Medal className="w-3.5 h-3.5" /> {style.label}
                </span>
                <div className="w-11 h-11 rounded-full bg-indigo-100 text-indigo-700 font-bold text-sm flex items-center justify-center">
                  {st.full_name.slice(0, 2).toUpperCase()}
                </div>
                <div className="font-bold text-sm text-slate-900">
                  {st.full_name}
                  {st.is_me && (
                    <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-indigo-600 text-white">
                      Siz
                    </span>
                  )}
                </div>
                <div className="text-xl font-extrabold text-indigo-700">{st.total_points} ball</div>
                {st.assignment_points !== undefined && (
                  <div className="text-[11px] text-slate-500">
                    Vazifa: {st.assignment_points} • Faollik: {st.activity_points ?? 0}
                    {st.attendance_rate_pct !== null &&
                      st.attendance_rate_pct !== undefined &&
                      ` • Davomat: ${st.attendance_rate_pct}%`}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Full Group Leaderboard Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-[11px] uppercase text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-4 py-3 w-16">O&apos;rin</th>
                <th className="px-4 py-3">Talaba</th>
                <th className="px-4 py-3 text-center">Vazifalar</th>
                <th className="px-4 py-3 text-center">
                  <span className="inline-flex items-center gap-1">
                    <Sparkles className="w-3.5 h-3.5 text-amber-500" /> Dars faolligi
                  </span>
                </th>
                <th className="px-4 py-3 text-center">Davomat</th>
                <th className="px-4 py-3 text-right">Umumiy ball</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.leaderboard.map((st) => (
                <tr
                  key={st.student_id ?? `${st.rank}-${st.full_name}`}
                  className={
                    st.is_me
                      ? "bg-indigo-50/80 font-medium"
                      : "hover:bg-slate-50/70"
                  }
                >
                  <td className="px-4 py-3 font-bold">
                    {st.rank <= 3 ? (
                      <span
                        className={`inline-flex items-center justify-center w-7 h-7 rounded-full text-xs font-extrabold ${
                          st.rank === 1
                            ? "bg-amber-100 text-amber-800"
                            : st.rank === 2
                              ? "bg-slate-200 text-slate-800"
                              : "bg-orange-100 text-orange-800"
                        }`}
                      >
                        {st.rank}
                      </span>
                    ) : (
                      <span className="pl-2 text-slate-500">#{st.rank}</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-semibold text-slate-900 flex items-center gap-2">
                      <span>{st.full_name}</span>
                      {st.is_me && (
                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-indigo-600 text-white font-semibold">
                          Siz
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-center">
                    {st.assignment_points !== undefined ? (
                      <>
                        <span className="font-semibold text-slate-800">{st.assignment_points} ball</span>
                        <div className="text-[10px] text-slate-400">
                          {st.assignments_completed ?? 0}/{st.assignments_total ?? 0} bajarilgan
                        </div>
                      </>
                    ) : (
                      <span className="text-slate-300">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-center">
                    {st.activity_points !== undefined ? (
                      <>
                        <span className="font-semibold text-amber-700">{st.activity_points} ball</span>
                        {st.avg_activity_score !== null && st.avg_activity_score !== undefined && (
                          <div className="text-[10px] text-slate-400">o&apos;rtacha {st.avg_activity_score}</div>
                        )}
                      </>
                    ) : (
                      <span className="text-slate-300">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-center">
                    {st.attendance_rate_pct !== null && st.attendance_rate_pct !== undefined ? (
                      <span
                        className={`px-2 py-0.5 rounded-full font-semibold ${
                          st.attendance_rate_pct >= 80
                            ? "bg-emerald-50 text-emerald-700"
                            : st.attendance_rate_pct >= 60
                              ? "bg-amber-50 text-amber-700"
                              : "bg-rose-50 text-rose-700"
                        }`}
                      >
                        {st.attendance_rate_pct}%
                      </span>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-indigo-100 text-indigo-800 font-bold text-xs">
                      <Award className="w-3.5 h-3.5" /> {st.total_points}
                    </span>
                  </td>
                </tr>
              ))}
              {data.leaderboard.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-slate-400">
                    Guruhda hali talabalar yo&apos;q.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
