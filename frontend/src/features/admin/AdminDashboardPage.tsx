import React, { useEffect, useState } from "react";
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
import type { EffectiveFeatures, UserRole } from "../../types/lms";
import { CoursesManagerPanel } from "./CoursesManagerPanel";
import { formatUzs } from "./FinancePage";
import { PaymentsPanel } from "./PaymentsPanel";

function nextTriState(val: boolean | null): boolean | null {
  if (val === null) return true;
  if (val === true) return false;
  return null;
}

function triStateLabel(val: boolean | null): string {
  if (val === null) return "Inherit";
  return val ? "Force ON" : "Force OFF";
}

export const AdminDashboardPage: React.FC = () => {
  const { user } = useAuth();
  const { notify } = useToast();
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
        notify("Foydalanuvchi yaratildi. Tasodifiy parolni saqlab oling!", "success");
      } else if (created.password_type === "initial") {
        setPasswordNotice({
          email: created.email,
          passwordType: "initial",
          randomPassword: null,
        });
        notify("Foydalanuvchi boshlang'ich parol bilan yaratildi.", "success");
      } else {
        setPasswordNotice(null);
        notify("User account created.", "success");
      }
      await loadAll();
    } catch (err) {
      notify(getApiErrorMessage(err, "Failed to create user."), "error");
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
        notify(`${u.full_name} paroli tiklandi (tasodifiy parol ko'rsatildi).`, "success");
      } else {
        setPasswordNotice({
          email: res.email,
          passwordType: "initial",
          randomPassword: null,
        });
        notify(`${u.full_name} paroli boshlang'ich parolga tiklandi (14 kun amal qiladi).`, "success");
      }
      await loadAll();
    } catch (err) {
      notify(getApiErrorMessage(err, "Parolni tiklashda xatolik."), "error");
    }
  };

  const handleResetMfa = async (u: AdminUserItem) => {
    try {
      await adminApi.resetUserMfa(u.id);
      notify(`${u.full_name} uchun MFA tiklandi va barcha sessiyalar yakunlandi.`, "success");
      await loadAll();
    } catch (err) {
      notify(getApiErrorMessage(err, "MFA tiklashda xatolik yuz berdi."), "error");
    }
  };

  const handleToggleUserActive = async (u: AdminUserItem) => {
    try {
      await adminApi.toggleUserActive(u.id, !u.is_active);
      setUsers((prev) =>
        prev.map((item) => (item.id === u.id ? { ...item, is_active: !u.is_active } : item))
      );
      notify(`${u.full_name} is now ${!u.is_active ? "active" : "disabled"}.`, "success");
    } catch (err) {
      notify(getApiErrorMessage(err, "Failed to update user."), "error");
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
      notify("Study group created.", "success");
      await loadAll();
    } catch (err) {
      notify(getApiErrorMessage(err, "Failed to create group."), "error");
    }
  };

  const handleSaveGroupFee = async (groupId: string) => {
    try {
      const parsed = editingGroupFeeVal.trim() === "" ? null : Number(editingGroupFeeVal);
      if (parsed !== null && (Number.isNaN(parsed) || parsed < 0)) {
        notify("Oylik narx manfiy bo'lishi mumkin emas.", "error");
        return;
      }
      await adminApi.updateGroupFee(groupId, parsed);
      setEditingGroupFeeId(null);
      notify("Guruh oylik narxi saqlandi.", "success");
      await loadAll();
    } catch (err) {
      notify(getApiErrorMessage(err, "Oylik narxni saqlashda xatolik."), "error");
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
        notify("Maxsus narx noto'g'ri.", "error");
        return;
      }
      if (Number.isNaN(discount) || discount < 0 || discount > 100) {
        notify("Chegirma 0 dan 100 gacha bo'lishi kerak.", "error");
        return;
      }
      await adminApi.updateEnrollmentBilling(enrollmentId, {
        custom_monthly_fee: customFee,
        discount_percent: Math.round(discount),
        billing_start_month: enStartMonth.trim() || null,
        billing_end_month: enEndMonth.trim() || null,
      });
      setEditingEnrollmentId(null);
      notify("Talaba to'lov shartlari yangilandi.", "success");
      await loadAll();
    } catch (err) {
      notify(getApiErrorMessage(err, "To'lov shartlarini saqlab bo'lmadi."), "error");
    }
  };

  const allModuleOptions = courses.flatMap((c) =>
    c.modules.map((m) => ({ id: m.id, label: `${c.title} → ${m.title}` }))
  );

  const handleAssignTeacher = async () => {
    if (!selectedGroupId || !selectedTeacherId) return;
    try {
      await adminApi.assignTeacher(selectedGroupId, selectedTeacherId);
      notify("Teacher assigned to group.", "success");
      await loadAll();
    } catch (err) {
      notify(getApiErrorMessage(err, "Failed to assign teacher."), "error");
    }
  };

  const handleEnrollStudent = async () => {
    if (!selectedGroupId || !selectedStudentId) return;
    try {
      await adminApi.enrollStudent(selectedGroupId, selectedStudentId);
      notify("Student enrolled into group.", "success");
      await loadAll();
    } catch (err) {
      notify(getApiErrorMessage(err, "Failed to enroll student."), "error");
    }
  };

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
            <ShieldCheck className="w-6 h-6 text-indigo-600" />
            {isSuperAdmin ? "Super Admin Console" : "Admin Console (Operations)"}
          </h1>
          <p className="text-sm text-slate-500">
            {isSuperAdmin
              ? "Manage Admins, Teachers, Students, Courses, Groups, Feature Toggles, and Payments."
              : "Manage Teachers, Students, Study Groups, Enrollments, Schedule, and Payment Receipts."}
          </p>
        </div>

        <div className="inline-flex bg-white border border-slate-200 rounded-lg p-1">
          <button
            onClick={() => setTab("users")}
            className={`px-3.5 py-1.5 rounded-md text-sm font-medium cursor-pointer ${
              tab === "users" ? "bg-indigo-600 text-white" : "text-slate-600 hover:text-slate-900"
            }`}
          >
            Users
          </button>
          {isSuperAdmin && (
            <button
              onClick={() => setTab("courses")}
              className={`px-3.5 py-1.5 rounded-md text-sm font-medium cursor-pointer ${
                tab === "courses" ? "bg-indigo-600 text-white" : "text-slate-600 hover:text-slate-900"
              }`}
            >
              Courses & Levels
            </button>
          )}
          <button
            onClick={() => setTab("groups")}
            className={`px-3.5 py-1.5 rounded-md text-sm font-medium cursor-pointer ${
              tab === "groups" ? "bg-indigo-600 text-white" : "text-slate-600 hover:text-slate-900"
            }`}
          >
            Groups
          </button>
          <button
            onClick={() => setTab("payments")}
            className={`px-3.5 py-1.5 rounded-md text-sm font-medium cursor-pointer ${
              tab === "payments" ? "bg-indigo-600 text-white" : "text-slate-600 hover:text-slate-900"
            }`}
          >
            Payments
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
              <UserPlus className="w-4 h-4 text-indigo-600" /> Create Account
            </h2>
            <input
              required
              placeholder="Full name"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
            />
            <input
              type="email"
              required
              placeholder="Email address"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
            />
            <input
              type="text"
              placeholder="Telefon (+998 90 123-45-67)"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
            />
            <input
              type="password"
              minLength={8}
              placeholder="Parol (bo'sh qolsa boshlang'ich parol)"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
            />
            <select
              value={role}
              onChange={(e) => setRole(e.target.value as UserRole)}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
            >
              <option value="teacher">Teacher (Ustoz)</option>
              <option value="student">Student (Talaba)</option>
              {isSuperAdmin && <option value="admin">Admin (Menejer)</option>}
              {isSuperAdmin && <option value="super_admin">Super Admin</option>}
            </select>
            <button
              type="submit"
              className="w-full py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-sm font-medium cursor-pointer"
            >
              Create User
            </button>
            {passwordNotice && (
              <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1">
                <div className="flex items-center justify-between font-semibold">
                  <span>Parol holati ({passwordNotice.email})</span>
                  <button
                    type="button"
                    onClick={() => setPasswordNotice(null)}
                    className="text-amber-700 hover:underline cursor-pointer"
                  >
                    Yopish
                  </button>
                </div>
                {passwordNotice.randomPassword ? (
                  <div>
                    Tasodifiy bir martalik parol:{" "}
                    <code className="px-1.5 py-0.5 bg-white border border-amber-300 rounded font-bold select-all">
                      {passwordNotice.randomPassword}
                    </code>
                  </div>
                ) : (
                  <div>
                    Boshlang&apos;ich parol (Familiya+Ism bosh harflari + telefon oxirgi 9 raqami) o&apos;rnatildi.
                  </div>
                )}
              </div>
            )}
          </form>

          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
            {isSuperAdmin && (
              <>
                <div className="px-5 py-3 border-b border-slate-200 bg-indigo-50/60 font-semibold text-sm text-indigo-900">
                  Operational Admins ({admins.length})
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
                          <KeyRound className="w-3 h-3" /> Parolni tiklash
                        </button>
                        {isSuperAdmin && a.mfa_enabled && a.id !== user?.id && (
                          <button
                            type="button"
                            onClick={() => void handleResetMfa(a)}
                            className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-lg border border-purple-200 bg-purple-50 text-purple-800 hover:bg-purple-100 font-medium cursor-pointer"
                          >
                            MFA tiklash
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleToggleUserActive(a)}
                          className={`text-xs px-2.5 py-1 rounded-full font-medium cursor-pointer ${
                            a.is_active ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-700"
                          }`}
                        >
                          {a.is_active ? "Active" : "Disabled"}
                        </button>
                      </div>
                    </div>
                  ))}
                  {admins.length === 0 && (
                    <div className="px-4 py-3 text-xs text-slate-400">
                      Hali alohida Admin qo&apos;shilmagan. Chap tomondan Role → Admin tanlab yarating.
                    </div>
                  )}
                </div>
              </>
            )}

            <div className="px-5 py-3.5 border-t border-b border-slate-200 font-semibold text-sm text-slate-800">
              Teachers {isSuperAdmin ? "& Dynamic Feature Permissions" : ""} ({teachers.length})
            </div>
            <div className="divide-y divide-slate-100">
              {teachers.map((t) => (
                <div key={t.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="flex items-center gap-2.5">
                    <div>
                      <div className="font-medium text-sm text-slate-900">
                        {t.full_name}{" "}
                        {!t.is_active && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-rose-100 text-rose-700">
                            Disabled
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-500">{t.email}</div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {isSuperAdmin && (
                      <>
                        <button
                          type="button"
                          onClick={() => void handleToggleFeature(t, "python_compiler_enabled")}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border cursor-pointer transition ${
                            t.features?.python_compiler_enabled
                              ? "bg-emerald-50 border-emerald-300 text-emerald-700"
                              : "bg-slate-50 border-slate-200 text-slate-500"
                          }`}
                        >
                          <Code2 className="w-3.5 h-3.5" />
                          Python: {t.features?.python_compiler_enabled ? "ON" : "OFF"}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleToggleFeature(t, "ielts_module_enabled")}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border cursor-pointer transition ${
                            t.features?.ielts_module_enabled
                              ? "bg-blue-50 border-blue-300 text-blue-700"
                              : "bg-slate-50 border-slate-200 text-slate-500"
                          }`}
                        >
                          <BookOpen className="w-3.5 h-3.5" />
                          IELTS: {t.features?.ielts_module_enabled ? "ON" : "OFF"}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleToggleFeature(t, "server_video_upload_enabled")}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border cursor-pointer transition ${
                            t.features?.server_video_upload_enabled
                              ? "bg-purple-50 border-purple-300 text-purple-700"
                              : "bg-slate-50 border-slate-200 text-slate-500"
                          }`}
                        >
                          <Film className="w-3.5 h-3.5" />
                          Video: {t.features?.server_video_upload_enabled ? "ON" : "OFF"}
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleResetPassword(t)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100 text-xs font-medium cursor-pointer"
                    >
                      <KeyRound className="w-3.5 h-3.5" /> Parolni tiklash
                    </button>
                    {isSuperAdmin && t.mfa_enabled && (
                      <button
                        type="button"
                        onClick={() => void handleResetMfa(t)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-purple-200 bg-purple-50 text-purple-800 hover:bg-purple-100 text-xs font-medium cursor-pointer"
                      >
                        MFA tiklash
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleToggleUserActive(t)}
                      className="p-1.5 rounded-lg border border-slate-200 text-slate-500 hover:text-rose-600 cursor-pointer"
                      title={t.is_active ? "Disable account" : "Enable account"}
                    >
                      <Power className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
              {teachers.length === 0 && (
                <div className="p-6 text-sm text-slate-400 text-center">No teachers created yet.</div>
              )}
            </div>

            <div className="px-5 py-3 border-t border-b border-slate-200 bg-slate-50 font-semibold text-sm text-slate-800">
              Students ({students.length})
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
                      <KeyRound className="w-3 h-3" /> Parolni tiklash
                    </button>
                    {isSuperAdmin && s.mfa_enabled && (
                      <button
                        type="button"
                        onClick={() => void handleResetMfa(s)}
                        className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-lg border border-purple-200 bg-purple-50 text-purple-800 hover:bg-purple-100 font-medium cursor-pointer"
                      >
                        MFA tiklash
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleToggleUserActive(s)}
                      className={`text-xs px-2.5 py-1 rounded-full font-medium cursor-pointer ${
                        s.is_active ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-700"
                      }`}
                    >
                      {s.is_active ? "Active" : "Disabled"}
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
                <FolderPlus className="w-4 h-4 text-indigo-600" /> Create Study Group
              </h2>
              <input
                required
                placeholder="Group name (e.g. Python Bootcamp A1)"
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
              />
              <input
                required
                placeholder="Unique code (e.g. PY-2026-A1)"
                value={groupCode}
                onChange={(e) => setGroupCode(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
              />
              <input
                placeholder="Subject (e.g. Computer Science / IELTS)"
                value={groupSubject}
                onChange={(e) => setGroupSubject(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
              />
              <input
                type="number"
                min={0}
                step={50000}
                placeholder="Oylik narx (so'm, ixtiyoriy, masalan: 800000)"
                value={groupMonthlyFee}
                onChange={(e) => setGroupMonthlyFee(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
              />
              <select
                value={groupCourseModuleId}
                onChange={(e) => setGroupCourseModuleId(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
              >
                <option value="">Attach Course Level (optional)...</option>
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
                Create Group
              </button>
            </form>

            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <h2 className="font-semibold text-slate-900 flex items-center gap-2">
                <Users className="w-4 h-4 text-indigo-600" /> Assign Teacher / Enroll Student
              </h2>
              <select
                value={selectedGroupId}
                onChange={(e) => setSelectedGroupId(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
              >
                <option value="">Select study group...</option>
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
                  <option value="">Select teacher...</option>
                  {teachers.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.full_name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => void handleAssignTeacher()}
                  className="px-3 py-2 bg-slate-900 text-white text-xs rounded-lg font-medium cursor-pointer"
                >
                  Assign
                </button>
              </div>

              <div className="flex gap-2">
                <select
                  value={selectedStudentId}
                  onChange={(e) => setSelectedStudentId(e.target.value)}
                  className="flex-1 px-3 py-2 border border-slate-300 rounded-lg text-sm"
                >
                  <option value="">Select student...</option>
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
                  Enroll
                </button>
              </div>
            </div>
          </div>

          <div className="lg:col-span-2 space-y-4">
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 font-semibold text-sm text-slate-800">
                All Study Groups & Per-Group Feature Overrides ({groups.length})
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
                          {g.subject || "General"} • {g.teacher_ids.length} teacher(s) • {g.student_count}{" "}
                          student(s)
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void inspectGroup(g.id)}
                        className="px-3 py-1.5 text-xs rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium cursor-pointer"
                      >
                        Manage Members
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] font-medium text-slate-500">Course Level:</span>
                        <select
                          value={g.course_module_id ?? ""}
                          onChange={async (e) => {
                            const modId = e.target.value || null;
                            await adminApi.updateGroupModule(g.id, modId);
                            notify("Guruhning kurs leveli yangilandi.", "success");
                            await loadAll();
                          }}
                          className="px-2.5 py-1 text-xs border border-slate-300 rounded-md bg-white"
                        >
                          <option value="">None (custom lessons only)</option>
                          {allModuleOptions.map((opt) => (
                            <option key={opt.id} value={opt.id}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] font-medium text-slate-500">Oylik narx:</span>
                        {editingGroupFeeId === g.id ? (
                          <>
                            <input
                              type="number"
                              min={0}
                              step={50000}
                              value={editingGroupFeeVal}
                              onChange={(e) => setEditingGroupFeeVal(e.target.value)}
                              placeholder="so'm"
                              className="w-28 px-2 py-1 text-xs border border-slate-300 rounded-md"
                            />
                            <button
                              type="button"
                              onClick={() => void handleSaveGroupFee(g.id)}
                              className="px-2 py-1 text-[11px] rounded bg-emerald-600 text-white font-medium cursor-pointer"
                            >
                              Saqlash
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingGroupFeeId(null)}
                              className="px-2 py-1 text-[11px] rounded bg-slate-100 text-slate-600 cursor-pointer"
                            >
                              Bekor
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
                            {g.monthly_fee !== null ? formatUzs(g.monthly_fee) : "Belgilash"}
                          </button>
                        )}
                      </div>
                    </div>

                    {isSuperAdmin && (
                      <div className="flex flex-wrap gap-2">
                        {(
                          [
                            ["python_compiler_override", "Python"],
                            ["ielts_module_override", "IELTS"],
                            ["server_video_upload_override", "Video Upload"],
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
                    Assigned Teachers ({members.teachers.length})
                  </h3>
                  <div className="space-y-1.5">
                    {members.teachers.map((t) => (
                      <div
                        key={t.id}
                        className="flex items-center justify-between text-xs p-2 rounded bg-slate-50"
                      >
                        <span>{t.full_name}</span>
                        <button
                          type="button"
                          onClick={async () => {
                            await adminApi.removeTeacher(inspectedGroupId, t.id);
                            notify("Teacher removed from group.", "success");
                            await loadAll();
                          }}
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
                    Enrolled Students ({members.students.length})
                  </h3>
                  <div className="space-y-2">
                    {members.students.map((s) => (
                      <div key={s.id} className="text-xs p-2.5 rounded-lg bg-slate-50 border border-slate-100 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <div className="font-medium text-slate-900">{s.full_name}</div>
                            <div className="text-[11px] text-slate-500">
                              {s.custom_monthly_fee !== null
                                ? `Maxsus: ${formatUzs(s.custom_monthly_fee)}`
                                : "Guruh narxi"}
                              {s.discount_percent > 0 ? ` • -${s.discount_percent}%` : ""}
                              {" • "}
                              {s.billing_start_month || "—"} → {s.billing_end_month || "faol"}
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
                              Narx / Chegirma
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                await adminApi.unenrollStudent(inspectedGroupId, s.id);
                                notify("Student removed from group.", "success");
                                await loadAll();
                              }}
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
                                Maxsus narx (bo'sh = guruh)
                              </label>
                              <input
                                type="number"
                                min={0}
                                step={50000}
                                value={enCustomFee}
                                onChange={(e) => setEnCustomFee(e.target.value)}
                                placeholder="so'm"
                                className="w-full px-2 py-1 text-xs bg-white border border-slate-300 rounded"
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] text-slate-500 mb-0.5">
                                Chegirma (%)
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
                                Boshlanish oyi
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
                                Tugash oyi (ketganda)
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
                                Bekor
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleSaveEnrollmentBilling(s.enrollment_id)}
                                className="px-2.5 py-1 text-[11px] rounded bg-emerald-600 text-white font-medium cursor-pointer"
                              >
                                Saqlash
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
