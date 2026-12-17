import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  BookOpen,
  Code2,
  Film,
  FolderPlus,
  KeyRound,
  Power,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
} from "lucide-react";
import { getApiErrorMessage } from "../../api/client";
import {
  adminApi,
  coursesApi,
  type AdminGroupItem,
  type AdminUserItem,
  type CourseDTO,
  type GroupMembersResponse,
} from "../../api/endpoints";
import { useAuth } from "../../app/AuthContext";
import { useToast } from "../../components/ui/ToastContext";
import { formatMoney } from "../../core/format";
import type { EffectiveFeatures, UserRole } from "../../types/lms";
import { CoursesManagerPanel } from "./CoursesManagerPanel";
import { PaymentsPanel } from "./PaymentsPanel";

function nextTriState(val: boolean | null): boolean | null {
  if (val === null) return true;
  if (val === true) return false;
  return null;
}

export const AdminDashboardPage: React.FC = () => {
  const { t } = useTranslation("admin");
  const { user } = useAuth();
  const { notify } = useToast();

  const triStateLabel = (val: boolean | null): string => {
    if (val === null) return t("dashboard.triState.inherit");
    return val ? t("dashboard.triState.forceOn") : t("dashboard.triState.forceOff");
  };
  const isSuperAdmin = user?.role === "super_admin";
  const [tab, setTab] = useState<"users" | "courses" | "groups" | "payments">("users");
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [groups, setGroups] = useState<AdminGroupItem[]>([]);
  const [courses, setCourses] = useState<CourseDTO[]>([]);
  const [inspectedGroupId, setInspectedGroupId] = useState<string | null>(null);
  const [members, setMembers] = useState<GroupMembersResponse | null>(null);

  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<UserRole>("teacher");
  const [passwordNotice, setPasswordNotice] = useState<{
    email: string;
    passwordType: string;
    randomPassword: string | null;
  } | null>(null);

  const [groupName, setGroupName] = useState("");
  const [groupCode, setGroupCode] = useState("");
  const [groupSubject, setGroupSubject] = useState("");
  const [groupMonthlyFee, setGroupMonthlyFee] = useState("");
  const [groupCourseModuleId, setGroupCourseModuleId] = useState("");

  const [editingGroupFeeId, setEditingGroupFeeId] = useState<string | null>(null);
  const [editingGroupFeeVal, setEditingGroupFeeVal] = useState("");
  const [editingEnrollmentId, setEditingEnrollmentId] = useState<string | null>(null);
  const [enCustomFee, setEnCustomFee] = useState("");
  const [enDiscount, setEnDiscount] = useState("0");
  const [enStartMonth, setEnStartMonth] = useState("");
  const [enEndMonth, setEnEndMonth] = useState("");

  const [selectedGroupId, setSelectedGroupId] = useState("");
  const [selectedTeacherId, setSelectedTeacherId] = useState("");
  const [selectedStudentId, setSelectedStudentId] = useState("");

  const loadAll = async () => {
    const [u, g, c] = await Promise.all([
      adminApi.listUsers(),
      adminApi.listGroups(),
      coursesApi.listCourses(),
    ]);
    setUsers(u);
    setGroups(g);
    setCourses(c);
    if (inspectedGroupId) {
      const m = await adminApi.listGroupMembers(inspectedGroupId).catch(() => null);
      setMembers(m);
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const inspectGroup = async (gid: string) => {
    setInspectedGroupId(gid);
    const m = await adminApi.listGroupMembers(gid);
    setMembers(m);
  };

  const admins = users.filter((u) => u.role === "admin");
  const teachers = users.filter((u) => u.role === "teacher");
  const students = users.filter((u) => u.role === "student");

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const created = await adminApi.createUser({
        full_name: fullName,
        email,
        phone: phone.trim() || undefined,
        password: password.trim() || undefined,
        role,
      });
      setFullName("");
      setEmail("");
      setPhone("");
      setPassword("");
      if (created.password_type === "random" && created.random_password) {
        setPasswordNotice({
          email: created.email,
          passwordType: "random",
          randomPassword: created.random_password,
        });
        notify(t("dashboard.toasts.userCreatedRandom"), "success");
      } else if (created.password_type === "initial") {
        setPasswordNotice({
          email: created.email,
          passwordType: "initial",
          randomPassword: null,
        });
        notify(t("dashboard.toasts.userCreatedInitial"), "success");
      } else {
        setPasswordNotice(null);
        notify(t("dashboard.toasts.userCreated"), "success");
      }
      await loadAll();
    } catch (err) {
      notify(getApiErrorMessage(err, t("dashboard.toasts.createUserError")), "error");
    }
  };

  const handleResetPassword = async (u: AdminUserItem) => {
    try {
      const res = await adminApi.resetUserPassword(u.id);
      if (res.password_type === "random" && res.random_password) {
        setPasswordNotice({
          email: res.email,
          passwordType: "random",
          randomPassword: res.random_password,
        });
        notify(t("dashboard.toasts.passwordResetRandom", { name: u.full_name }), "success");
      } else {
        setPasswordNotice({
          email: res.email,
          passwordType: "initial",
          randomPassword: null,
        });
        notify(t("dashboard.toasts.passwordResetInitial", { name: u.full_name }), "success");
      }
      await loadAll();
    } catch (err) {
      notify(getApiErrorMessage(err, t("dashboard.toasts.passwordResetError")), "error");
    }
  };

  const handleResetMfa = async (u: AdminUserItem) => {
    try {
      await adminApi.resetUserMfa(u.id);
      notify(t("dashboard.toasts.mfaResetSuccess", { name: u.full_name }), "success");
      await loadAll();
    } catch (err) {
      notify(getApiErrorMessage(err, t("dashboard.toasts.mfaResetError")), "error");
    }
  };

  const handleToggleUserActive = async (u: AdminUserItem) => {
    try {
      await adminApi.toggleUserActive(u.id, !u.is_active);
      setUsers((prev) =>
        prev.map((item) => (item.id === u.id ? { ...item, is_active: !u.is_active } : item))
      );
      notify(
        !u.is_active
          ? t("dashboard.toasts.userActivated", { name: u.full_name })
          : t("dashboard.toasts.userDisabled", { name: u.full_name }),
        "success"
      );
    } catch (err) {
      notify(getApiErrorMessage(err, t("dashboard.toasts.updateUserError")), "error");
    }
  };

  const handleToggleFeature = async (teacher: AdminUserItem, key: keyof EffectiveFeatures) => {
    const current = teacher.features ?? {
      python_compiler_enabled: false,
      ielts_module_enabled: false,
      server_video_upload_enabled: false,
    };
    const updated = { ...current, [key]: !current[key] };
    await adminApi.updateTeacherPermissions(teacher.id, updated);
    setUsers((prev) => prev.map((u) => (u.id === teacher.id ? { ...u, features: updated } : u)));
  };

  const handleCycleGroupOverride = async (
    g: AdminGroupItem,
    key: "python_compiler_override" | "ielts_module_override" | "server_video_upload_override"
  ) => {
    const updated = { ...g.overrides, [key]: nextTriState(g.overrides[key]) };
    await adminApi.updateGroupFeatures(g.id, updated);
    setGroups((prev) => prev.map((item) => (item.id === g.id ? { ...item, overrides: updated } : item)));
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const parsedFee = groupMonthlyFee.trim() ? Number(groupMonthlyFee) : null;
      await adminApi.createGroup({
        name: groupName,
        code: groupCode,
        subject: groupSubject || undefined,
        monthly_fee: parsedFee !== null && !Number.isNaN(parsedFee) ? parsedFee : null,
        course_module_id: groupCourseModuleId || null,
      });
      setGroupName("");
      setGroupCode("");
      setGroupSubject("");
      setGroupMonthlyFee("");
      setGroupCourseModuleId("");
      notify(t("dashboard.toasts.groupCreated"), "success");
      await loadAll();
    } catch (err) {
      notify(getApiErrorMessage(err, t("dashboard.toasts.createGroupError")), "error");
    }
  };

  const handleSaveGroupFee = async (groupId: string) => {
    try {
      const parsed = editingGroupFeeVal.trim() === "" ? null : Number(editingGroupFeeVal);
      if (parsed !== null && (Number.isNaN(parsed) || parsed < 0)) {
        notify(t("dashboard.toasts.negativeFeeError"), "error");
        return;
      }
      await adminApi.updateGroupFee(groupId, parsed);
      setEditingGroupFeeId(null);
      notify(t("dashboard.toasts.groupFeeSaved"), "success");
      await loadAll();
    } catch (err) {
      notify(getApiErrorMessage(err, t("dashboard.toasts.groupFeeError")), "error");
    }
  };

  const startEditEnrollment = (s: GroupMembersResponse["students"][number]) => {
    setEditingEnrollmentId(s.enrollment_id);
    setEnCustomFee(s.custom_monthly_fee !== null ? String(s.custom_monthly_fee) : "");
    setEnDiscount(String(s.discount_percent ?? 0));
    setEnStartMonth(s.billing_start_month ?? "");
    setEnEndMonth(s.billing_end_month ?? "");
  };

  const handleSaveEnrollmentBilling = async (enrollmentId: string) => {
    try {
      const customFee = enCustomFee.trim() === "" ? null : Number(enCustomFee);
      const discount = Number(enDiscount || 0);
      if (customFee !== null && (Number.isNaN(customFee) || customFee < 0)) {
        notify(t("dashboard.toasts.invalidCustomFee"), "error");
        return;
      }
      if (Number.isNaN(discount) || discount < 0 || discount > 100) {
        notify(t("dashboard.toasts.invalidDiscount"), "error");
        return;
      }
      await adminApi.updateEnrollmentBilling(enrollmentId, {
        custom_monthly_fee: customFee,
        discount_percent: Math.round(discount),
        billing_start_month: enStartMonth.trim() || null,
        billing_end_month: enEndMonth.trim() || null,
      });
      setEditingEnrollmentId(null);
      notify(t("dashboard.toasts.enrollmentBillingUpdated"), "success");
      await loadAll();
    } catch (err) {
      notify(getApiErrorMessage(err, t("dashboard.toasts.enrollmentBillingError")), "error");
    }
  };

  const allModuleOptions = courses.flatMap((c) =>
    c.modules.map((m) => ({ id: m.id, label: `${c.title} → ${m.title}` }))
  );

  const handleAssignTeacher = async () => {
    if (!selectedGroupId || !selectedTeacherId) return;
    try {
      await adminApi.assignTeacher(selectedGroupId, selectedTeacherId);
      notify(t("dashboard.toasts.teacherAssigned"), "success");
      await loadAll();
    } catch (err) {
      notify(getApiErrorMessage(err, t("dashboard.toasts.assignTeacherError")), "error");
    }
  };

  const handleEnrollStudent = async () => {
    if (!selectedGroupId || !selectedStudentId) return;
    try {
      await adminApi.enrollStudent(selectedGroupId, selectedStudentId);
      notify(t("dashboard.toasts.studentEnrolled"), "success");
      await loadAll();
    } catch (err) {
      notify(getApiErrorMessage(err, t("dashboard.toasts.enrollStudentError")), "error");
    }
  };

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
            <ShieldCheck className="w-6 h-6 text-indigo-600" />
            {isSuperAdmin ? t("dashboard.titleSuperAdmin") : t("dashboard.titleAdmin")}
          </h1>
          <p className="text-sm text-slate-500">
            {isSuperAdmin ? t("dashboard.subtitleSuperAdmin") : t("dashboard.subtitleAdmin")}
          </p>
        </div>

        <div className="inline-flex bg-white border border-slate-200 rounded-lg p-1">
          <button
            onClick={() => setTab("users")}
            className={`px-3.5 py-1.5 rounded-md text-sm font-medium cursor-pointer ${
              tab === "users" ? "bg-indigo-600 text-white" : "text-slate-600 hover:text-slate-900"
            }`}
          >
            {t("dashboard.tabs.users")}
          </button>
          {isSuperAdmin && (
            <button
              onClick={() => setTab("courses")}
              className={`px-3.5 py-1.5 rounded-md text-sm font-medium cursor-pointer ${
                tab === "courses" ? "bg-indigo-600 text-white" : "text-slate-600 hover:text-slate-900"
              }`}
            >
              {t("dashboard.tabs.courses")}
            </button>
          )}
          <button
            onClick={() => setTab("groups")}
            className={`px-3.5 py-1.5 rounded-md text-sm font-medium cursor-pointer ${
              tab === "groups" ? "bg-indigo-600 text-white" : "text-slate-600 hover:text-slate-900"
            }`}
          >
            {t("dashboard.tabs.groups")}
          </button>
          <button
            onClick={() => setTab("payments")}
            className={`px-3.5 py-1.5 rounded-md text-sm font-medium cursor-pointer ${
              tab === "payments" ? "bg-indigo-600 text-white" : "text-slate-600 hover:text-slate-900"
            }`}
          >
            {t("dashboard.tabs.payments")}
          </button>
        </div>
      </div>

      {tab === "payments" ? (
        <PaymentsPanel />
      ) : tab === "courses" ? (
        <CoursesManagerPanel onCoursesChanged={() => void loadAll()} />
      ) : tab === "users" ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <form
            onSubmit={handleCreateUser}
            className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 h-fit"
          >
            <h2 className="font-semibold text-slate-900 flex items-center gap-2">
              <UserPlus className="w-4 h-4 text-indigo-600" /> {t("dashboard.createUser.heading")}
            </h2>
            <input
              required
              placeholder={t("dashboard.createUser.fullNamePlaceholder")}
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
            />
            <input
              type="email"
              required
              placeholder={t("dashboard.createUser.emailPlaceholder")}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
            />
            <input
              type="text"
              placeholder={t("dashboard.createUser.phonePlaceholder")}
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
            />
            <input
              type="password"
              minLength={8}
              placeholder={t("dashboard.createUser.passwordPlaceholder")}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
            />
            <select
              value={role}
              onChange={(e) => setRole(e.target.value as UserRole)}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
            >
              <option value="teacher">{t("dashboard.createUser.roles.teacher")}</option>
              <option value="student">{t("dashboard.createUser.roles.student")}</option>
              {isSuperAdmin && <option value="admin">{t("dashboard.createUser.roles.admin")}</option>}
              {isSuperAdmin && (
                <option value="super_admin">{t("dashboard.createUser.roles.super_admin")}</option>
              )}
            </select>
            <button
              type="submit"
              className="w-full py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-sm font-medium cursor-pointer"
            >
              {t("dashboard.createUser.submit")}
            </button>
            {passwordNotice && (
              <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1">
                <div className="flex items-center justify-between font-semibold">
                  <span>{t("dashboard.createUser.passwordNoticeTitle", { email: passwordNotice.email })}</span>
                  <button
                    type="button"
                    onClick={() => setPasswordNotice(null)}
                    className="text-amber-700 hover:underline cursor-pointer"
                  >
                    {t("dashboard.createUser.close")}
                  </button>
                </div>
                {passwordNotice.randomPassword ? (
                  <div>
                    {t("dashboard.createUser.randomPasswordLabel")}{" "}
                    <code className="px-1.5 py-0.5 bg-white border border-amber-300 rounded font-bold select-all">
                      {passwordNotice.randomPassword}
                    </code>
                  </div>
                ) : (
                  <div>{t("dashboard.createUser.initialPasswordNote")}</div>
                )}
              </div>
            )}
          </form>

          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
            {isSuperAdmin && (
              <>
                <div className="px-5 py-3 border-b border-slate-200 bg-indigo-50/60 font-semibold text-sm text-indigo-900">
                  {t("dashboard.usersList.operationalAdmins", { count: admins.length })}
                </div>
                <div className="divide-y divide-slate-100">
                  {admins.map((a) => (
                    <div key={a.id} className="px-4 py-3 flex items-center justify-between text-sm">
                      <div>
                        <div className="font-medium text-slate-900">{a.full_name}</div>
                        <div className="text-xs text-slate-500">{a.email}</div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleResetPassword(a)}
                          className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-lg border border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100 font-medium cursor-pointer"
                        >
                          <KeyRound className="w-3 h-3" /> {t("dashboard.usersList.resetPassword")}
                        </button>
                        {isSuperAdmin && a.mfa_enabled && a.id !== user?.id && (
                          <button
                            type="button"
                            onClick={() => void handleResetMfa(a)}
                            className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-lg border border-purple-200 bg-purple-50 text-purple-800 hover:bg-purple-100 font-medium cursor-pointer"
                          >
                            {t("dashboard.usersList.resetMfa")}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleToggleUserActive(a)}
                          className={`text-xs px-2.5 py-1 rounded-full font-medium cursor-pointer ${
                            a.is_active ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-700"
                          }`}
                        >
                          {a.is_active ? t("dashboard.usersList.active") : t("dashboard.usersList.disabled")}
                        </button>
                      </div>
                    </div>
                  ))}
                  {admins.length === 0 && (
                    <div className="px-4 py-3 text-xs text-slate-400">
                      {t("dashboard.usersList.noAdmins")}
                    </div>
                  )}
                </div>
              </>
            )}

            <div className="px-5 py-3.5 border-t border-b border-slate-200 font-semibold text-sm text-slate-800">
              {isSuperAdmin
                ? t("dashboard.usersList.teachersHeadingSuperAdmin", { count: teachers.length })
                : t("dashboard.usersList.teachersHeading", { count: teachers.length })}
            </div>
            <div className="divide-y divide-slate-100">
              {teachers.map((teacher) => (
                <div key={teacher.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="flex items-center gap-2.5">
                    <div>
                      <div className="font-medium text-sm text-slate-900">
                        {teacher.full_name}{" "}
                        {!teacher.is_active && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-rose-100 text-rose-700">
                            {t("dashboard.usersList.disabled")}
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-500">{teacher.email}</div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {isSuperAdmin && (
                      <>
                        <button
                          type="button"
                          onClick={() => void handleToggleFeature(teacher, "python_compiler_enabled")}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border cursor-pointer transition ${
                            teacher.features?.python_compiler_enabled
                              ? "bg-emerald-50 border-emerald-300 text-emerald-700"
                              : "bg-slate-50 border-slate-200 text-slate-500"
                          }`}
                        >
                          <Code2 className="w-3.5 h-3.5" />
                          {t("dashboard.features.python")}:{" "}
                          {teacher.features?.python_compiler_enabled
                            ? t("dashboard.features.on")
                            : t("dashboard.features.off")}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleToggleFeature(teacher, "ielts_module_enabled")}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border cursor-pointer transition ${
                            teacher.features?.ielts_module_enabled
                              ? "bg-blue-50 border-blue-300 text-blue-700"
                              : "bg-slate-50 border-slate-200 text-slate-500"
                          }`}
                        >
                          <BookOpen className="w-3.5 h-3.5" />
                          {t("dashboard.features.ielts")}:{" "}
                          {teacher.features?.ielts_module_enabled
                            ? t("dashboard.features.on")
                            : t("dashboard.features.off")}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleToggleFeature(teacher, "server_video_upload_enabled")}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border cursor-pointer transition ${
                            teacher.features?.server_video_upload_enabled
                              ? "bg-purple-50 border-purple-300 text-purple-700"
                              : "bg-slate-50 border-slate-200 text-slate-500"
                          }`}
                        >
                          <Film className="w-3.5 h-3.5" />
                          {t("dashboard.features.video")}:{" "}
                          {teacher.features?.server_video_upload_enabled
                            ? t("dashboard.features.on")
                            : t("dashboard.features.off")}
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleResetPassword(teacher)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100 text-xs font-medium cursor-pointer"
                    >
                      <KeyRound className="w-3.5 h-3.5" /> {t("dashboard.usersList.resetPassword")}
                    </button>
                    {isSuperAdmin && teacher.mfa_enabled && (
                      <button
                        type="button"
                        onClick={() => void handleResetMfa(teacher)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-purple-200 bg-purple-50 text-purple-800 hover:bg-purple-100 text-xs font-medium cursor-pointer"
                      >
                        {t("dashboard.usersList.resetMfa")}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleToggleUserActive(teacher)}
                      className="p-1.5 rounded-lg border border-slate-200 text-slate-500 hover:text-rose-600 cursor-pointer"
                      title={
                        teacher.is_active
                          ? t("dashboard.usersList.disableAccount")
                          : t("dashboard.usersList.enableAccount")
                      }
                    >
                      <Power className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
              {teachers.length === 0 && (
                <div className="p-6 text-sm text-slate-400 text-center">
                  {t("dashboard.usersList.noTeachers")}
                </div>
              )}
            </div>

            <div className="px-5 py-3 border-t border-b border-slate-200 bg-slate-50 font-semibold text-sm text-slate-800">
              {t("dashboard.usersList.studentsHeading", { count: students.length })}
            </div>
            <div className="divide-y divide-slate-100 max-h-64 overflow-y-auto">
              {students.map((s) => (
                <div key={s.id} className="px-4 py-3 flex items-center justify-between text-sm">
                  <div>
                    <div className="font-medium text-slate-900">{s.full_name}</div>
                    <div className="text-xs text-slate-500">{s.email}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleResetPassword(s)}
                      className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-lg border border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100 font-medium cursor-pointer"
                    >
                      <KeyRound className="w-3 h-3" /> {t("dashboard.usersList.resetPassword")}
                    </button>
                    {isSuperAdmin && s.mfa_enabled && (
                      <button
                        type="button"
                        onClick={() => void handleResetMfa(s)}
                        className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-lg border border-purple-200 bg-purple-50 text-purple-800 hover:bg-purple-100 font-medium cursor-pointer"
                      >
                        {t("dashboard.usersList.resetMfa")}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleToggleUserActive(s)}
                      className={`text-xs px-2.5 py-1 rounded-full font-medium cursor-pointer ${
                        s.is_active ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-700"
                      }`}
                    >
                      {s.is_active ? t("dashboard.usersList.active") : t("dashboard.usersList.disabled")}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="space-y-5">
            <form
              onSubmit={handleCreateGroup}
              className="bg-white border border-slate-200 rounded-xl p-5 space-y-3"
            >
              <h2 className="font-semibold text-slate-900 flex items-center gap-2">
                <FolderPlus className="w-4 h-4 text-indigo-600" /> {t("dashboard.groups.createHeading")}
              </h2>
              <input
                required
                placeholder={t("dashboard.groups.namePlaceholder")}
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
              />
              <input
                required
                placeholder={t("dashboard.groups.codePlaceholder")}
                value={groupCode}
                onChange={(e) => setGroupCode(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
              />
              <input
                placeholder={t("dashboard.groups.subjectPlaceholder")}
                value={groupSubject}
                onChange={(e) => setGroupSubject(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
              />
              <input
                type="number"
                min={0}
                step={50000}
                placeholder={t("dashboard.groups.monthlyFeePlaceholder")}
                value={groupMonthlyFee}
                onChange={(e) => setGroupMonthlyFee(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
              />
              <select
                value={groupCourseModuleId}
                onChange={(e) => setGroupCourseModuleId(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
              >
                <option value="">{t("dashboard.groups.attachCourseLevel")}</option>
                {allModuleOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                className="w-full py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-sm font-medium cursor-pointer"
              >
                {t("dashboard.groups.createSubmit")}
              </button>
            </form>

            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <h2 className="font-semibold text-slate-900 flex items-center gap-2">
                <Users className="w-4 h-4 text-indigo-600" /> {t("dashboard.groups.assignHeading")}
              </h2>
              <select
                value={selectedGroupId}
                onChange={(e) => setSelectedGroupId(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
              >
                <option value="">{t("dashboard.groups.selectGroup")}</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} ({g.code})
                  </option>
                ))}
              </select>

              <div className="flex gap-2">
                <select
                  value={selectedTeacherId}
                  onChange={(e) => setSelectedTeacherId(e.target.value)}
                  className="flex-1 px-3 py-2 border border-slate-300 rounded-lg text-sm"
                >
                  <option value="">{t("dashboard.groups.selectTeacher")}</option>
                  {teachers.map((teacher) => (
                    <option key={teacher.id} value={teacher.id}>
                      {teacher.full_name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => void handleAssignTeacher()}
                  className="px-3 py-2 bg-slate-900 text-white text-xs rounded-lg font-medium cursor-pointer"
                >
                  {t("dashboard.groups.assignBtn")}
                </button>
              </div>

              <div className="flex gap-2">
                <select
                  value={selectedStudentId}
                  onChange={(e) => setSelectedStudentId(e.target.value)}
                  className="flex-1 px-3 py-2 border border-slate-300 rounded-lg text-sm"
                >
                  <option value="">{t("dashboard.groups.selectStudent")}</option>
                  {students.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.full_name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => void handleEnrollStudent()}
                  className="px-3 py-2 bg-emerald-600 text-white text-xs rounded-lg font-medium cursor-pointer"
                >
                  {t("dashboard.groups.enrollBtn")}
                </button>
              </div>
            </div>
          </div>

          <div className="lg:col-span-2 space-y-4">
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 font-semibold text-sm text-slate-800">
                {t("dashboard.groups.allGroupsHeading", { count: groups.length })}
              </div>
              <div className="divide-y divide-slate-100">
                {groups.map((g) => (
                  <div key={g.id} className="p-4 space-y-2.5">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <div className="font-semibold text-sm text-slate-900">
                          {g.name} <span className="text-xs font-mono text-slate-400">({g.code})</span>
                        </div>
                        <div className="text-xs text-slate-500 mt-0.5">
                          {t("dashboard.groups.groupStats", {
                            subject: g.subject || t("dashboard.groups.generalSubject"),
                            teachers: g.teacher_ids.length,
                            students: g.student_count,
                          })}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void inspectGroup(g.id)}
                        className="px-3 py-1.5 text-xs rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium cursor-pointer"
                      >
                        {t("dashboard.groups.manageMembers")}
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] font-medium text-slate-500">
                          {t("dashboard.groups.courseLevelLabel")}
                        </span>
                        <select
                          value={g.course_module_id ?? ""}
                          onChange={async (e) => {
                            const modId = e.target.value || null;
                            await adminApi.updateGroupModule(g.id, modId);
                            notify(t("dashboard.toasts.groupModuleUpdated"), "success");
                            await loadAll();
                          }}
                          className="px-2.5 py-1 text-xs border border-slate-300 rounded-md bg-white"
                        >
                          <option value="">{t("dashboard.groups.noneCustomOnly")}</option>
                          {allModuleOptions.map((opt) => (
                            <option key={opt.id} value={opt.id}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] font-medium text-slate-500">
                          {t("dashboard.groups.monthlyFeeLabel")}
                        </span>
                        {editingGroupFeeId === g.id ? (
                          <>
                            <input
                              type="number"
                              min={0}
                              step={50000}
                              value={editingGroupFeeVal}
                              onChange={(e) => setEditingGroupFeeVal(e.target.value)}
                              placeholder={t("dashboard.groups.currencyPlaceholder")}
                              className="w-28 px-2 py-1 text-xs border border-slate-300 rounded-md"
                            />
                            <button
                              type="button"
                              onClick={() => void handleSaveGroupFee(g.id)}
                              className="px-2 py-1 text-[11px] rounded bg-emerald-600 text-white font-medium cursor-pointer"
                            >
                              {t("dashboard.groups.save")}
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingGroupFeeId(null)}
                              className="px-2 py-1 text-[11px] rounded bg-slate-100 text-slate-600 cursor-pointer"
                            >
                              {t("dashboard.groups.cancel")}
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingGroupFeeId(g.id);
                              setEditingGroupFeeVal(g.monthly_fee !== null ? String(g.monthly_fee) : "");
                            }}
                            className="px-2 py-0.5 text-xs rounded-md border border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 font-medium cursor-pointer"
                          >
                            {g.monthly_fee !== null ? formatMoney(g.monthly_fee) : t("dashboard.groups.setFee")}
                          </button>
                        )}
                      </div>
                    </div>

                    {isSuperAdmin && (
                      <div className="flex flex-wrap gap-2">
                        {(
                          [
                            ["python_compiler_override", t("dashboard.features.python")],
                            ["ielts_module_override", t("dashboard.features.ielts")],
                            ["server_video_upload_override", t("dashboard.features.videoUpload")],
                          ] as const
                        ).map(([field, label]) => {
                          const val = g.overrides[field];
                          return (
                            <button
                              key={field}
                              type="button"
                              onClick={() => void handleCycleGroupOverride(g, field)}
                              className={`text-[11px] px-2.5 py-1 rounded-md border font-medium cursor-pointer ${
                                val === true
                                  ? "bg-emerald-50 border-emerald-300 text-emerald-700"
                                  : val === false
                                    ? "bg-rose-50 border-rose-300 text-rose-700"
                                    : "bg-slate-50 border-slate-200 text-slate-500"
                              }`}
                            >
                              {label}: {triStateLabel(val)}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {members && inspectedGroupId && (
              <div className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <h3 className="text-xs font-semibold uppercase text-slate-500 mb-2">
                    {t("dashboard.groups.assignedTeachers", { count: members.teachers.length })}
                  </h3>
                  <div className="space-y-1.5">
                    {members.teachers.map((teacher) => (
                      <div
                        key={teacher.id}
                        className="flex items-center justify-between text-xs p-2 rounded bg-slate-50"
                      >
                        <span>{teacher.full_name}</span>
                        <button
                          type="button"
                          onClick={async () => {
                            await adminApi.removeTeacher(inspectedGroupId, teacher.id);
                            notify(t("dashboard.toasts.teacherRemoved"), "success");
                            await loadAll();
                          }}
                          title={t("dashboard.groups.removeTeacherTitle")}
                          aria-label={t("dashboard.groups.removeTeacherTitle")}
                          className="text-slate-400 hover:text-rose-600 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                <div>
                  <h3 className="text-xs font-semibold uppercase text-slate-500 mb-2">
                    {t("dashboard.groups.enrolledStudents", { count: members.students.length })}
                  </h3>
                  <div className="space-y-2">
                    {members.students.map((s) => (
                      <div key={s.id} className="text-xs p-2.5 rounded-lg bg-slate-50 border border-slate-100 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <div className="font-medium text-slate-900">{s.full_name}</div>
                            <div className="text-[11px] text-slate-500">
                              {s.custom_monthly_fee !== null
                                ? t("dashboard.groups.customFeeDisplay", {
                                    amount: formatMoney(s.custom_monthly_fee),
                                  })
                                : t("dashboard.groups.groupFeeDisplay")}
                              {s.discount_percent > 0 ? ` • -${s.discount_percent}%` : ""}
                              {" • "}
                              {s.billing_start_month || "—"} →{" "}
                              {s.billing_end_month || t("dashboard.groups.activeStatus")}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                editingEnrollmentId === s.enrollment_id
                                  ? setEditingEnrollmentId(null)
                                  : startEditEnrollment(s)
                              }
                              className="px-2 py-1 text-[11px] rounded border border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 font-medium cursor-pointer"
                            >
                              {t("dashboard.groups.feeDiscountBtn")}
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                await adminApi.unenrollStudent(inspectedGroupId, s.id);
                                notify(t("dashboard.toasts.studentRemoved"), "success");
                                await loadAll();
                              }}
                              title={t("dashboard.groups.removeStudentTitle")}
                              aria-label={t("dashboard.groups.removeStudentTitle")}
                              className="text-slate-400 hover:text-rose-600 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        {editingEnrollmentId === s.enrollment_id && (
                          <div className="pt-2 border-t border-slate-200 grid grid-cols-2 gap-2">
                            <div>
                              <label className="block text-[10px] text-slate-500 mb-0.5">
                                {t("dashboard.groups.customFeeInputLabel")}
                              </label>
                              <input
                                type="number"
                                min={0}
                                step={50000}
                                value={enCustomFee}
                                onChange={(e) => setEnCustomFee(e.target.value)}
                                placeholder={t("dashboard.groups.currencyPlaceholder")}
                                className="w-full px-2 py-1 text-xs bg-white border border-slate-300 rounded"
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] text-slate-500 mb-0.5">
                                {t("dashboard.groups.discountInputLabel")}
                              </label>
                              <input
                                type="number"
                                min={0}
                                max={100}
                                value={enDiscount}
                                onChange={(e) => setEnDiscount(e.target.value)}
                                className="w-full px-2 py-1 text-xs bg-white border border-slate-300 rounded"
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] text-slate-500 mb-0.5">
                                {t("dashboard.groups.startMonthLabel")}
                              </label>
                              <input
                                type="month"
                                value={enStartMonth}
                                onChange={(e) => setEnStartMonth(e.target.value)}
                                className="w-full px-2 py-1 text-xs bg-white border border-slate-300 rounded"
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] text-slate-500 mb-0.5">
                                {t("dashboard.groups.endMonthLabel")}
                              </label>
                              <input
                                type="month"
                                value={enEndMonth}
                                onChange={(e) => setEnEndMonth(e.target.value)}
                                className="w-full px-2 py-1 text-xs bg-white border border-slate-300 rounded"
                              />
                            </div>
                            <div className="col-span-2 flex justify-end gap-1.5 pt-1">
                              <button
                                type="button"
                                onClick={() => setEditingEnrollmentId(null)}
                                className="px-2.5 py-1 text-[11px] rounded bg-slate-200 text-slate-700 cursor-pointer"
                              >
                                {t("dashboard.groups.cancel")}
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleSaveEnrollmentBilling(s.enrollment_id)}
                                className="px-2.5 py-1 text-[11px] rounded bg-emerald-600 text-white font-medium cursor-pointer"
                              >
                                {t("dashboard.groups.save")}
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
