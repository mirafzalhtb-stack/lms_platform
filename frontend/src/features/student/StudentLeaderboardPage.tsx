import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Trophy } from "lucide-react";
import { lmsApi } from "../../api/endpoints";
import { GroupLeaderboardPanel } from "../../components/analytics/GroupLeaderboardPanel";
import type { StudyGroup } from "../../types/lms";

export const StudentLeaderboardPage: React.FC = () => {
  const { t } = useTranslation("student");
  const [groups, setGroups] = useState<StudyGroup[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<string>("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    void lmsApi
      .listMyGroups()
      .then((g) => {
        setGroups(g);
        if (g.length > 0) setSelectedGroupId(g[0].id);
      })
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return <div className="p-10 text-center text-sm text-slate-400">{t("leaderboard.loading")}</div>;
  }

  return (
    <div className="max-w-5xl mx-auto space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
            <Trophy className="w-6 h-6 text-amber-500" />
            {t("leaderboard.title")}
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {t("leaderboard.subtitle")}
          </p>
        </div>

        {groups.length > 1 && (
          <div className="flex flex-wrap gap-1.5">
            {groups.map((g) => (
              <button
                key={g.id}
                type="button"
                onClick={() => setSelectedGroupId(g.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                  selectedGroupId === g.id
                    ? "bg-indigo-600 text-white"
                    : "bg-white border border-slate-200 text-slate-700 hover:border-indigo-300"
                }`}
              >
                {g.name}
              </button>
            ))}
          </div>
        )}
      </div>

      {selectedGroupId ? (
        <GroupLeaderboardPanel groupId={selectedGroupId} />
      ) : (
        <div className="bg-white border border-dashed border-slate-300 rounded-xl p-10 text-center text-sm text-slate-400">
          {t("leaderboard.emptyGroups")}
        </div>
      )}
    </div>
  );
};
