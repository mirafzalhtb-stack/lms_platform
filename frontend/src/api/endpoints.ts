import { apiClient } from "./client";
import type {
  AssignmentType,
  AuthUser,
  EffectiveFeatures,
  IeltsQuestionType,
  Lesson,
  QuizDifficulty,
  QuizQuestionType,
  StudyGroup,
  UserRole,
  VideoReminderQuestion,
} from "../types/lms";

export interface AdminUserItem {
  id: string;
  email: string;
  full_name: string;
  phone?: string | null;
  role: UserRole;
  is_active: boolean;
  must_change_password?: boolean;
  mfa_enabled?: boolean;
  features: EffectiveFeatures | null;
}

export interface ImportedCredentialItem {
  full_name: string;
  login: string;
  role: string;
  password_type: "initial" | "random";
  random_password: string | null;
}

export interface AdminGroupItem {
  id: string;
  name: string;
  code: string;
  subject: string | null;
  monthly_fee: number | null;
  is_archived?: boolean;
  course_module_id: string | null;
  course_title: string | null;
  module_title: string | null;
  teacher_ids: string[];
  student_count: number;
  overrides: {
    python_compiler_override: boolean | null;
    ielts_module_override: boolean | null;
    server_video_upload_override: boolean | null;
  };
}

export interface CourseModuleDTO {
  id: string;
  title: string;
  level_code: string | null;
  description: string | null;
  order_index: number;
  lesson_count: number;
  group_count: number;
}

export interface CourseDTO {
  id: string;
  title: string;
  code: string;
  description: string | null;
  is_active: boolean;
  created_at: string;
  created_by_name: string | null;
  total_modules: number;
  total_lessons: number;
  total_materials: number;
  total_groups: number;
  total_students: number;
  teachers: string[];
  modules: CourseModuleDTO[];
}

export interface CourseDetailModuleDTO {
  id: string;
  title: string;
  level_code: string | null;
  description: string | null;
  order_index: number;
  group_count: number;
  lessons: Array<{
    id: string;
    title: string;
    description: string | null;
    order_index: number;
    materials: Array<{
      id: string;
      title: string;
      description: string | null;
      material_type: "html_presentation" | "youtube_video" | "server_video" | "pdf" | "docx" | "image";
      youtube_video_id: string | null;
      duration_seconds: number | null;
      is_downloadable: boolean;
    }>;
  }>;
}

export interface CourseDetailGroupDTO {
  id: string;
  name: string;
  code: string;
  module_id: string;
  module_title: string;
  student_count: number;
  teachers: string[];
}

export interface CourseDetailDTO extends Omit<CourseDTO, "modules"> {
  modules: CourseDetailModuleDTO[];
  groups: CourseDetailGroupDTO[];
}

export interface SharedModuleLessonDTO {
  id: string;
  title: string;
  description: string | null;
  order_index: number;
  materials: Array<{
    id: string;
    title: string;
    material_type: string;
    youtube_video_id: string | null;
  }>;
}

export interface TeacherReminder {
  id: string;
  title: string;
  notes: string | null;
  group_id: string | null;
  priority: "low" | "medium" | "high";
  due_at: string | null;
  is_completed: boolean;
}

export interface AssignmentSummary {
  id: string;
  title: string;
  assignment_type: AssignmentType;
  max_score: number;
  due_at: string | null;
  lesson_id: string | null;
  lesson_title?: string | null;
  grading_mode?: "manual" | "auto";
  is_unlocked?: boolean;
  lock_reason?: string | null;
  total_students?: number;
  submitted_count?: number;
  graded_count?: number;
}

export interface AssignmentRosterStudent {
  student_id: string;
  full_name: string;
  email: string;
  status: "not_submitted" | "submitted" | "graded";
  attempts: number;
  score: number | null;
  submitted_at: string | null;
  submission: SubmissionReviewItem | null;
}

export interface AssignmentRosterResponse {
  assignment: {
    id: string;
    group_id: string;
    group_name: string;
    title: string;
    assignment_type: AssignmentType;
    max_score: number;
    due_at: string | null;
    grading_mode: "manual" | "auto";
  };
  counts: {
    total: number;
    not_submitted: number;
    submitted: number;
    graded: number;
  };
  students: AssignmentRosterStudent[];
}

export interface AvailableCourseLevelsDTO {
  course_id: string;
  course_title: string;
  course_code: string;
  modules: Array<{
    id: string;
    title: string;
    level_code: string | null;
    order_index: number;
  }>;
}

export interface IeltsQuestionDTO {
  id: string;
  question_type: IeltsQuestionType;
  prompt: string;
  options_json: Record<string, unknown>;
  points: number;
  correct_answer_json?: Record<string, unknown> | null;
}

export interface IeltsSectionDTO {
  id: string;
  title: string;
  instructions: string | null;
  passage_text: string | null;
  questions: IeltsQuestionDTO[];
}

export interface AssignmentDetail {
  id: string;
  title: string;
  instructions: string | null;
  lesson_id?: string | null;
  assignment_type: AssignmentType;
  max_score: number;
  due_at: string | null;
  settings_json: Record<string, unknown>;
  python_config: {
    starter_code: string;
    time_limit_ms: number;
    test_cases: Array<{
      id: string;
      name: string;
      stdin: string;
      expected_stdout: string;
      is_hidden?: boolean;
      points?: number;
    }>;
    reference_solution?: string | null;
  } | null;
  ielts_sections: IeltsSectionDTO[];
}

export interface SubmissionReviewItem {
  id: string;
  student_id: string;
  status: string;
  submitted_at: string | null;
  score: number | null;
  teacher_feedback: string | null;
  python_submission: {
    source_code: string;
    stdout: string | null;
    stderr: string | null;
    execution_runtime: string;
    test_results_json?: Array<Record<string, unknown>>;
    results_source?: string;
  } | null;
  ielts_answers: Array<{
    question_id: string;
    answer_json: Record<string, unknown>;
    word_count: number | null;
    is_correct: boolean | null;
    awarded_points: number | null;
  }>;
  files: Array<{ id: string; filename: string; size_bytes: number }>;
  comments: Array<{ id: string; author_id: string | null; body: string; created_at: string }>;
}

export interface GroupMembersResponse {
  group_id: string;
  teachers: Array<{ id: string; full_name: string; email: string }>;
  students: Array<{
    id: string;
    enrollment_id: string;
    full_name: string;
    email: string;
    phone?: string | null;
    status: string;
    custom_monthly_fee: number | null;
    discount_percent: number;
    billing_start_month: string | null;
    billing_end_month: string | null;
  }>;
}

export interface StudentVideoQuestionOverview {
  id: string;
  material_id: string;
  material_title: string;
  lesson_title: string;
  group_id: string;
  timestamp_seconds: number | null;
  question_text: string;
  is_resolved: boolean;
}

export interface StudentMySubmission {
  id: string;
  attempt_number: number;
  status: string;
  submitted_at: string | null;
  score: number | null;
  teacher_feedback: string | null;
  graded_at: string | null;
  python_submission: {
    source_code: string;
    stdout: string | null;
    stderr: string | null;
    execution_runtime: string;
    test_results_json: Array<Record<string, unknown>>;
  } | null;
  ielts_answers: Array<{
    question_id: string;
    answer_json: Record<string, unknown>;
    word_count: number | null;
    is_correct: boolean | null;
    awarded_points: number | null;
    teacher_note: string | null;
  }>;
  files: Array<{ id: string; filename: string; size_bytes: number }>;
  comments: Array<{ id: string; author_id: string | null; body: string; created_at: string }>;
}

export interface ScheduleEntryItem {
  id: string;
  group_id: string;
  group_name: string;
  group_code: string;
  subject?: string | null;
  course_title?: string | null;
  module_title?: string | null;
  teacher_id: string | null;
  teacher_name: string | null;
  day_of_week: number;
  start_time: string;
  end_time: string;
  room_or_link: string | null;
  note: string | null;
}

export interface PaymentSettingsDTO {
  default_due_day: number;
  auto_block_enabled: boolean;
  google_sheet_url: string | null;
  email_column: string;
  status_column: string;
  month_column: string;
  amount_column: string;
  group_code_column: string;
  payment_instructions: string | null;
  payment_link: string | null;
  webhook_secret: string | null;
  auto_sync_enabled: boolean;
  auto_sync_interval_minutes: number;
  last_sync_error: string | null;
  last_synced_at: string | null;
  last_sync_summary: Record<string, unknown>;
}

export interface PaymentReceiptItem {
  id: string;
  student_id: string;
  student_name: string;
  student_email: string;
  group_id: string | null;
  group_name: string;
  billing_month: string;
  amount: number;
  payment_method: string;
  reference_id: string | null;
  student_note: string | null;
  has_file: boolean;
  filename: string | null;
  mime_type: string | null;
  review_status: "pending" | "approved" | "rejected";
  review_note: string | null;
  created_at: string;
  reviewed_at: string | null;
}

export interface StudentPaymentInfoDTO {
  default_due_day: number;
  current_month: string;
  payment_instructions: string | null;
  payment_link: string | null;
  receipts: Array<{
    id: string;
    group_name: string;
    billing_month: string;
    amount: number;
    payment_method: string;
    review_status: "pending" | "approved" | "rejected";
    review_note: string | null;
    created_at: string;
  }>;
}

export interface PaymentOverviewItem {
  enrollment_id: string;
  student_id: string;
  student_name: string;
  student_email: string;
  group_id: string;
  group_name: string;
  group_code: string;
  billing_month: string;
  payment_status: "paid" | "unpaid" | "partial" | "exempt";
  amount_paid: number | null;
  source: "manual" | "google_sheets" | null;
  paid_at: string | null;
  access_override: "auto" | "force_unlock" | "force_lock";
  is_currently_blocked: boolean;
}

export type AttendanceStatus = "present" | "late" | "excused" | "absent";

export interface GroupAttendanceRosterItem {
  student_id: string;
  full_name: string;
  email: string;
  status: AttendanceStatus | null;
  activity_score?: number | null;
  note: string;
  stats: {
    present: number;
    late: number;
    excused: number;
    absent: number;
    total: number;
    attendance_rate_pct: number | null;
    avg_activity_score?: number | null;
    activity_total_points?: number;
    assignments_submitted?: number;
    assignments_total?: number;
    avg_assignment_score?: number | null;
  };
}

export interface GroupAttendanceResponse {
  group_id: string;
  session_date: string;
  recorded_dates: string[];
  roster: GroupAttendanceRosterItem[];
}

export interface StudentAttendanceResponse {
  summary: {
    present: number;
    late: number;
    excused: number;
    absent: number;
    total: number;
    attendance_rate_pct: number | null;
    avg_activity_score?: number | null;
    activity_total_points?: number;
  };
  records: Array<{
    id: string;
    group_id: string;
    group_name: string;
    session_date: string;
    status: AttendanceStatus;
    activity_score?: number | null;
    note: string | null;
  }>;
}

export const authApi = {
  login: async (email: string, password: string) => {
    const { data } = await apiClient.post<{
      access_token: string | null;
      refresh_token: string | null;
      must_change_password?: boolean;
      mfa_required?: boolean;
      mfa_token?: string | null;
      mfa_setup_required?: boolean;
    }>("/auth/login", {
      email,
      password,
    });
    return data;
  },
  mfaVerify: async (payload: { mfa_token: string; code?: string; backup_code?: string }) => {
    const { data } = await apiClient.post<{
      access_token: string;
      refresh_token: string;
      must_change_password?: boolean;
    }>("/auth/mfa/verify", payload);
    return data;
  },
  mfaSetup: async () => {
    const { data } = await apiClient.post<{
      otpauth_uri: string;
      qr_data_url: string;
      manual_key: string;
      issuer: string;
    }>("/auth/mfa/setup");
    return data;
  },
  mfaEnable: async (code: string, current_refresh_token?: string | null) => {
    const { data } = await apiClient.post<{
      mfa_enabled: boolean;
      backup_codes: string[];
    }>("/auth/mfa/enable", {
      code,
      ...(current_refresh_token ? { current_refresh_token } : {}),
    });
    return data;
  },
  mfaDisable: async (payload: { password: string; code: string }) => {
    const { data } = await apiClient.post<{ mfa_enabled: boolean }>("/auth/mfa/disable", payload);
    return data;
  },
  me: async () => {
    const { data } = await apiClient.get<AuthUser>("/auth/me");
    return data;
  },
  updatePreferences: async (preferred_language: "uz" | "ru" | "en") => {
    const { data } = await apiClient.patch<{ preferred_language: "uz" | "ru" | "en" }>(
      "/auth/me/preferences",
      { preferred_language }
    );
    return data;
  },
  changePassword: async (payload: {
    current_password: string;
    new_password: string;
    current_refresh_token?: string | null;
  }) => {
    const { data } = await apiClient.post<{ status: string; must_change_password: boolean }>(
      "/auth/change-password",
      payload
    );
    return data;
  },
  logout: async (refresh_token: string) => {
    await apiClient.post("/auth/logout", { refresh_token });
  },
};

export const adminApi = {
  listUsers: async (role?: UserRole) => {
    const { data } = await apiClient.get<AdminUserItem[]>("/admin/users", {
      params: role ? { role } : undefined,
    });
    return data;
  },
  createUser: async (payload: {
    email: string;
    password?: string;
    full_name: string;
    phone?: string;
    role: UserRole;
  }) => {
    const { data } = await apiClient.post<{
      id: string;
      email: string;
      role: UserRole;
      must_change_password: boolean;
      password_type: "custom" | "initial" | "random";
      random_password: string | null;
    }>("/admin/users", payload);
    return data;
  },
  resetUserPassword: async (userId: string) => {
    const { data } = await apiClient.post<{
      id: string;
      email: string;
      must_change_password: boolean;
      initial_password_expires_at: string;
      password_type: "initial" | "random";
      random_password: string | null;
    }>(`/admin/users/${userId}/reset-password`);
    return data;
  },
  resetUserMfa: async (userId: string) => {
    const { data } = await apiClient.post<{ id: string; email: string; mfa_enabled: boolean }>(
      `/admin/users/${userId}/reset-mfa`
    );
    return data;
  },
  toggleUserActive: async (userId: string, is_active: boolean) => {
    const { data } = await apiClient.patch(`/admin/users/${userId}`, { is_active });
    return data;
  },
  updateUser: async (userId: string, payload: { full_name?: string; is_active?: boolean }) => {
    const { data } = await apiClient.patch(`/admin/users/${userId}`, payload);
    return data;
  },
  updateTeacherPermissions: async (teacherId: string, payload: EffectiveFeatures) => {
    const { data } = await apiClient.put(`/admin/teachers/${teacherId}/permissions`, payload);
    return data;
  },
  listGroups: async () => {
    const { data } = await apiClient.get<AdminGroupItem[]>("/admin/groups");
    return data;
  },
  updateGroupFeatures: async (
    groupId: string,
    payload: {
      python_compiler_override: boolean | null;
      ielts_module_override: boolean | null;
      server_video_upload_override: boolean | null;
    }
  ) => {
    const { data } = await apiClient.patch(`/admin/groups/${groupId}/features`, payload);
    return data;
  },
  listGroupMembers: async (groupId: string) => {
    const { data } = await apiClient.get<GroupMembersResponse>(`/admin/groups/${groupId}/members`);
    return data;
  },
  removeTeacher: async (groupId: string, teacherId: string) => {
    await apiClient.delete(`/admin/groups/${groupId}/teachers/${teacherId}`);
  },
  unenrollStudent: async (groupId: string, studentId: string) => {
    await apiClient.delete(`/admin/groups/${groupId}/enrollments/${studentId}`);
  },
  createGroup: async (payload: {
    name: string;
    code: string;
    subject?: string;
    description?: string;
    monthly_fee?: number | null;
    course_module_id?: string | null;
    python_compiler_override?: boolean | null;
    ielts_module_override?: boolean | null;
    server_video_upload_override?: boolean | null;
  }) => {
    const { data } = await apiClient.post("/admin/groups", payload);
    return data;
  },
  updateGroupFee: async (groupId: string, monthly_fee: number | null) => {
    const { data } = await apiClient.patch<{ id: string; monthly_fee: number | null }>(
      `/admin/groups/${groupId}/fee`,
      { monthly_fee }
    );
    return data;
  },
  updateEnrollmentBilling: async (
    enrollmentId: string,
    payload: {
      custom_monthly_fee?: number | null;
      discount_percent?: number;
      billing_start_month?: string | null;
      billing_end_month?: string | null;
    }
  ) => {
    const { data } = await apiClient.patch<{
      enrollment_id: string;
      custom_monthly_fee: number | null;
      discount_percent: number;
      billing_start_month: string | null;
      billing_end_month: string | null;
    }>(`/admin/enrollments/${enrollmentId}/billing`, payload);
    return data;
  },
  updateGroupModule: async (groupId: string, course_module_id: string | null) => {
    const { data } = await apiClient.patch(`/admin/groups/${groupId}/module`, { course_module_id });
    return data;
  },
  assignTeacher: async (groupId: string, teacherId: string) => {
    const { data } = await apiClient.post(`/admin/groups/${groupId}/teachers/${teacherId}`);
    return data;
  },
  enrollStudent: async (groupId: string, studentId: string) => {
    const { data } = await apiClient.post(`/admin/groups/${groupId}/enrollments/${studentId}`);
    return data;
  },
};

export const lmsApi = {
  listMyGroups: async () => {
    const { data } = await apiClient.get<StudyGroup[]>("/groups");
    return data;
  },
  listAvailableLevels: async (groupId: string) => {
    const { data } = await apiClient.get<AvailableCourseLevelsDTO[]>(
      `/groups/${groupId}/available-levels`
    );
    return data;
  },
  updateGroupLevel: async (groupId: string, course_module_id: string | null) => {
    const { data } = await apiClient.patch<{
      group_id: string;
      course_module_id: string | null;
      module_title: string | null;
      module_level_code: string | null;
      module_order_index: number | null;
    }>(`/groups/${groupId}/level`, { course_module_id });
    return data;
  },
  updateLessonProgress: async (
    groupId: string,
    lessonId: string,
    payload: { is_completed?: boolean; is_unlocked?: boolean }
  ) => {
    const { data } = await apiClient.patch<{
      group_id: string;
      lesson_id: string;
      is_unlocked: boolean;
      is_completed: boolean;
    }>(`/groups/${groupId}/lessons/${lessonId}/progress`, payload);
    return data;
  },
  unlockLessonsUpTo: async (groupId: string, lesson_id: string, mark_completed = false) => {
    const { data } = await apiClient.post<{ group_id: string; unlocked_count: number }>(
      `/groups/${groupId}/lessons/unlock-up-to`,
      { lesson_id, mark_completed }
    );
    return data;
  },
  listReminders: async () => {
    const { data } = await apiClient.get<TeacherReminder[]>("/reminders");
    return data;
  },
  createReminder: async (payload: {
    title: string;
    notes?: string;
    group_id?: string | null;
    priority: "low" | "medium" | "high";
    due_at?: string | null;
  }) => {
    const { data } = await apiClient.post("/reminders", payload);
    return data;
  },
  updateReminder: async (id: string, payload: Partial<TeacherReminder>) => {
    const { data } = await apiClient.patch(`/reminders/${id}`, payload);
    return data;
  },
  deleteReminder: async (id: string) => {
    await apiClient.delete(`/reminders/${id}`);
  },
  listGroupLessons: async (groupId: string) => {
    const { data } = await apiClient.get<Lesson[]>(`/groups/${groupId}/lessons`);
    return data;
  },
  createLesson: async (groupId: string, payload: { title: string; description?: string; order_index?: number }) => {
    const { data } = await apiClient.post(`/groups/${groupId}/lessons`, payload);
    return data;
  },
  updateLesson: async (lessonId: string, payload: { title?: string; description?: string; is_published?: boolean }) => {
    const { data } = await apiClient.patch(`/lessons/${lessonId}`, payload);
    return data;
  },
  deleteLesson: async (lessonId: string) => {
    await apiClient.delete(`/lessons/${lessonId}`);
  },
  reorderLessons: async (groupId: string, lesson_ids: string[]) => {
    const { data } = await apiClient.patch(`/groups/${groupId}/lessons/reorder`, { lesson_ids });
    return data;
  },
  deleteMaterial: async (materialId: string) => {
    await apiClient.delete(`/materials/${materialId}`);
  },
  getMaterialAccessUrl: async (materialId: string) => {
    const { data } = await apiClient.post<{
      material_id: string;
      url: string;
      expires_in_seconds: number;
      filename: string;
      mime_type: string;
    }>(`/materials/${materialId}/access-url`);
    return data;
  },
  uploadMaterial: async (
    lessonId: string,
    file: File,
    title: string,
    onProgress?: (pct: number) => void,
    overrideGroupId?: string | null
  ) => {
    const form = new FormData();
    form.append("title", title);
    form.append("file", file);
    if (overrideGroupId) form.append("override_group_id", overrideGroupId);
    const { data } = await apiClient.post(`/lessons/${lessonId}/materials/upload`, form, {
      headers: { "Content-Type": "multipart/form-data" },
      onUploadProgress: (evt) => {
        if (onProgress && evt.total) {
          onProgress(Math.round((evt.loaded * 100) / evt.total));
        }
      },
    });
    return data;
  },
  addYouTubeMaterial: async (
    lessonId: string,
    payload: { title: string; youtube_url: string; override_group_id?: string | null }
  ) => {
    const { data } = await apiClient.post(`/lessons/${lessonId}/materials/youtube`, payload);
    return data;
  },
  customizeSharedLesson: async (
    groupId: string,
    sharedLessonId: string,
    payload: { is_hidden: boolean; custom_title?: string | null; custom_notes?: string | null }
  ) => {
    const { data } = await apiClient.put(
      `/groups/${groupId}/shared-lessons/${sharedLessonId}/customize`,
      payload
    );
    return data;
  },
  launchPresentation: async (materialId: string) => {
    const { data } = await apiClient.post<{
      material_id: string;
      title: string;
      render_url: string;
      expires_in_seconds: number;
      recommended_sandbox_attr: string;
    }>(`/presentations/${materialId}/launch`);
    return data;
  },
  listVideoQuestions: async (materialId: string) => {
    const { data } = await apiClient.get<VideoReminderQuestion[]>(`/materials/${materialId}/video-questions`);
    return data;
  },
  createVideoQuestion: async (materialId: string, payload: { question_text: string; timestamp_seconds: number | null }) => {
    const { data } = await apiClient.post<VideoReminderQuestion>(`/materials/${materialId}/video-questions`, payload);
    return data;
  },
  toggleVideoQuestionResolved: async (questionId: string, is_resolved: boolean) => {
    const { data } = await apiClient.patch(`/video-questions/${questionId}`, { is_resolved });
    return data;
  },
  deleteVideoQuestion: async (questionId: string) => {
    await apiClient.delete(`/video-questions/${questionId}`);
  },
  listAllStudentVideoQuestions: async () => {
    const { data } = await apiClient.get<StudentVideoQuestionOverview[]>("/student/video-questions");
    return data;
  },
  listGroupAssignments: async (groupId: string) => {
    const { data } = await apiClient.get<AssignmentSummary[]>(`/groups/${groupId}/assignments`);
    return data;
  },
  createAssignment: async (groupId: string, payload: Record<string, unknown>) => {
    const { data } = await apiClient.post(`/groups/${groupId}/assignments`, payload);
    return data;
  },
  updateAssignment: async (assignmentId: string, payload: Record<string, unknown>) => {
    const { data } = await apiClient.put(`/assignments/${assignmentId}`, payload);
    return data;
  },
  deleteAssignment: async (assignmentId: string) => {
    await apiClient.delete(`/assignments/${assignmentId}`);
  },
  getAssignment: async (assignmentId: string) => {
    const { data } = await apiClient.get<AssignmentDetail>(`/assignments/${assignmentId}`);
    return data;
  },
  getMySubmission: async (assignmentId: string) => {
    const { data } = await apiClient.get<StudentMySubmission | null>(`/assignments/${assignmentId}/my-submission`);
    return data;
  },
  submitFiles: async (assignmentId: string, files: File[]) => {
    const form = new FormData();
    files.forEach((f) => form.append("files", f));
    const { data } = await apiClient.post(`/assignments/${assignmentId}/submit/files`, form, {
      headers: { "Content-Type": "multipart/form-data" },
    });
    return data;
  },
  submitPython: async (
    assignmentId: string,
    payload: {
      source_code: string;
      stdout: string;
      stderr: string;
      exit_code: number;
      execution_runtime: "pyodide";
      execution_time_ms: number;
      test_results_json: Array<Record<string, unknown>>;
    }
  ) => {
    const { data } = await apiClient.post(`/assignments/${assignmentId}/submit/python`, payload);
    return data;
  },
  submitIelts: async (
    assignmentId: string,
    answers: Array<{ question_id: string; answer_json: Record<string, unknown> }>
  ) => {
    const { data } = await apiClient.post(`/assignments/${assignmentId}/submit/ielts`, { answers });
    return data;
  },
  listSubmissions: async (assignmentId: string) => {
    const { data } = await apiClient.get<SubmissionReviewItem[]>(`/assignments/${assignmentId}/submissions`);
    return data;
  },
  getAssignmentRoster: async (assignmentId: string) => {
    const { data } = await apiClient.get<AssignmentRosterResponse>(`/assignments/${assignmentId}/roster`);
    return data;
  },
  gradeSubmission: async (submissionId: string, payload: { score: number; teacher_feedback: string }) => {
    const { data } = await apiClient.patch(`/submissions/${submissionId}/grade`, payload);
    return data;
  },
  gradeStudentDirect: async (
    assignmentId: string,
    studentId: string,
    payload: { score: number; teacher_feedback?: string }
  ) => {
    const { data } = await apiClient.post(
      `/assignments/${assignmentId}/students/${studentId}/grade`,
      payload
    );
    return data;
  },
  autoGradeAssignment: async (
    assignmentId: string,
    payload: {
      mode: "objective" | "fixed_score";
      score?: number | null;
      grade_missing_zero?: boolean;
      overwrite_graded?: boolean;
      teacher_feedback?: string;
    }
  ) => {
    const { data } = await apiClient.post<{
      assignment_id: string;
      mode: string;
      graded_count: number;
      missing_zero_count: number;
    }>(`/assignments/${assignmentId}/auto-grade`, payload);
    return data;
  },
  addSubmissionComment: async (submissionId: string, body: string) => {
    const { data } = await apiClient.post(`/submissions/${submissionId}/comments`, { body });
    return data;
  },
  downloadSubmissionFile: async (fileId: string, filename: string) => {
    const { data } = await apiClient.get<Blob>(`/submission-files/${fileId}/content`, {
      responseType: "blob",
    });
    const url = URL.createObjectURL(data);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },
  listSchedule: async (groupId?: string) => {
    const { data } = await apiClient.get<ScheduleEntryItem[]>("/schedule", {
      params: groupId ? { group_id: groupId } : undefined,
    });
    return data;
  },
  createSchedule: async (payload: {
    group_id: string;
    day_of_week: number;
    start_time: string;
    end_time: string;
    room_or_link?: string;
    note?: string;
  }) => {
    const { data } = await apiClient.post("/schedule", payload);
    return data;
  },
  deleteSchedule: async (entryId: string) => {
    await apiClient.delete(`/schedule/${entryId}`);
  },
  getGroupAttendance: async (groupId: string, sessionDate?: string) => {
    const { data } = await apiClient.get<GroupAttendanceResponse>(`/groups/${groupId}/attendance`, {
      params: sessionDate ? { session_date: sessionDate } : undefined,
    });
    return data;
  },
  saveGroupAttendance: async (
    groupId: string,
    payload: {
      session_date: string;
      records: Array<{
        student_id: string;
        status: AttendanceStatus;
        activity_score?: number | null;
        note?: string;
      }>;
    }
  ) => {
    const { data } = await apiClient.put(`/groups/${groupId}/attendance`, payload);
    return data;
  },
  getMyAttendance: async () => {
    const { data } = await apiClient.get<StudentAttendanceResponse>("/student/attendance");
    return data;
  },
};

export const coursesApi = {
  listCourses: async () => {
    const { data } = await apiClient.get<CourseDTO[]>("/courses");
    return data;
  },
  getCourse: async (courseId: string) => {
    const { data } = await apiClient.get<CourseDetailDTO>(`/courses/${courseId}`);
    return data;
  },
  createCourse: async (payload: {
    title: string;
    code: string;
    description?: string;
    initial_modules?: string[];
  }) => {
    const { data } = await apiClient.post("/courses", payload);
    return data;
  },
  deleteCourse: async (courseId: string) => {
    await apiClient.delete(`/courses/${courseId}`);
  },
  addModule: async (courseId: string, payload: { title: string; level_code?: string }) => {
    const { data } = await apiClient.post(`/courses/${courseId}/modules`, payload);
    return data;
  },
  deleteModule: async (moduleId: string) => {
    await apiClient.delete(`/modules/${moduleId}`);
  },
  listModuleLessons: async (moduleId: string) => {
    const { data } = await apiClient.get<SharedModuleLessonDTO[]>(`/modules/${moduleId}/lessons`);
    return data;
  },
  createModuleLesson: async (moduleId: string, payload: { title: string; description?: string }) => {
    const { data } = await apiClient.post(`/modules/${moduleId}/lessons`, payload);
    return data;
  },
};

export const paymentsApi = {
  getSettings: async () => {
    const { data } = await apiClient.get<PaymentSettingsDTO>("/admin/payments/settings");
    return data;
  },
  updateSettings: async (
    payload: Omit<PaymentSettingsDTO, "last_synced_at" | "last_sync_summary" | "last_sync_error">
  ) => {
    const { data } = await apiClient.put("/admin/payments/settings", payload);
    return data;
  },
  getOverview: async (month?: string) => {
    const { data } = await apiClient.get<{ billing_month: string; items: PaymentOverviewItem[] }>(
      "/admin/payments/overview",
      { params: month ? { month } : undefined }
    );
    return data;
  },
  upsertRecord: async (payload: {
    student_id: string;
    group_id: string | null;
    billing_month: string;
    status: "paid" | "unpaid" | "partial" | "exempt";
    amount_paid?: number | null;
    notes?: string | null;
  }) => {
    const { data } = await apiClient.put("/admin/payments/record", payload);
    return data;
  },
  setAccessOverride: async (
    enrollmentId: string,
    access_override: "auto" | "force_unlock" | "force_lock"
  ) => {
    const { data } = await apiClient.patch(
      `/admin/payments/enrollments/${enrollmentId}/access-override`,
      { access_override }
    );
    return data;
  },
  syncGoogleSheet: async (payload: { sheet_url?: string; default_month?: string }) => {
    const { data } = await apiClient.post<Record<string, unknown>>(
      "/admin/payments/sync-google-sheet",
      payload
    );
    return data;
  },
  syncFullCrmSheet: async (payload: {
    sheet_url?: string;
    import_attendance?: boolean;
    import_payments?: boolean;
  }) => {
    const { data } = await apiClient.post<{
      status: string;
      counts: Record<string, number>;
      imported_credentials: ImportedCredentialItem[];
    }>("/admin/payments/sync-crm-sheet", payload);
    return data;
  },
  importCsv: async (file: File, defaultMonth?: string) => {
    const form = new FormData();
    form.append("file", file);
    const { data } = await apiClient.post<Record<string, unknown>>("/admin/payments/import-csv", form, {
      params: defaultMonth ? { default_month: defaultMonth } : undefined,
      headers: { "Content-Type": "multipart/form-data" },
    });
    return data;
  },
  listReceipts: async (reviewStatus?: "pending" | "approved" | "rejected") => {
    const { data } = await apiClient.get<PaymentReceiptItem[]>("/admin/payments/receipts", {
      params: reviewStatus ? { review_status: reviewStatus } : undefined,
    });
    return data;
  },
  reviewReceipt: async (
    receiptId: string,
    payload: { action: "approve" | "reject"; review_note?: string }
  ) => {
    const { data } = await apiClient.post(`/admin/payments/receipts/${receiptId}/review`, payload);
    return data;
  },
  fetchReceiptBlobUrl: async (receiptId: string) => {
    const { data } = await apiClient.get<Blob>(`/payments/receipts/${receiptId}/file`, {
      responseType: "blob",
    });
    return URL.createObjectURL(data);
  },
  getStudentPaymentInfo: async () => {
    const { data } = await apiClient.get<StudentPaymentInfoDTO>("/student/payment-info");
    return data;
  },
  submitStudentReceipt: async (formData: FormData) => {
    const { data } = await apiClient.post("/student/payment-receipts", formData, {
      headers: { "Content-Type": "multipart/form-data" },
    });
    return data;
  },
};

export type StudentRequestType =
  | "freeze"
  | "group_transfer"
  | "support_class"
  | "payment_extension"
  | "certificate"
  | "other";

export interface StudentRequestItem {
  id: string;
  student_id: string;
  student_name: string;
  student_email: string | null;
  group_id: string | null;
  group_name: string | null;
  request_type: StudentRequestType;
  status: "pending" | "approved" | "rejected";
  title: string;
  details: string;
  desired_date: string | null;
  extra_days: number | null;
  reviewed_by_name: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  created_at: string;
}

export interface AnnouncementItem {
  id: string;
  title: string;
  body: string;
  priority: "normal" | "important" | "urgent";
  target_scope: "all" | "students" | "teachers" | "group";
  target_group_id: string | null;
  target_group_name: string | null;
  created_by_id: string | null;
  created_by_name: string;
  created_at: string;
  is_read: boolean;
}

export interface GroupLeaderboardEntry {
  rank: number;
  student_id?: string;
  full_name: string;
  is_me: boolean;
  total_points: number;
  assignment_points?: number;
  activity_points?: number;
  avg_activity_score?: number | null;
  attendance_rate_pct?: number | null;
  assignments_completed?: number;
  assignments_total?: number;
}

export interface GroupLeaderboardResponse {
  group: { id: string; name: string; code: string; subject: string | null };
  total_students: number;
  my_rank: number | null;
  my_points: number | null;
  leaderboard: GroupLeaderboardEntry[];
}

export interface GroupGradebookResponse {
  group: { id: string; name: string; code: string; subject: string | null };
  assignments: Array<{
    id: string;
    title: string;
    assignment_type: AssignmentType;
    max_score: number;
  }>;
  max_possible_assignment_points: number;
  students: Array<{
    rank: number;
    student_id: string;
    full_name: string;
    email: string;
    assignment_points: number;
    activity_points: number;
    avg_activity_score: number | null;
    total_points: number;
    attendance_rate_pct: number | null;
    attended_sessions: number;
    total_sessions: number;
    consecutive_absences: number;
    assignments_completed: number;
    assignments_total: number;
    assignment_scores: Record<string, number | null>;
    pending_confirmations?: Record<
      string,
      { provisional_score: number; status: "pending_confirmation"; label: string }
    >;
    at_risk: boolean;
    risk_reasons: string[];
  }>;
}

export interface PerformanceOverviewResponse {
  generated_at: string;
  summary: {
    total_groups: number;
    total_enrollments: number;
    at_risk_count: number;
    avg_attendance_pct: number | null;
  };
  groups: Array<{
    group_id: string;
    group_name: string;
    group_code: string;
    subject: string | null;
    student_count: number;
    assignment_count: number;
    avg_attendance_pct: number | null;
    avg_points: number;
    at_risk_count: number;
  }>;
  at_risk_students: Array<{
    student_id: string;
    full_name: string;
    email: string;
    group_id: string;
    group_name: string;
    attendance_rate_pct: number | null;
    assignments_completed: number;
    assignments_total: number;
    risk_reasons: string[];
  }>;
  top_students: Array<{
    student_id: string;
    full_name: string;
    group_id: string;
    group_name: string;
    total_points: number;
    attendance_rate_pct: number | null;
  }>;
}

export interface AssignmentTemplateItem {
  id: string;
  title: string;
  subject: string | null;
  instructions: string | null;
  assignment_type: AssignmentType;
  max_score: number;
  is_shared: boolean;
  grading_mode: "manual" | "auto";
  created_by_id: string | null;
  created_by_name: string | null;
  created_at: string;
}

export const centerApi = {
  // Student Requests (Arizalar)
  listRequests: async (params?: { status?: string; request_type?: string }) => {
    const { data } = await apiClient.get<StudentRequestItem[]>("/requests", { params });
    return data;
  },
  createRequest: async (payload: {
    request_type: StudentRequestType;
    group_id?: string | null;
    title: string;
    details: string;
    desired_date?: string | null;
    extra_days?: number | null;
  }) => {
    const { data } = await apiClient.post("/requests", payload);
    return data;
  },
  reviewRequest: async (
    requestId: string,
    payload: { action: "approve" | "reject"; review_note?: string }
  ) => {
    const { data } = await apiClient.post<{
      id: string;
      status: string;
      review_note: string | null;
      auto_unlocked: boolean;
    }>(`/requests/${requestId}/review`, payload);
    return data;
  },

  // Leaderboard, Gradebook & Performance Analytics
  getGroupLeaderboard: async (groupId: string) => {
    const { data } = await apiClient.get<GroupLeaderboardResponse>(`/groups/${groupId}/leaderboard`);
    return data;
  },
  getGroupGradebook: async (groupId: string) => {
    const { data } = await apiClient.get<GroupGradebookResponse>(`/groups/${groupId}/gradebook`);
    return data;
  },
  getPerformanceOverview: async () => {
    const { data } = await apiClient.get<PerformanceOverviewResponse>("/analytics/performance");
    return data;
  },

  // Announcements (Bildirishnomalar)
  listAnnouncements: async () => {
    const { data } = await apiClient.get<{ unread_count: number; items: AnnouncementItem[] }>(
      "/announcements"
    );
    return data;
  },
  createAnnouncement: async (payload: {
    title: string;
    body: string;
    priority: "normal" | "important" | "urgent";
    target_scope: "all" | "students" | "teachers" | "group";
    target_group_id?: string | null;
  }) => {
    const { data } = await apiClient.post("/announcements", payload);
    return data;
  },
  markAnnouncementRead: async (id: string) => {
    await apiClient.post(`/announcements/${id}/read`);
  },
  markAllAnnouncementsRead: async () => {
    await apiClient.post("/announcements/read-all");
  },
  deleteAnnouncement: async (id: string) => {
    await apiClient.delete(`/announcements/${id}`);
  },

  // Assignment Templates (Topshiriqlar bazasi)
  listTemplates: async (params?: { assignment_type?: AssignmentType; subject?: string }) => {
    const { data } = await apiClient.get<AssignmentTemplateItem[]>("/assignment-templates", { params });
    return data;
  },
  saveAssignmentToBank: async (assignmentId: string, is_shared = true) => {
    const { data } = await apiClient.post(
      `/assignment-templates/from-assignment/${assignmentId}`,
      null,
      { params: { is_shared } }
    );
    return data;
  },
  assignTemplateToGroup: async (
    templateId: string,
    payload: { group_id: string; lesson_id?: string | null; due_at?: string | null; custom_title?: string | null }
  ) => {
    const { data } = await apiClient.post(`/assignment-templates/${templateId}/assign`, payload);
    return data;
  },
  deleteTemplate: async (templateId: string) => {
    await apiClient.delete(`/assignment-templates/${templateId}`);
  },
};

export interface AuditLogItem {
  id: string;
  created_at: string;
  actor_id: string | null;
  actor_name: string;
  actor_role: string;
  action: string;
  target_type: string;
  target_id: string | null;
  summary: string;
  changes: Record<string, { old?: unknown; new?: unknown } | unknown>;
  ip_address: string | null;
  user_agent: string | null;
  request_id: string | null;
}

export interface AuditLogListResponse {
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
  items: AuditLogItem[];
}

export interface AuditLogFilters {
  date_from?: string;
  date_to?: string;
  actor_id?: string;
  actor_search?: string;
  action?: string;
  target_type?: string;
  search?: string;
  page?: number;
  page_size?: number;
}

export const auditApi = {
  list: async (params: AuditLogFilters) => {
    const cleanParams = Object.fromEntries(
      Object.entries(params).filter(([, v]) => v !== undefined && v !== "")
    );
    const { data } = await apiClient.get<AuditLogListResponse>("/audit-logs", {
      params: cleanParams,
    });
    return data;
  },
  exportCsv: async (params: Omit<AuditLogFilters, "page" | "page_size">) => {
    const cleanParams = Object.fromEntries(
      Object.entries(params).filter(([, v]) => v !== undefined && v !== "")
    );
    const { data } = await apiClient.get<Blob>("/audit-logs/export", {
      params: cleanParams,
      responseType: "blob",
    });
    const url = URL.createObjectURL(data);
    const a = document.createElement("a");
    a.href = url;
    a.download = `audit_logs_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },
};

export interface DebtorItem {
  enrollment_id: string;
  student_id: string;
  student_name: string;
  phone: string | null;
  email: string;
  group_id: string;
  group_name: string;
  group_code: string;
  effective_monthly_fee: number;
  discount_percent: number;
  months_unpaid: number;
  unpaid_months: string[];
  total_expected: number;
  total_paid: number;
  total_debt: number;
  total_credit: number;
  last_payment_date: string | null;
}

export interface DebtorsResponse {
  currency: string;
  count: number;
  total_debt: number;
  items: DebtorItem[];
}

export interface FinanceMonthPoint {
  month: string;
  expected: number;
  collected: number;
  debt: number;
  credit: number;
  collection_rate_pct: number;
}

export interface FinanceGroupRow {
  group_id: string;
  group_name: string;
  group_code: string;
  monthly_fee: number | null;
  students: number;
  expected: number;
  collected: number;
  debt: number;
  credit: number;
  collection_rate_pct: number;
}

export interface FinanceTeacherRow {
  teacher_id: string;
  teacher_name: string;
  group_count: number;
  students: number;
  expected: number;
  collected: number;
  debt: number;
  collection_rate_pct: number;
}

export interface FinanceSummaryResponse {
  currency: string;
  from_month: string;
  to_month: string;
  current_month: FinanceMonthPoint;
  totals: {
    expected: number;
    collected: number;
    debt: number;
    credit: number;
    collection_rate_pct: number;
    active_students: number;
    debtors_count: number;
  };
  by_month: FinanceMonthPoint[];
  by_group: FinanceGroupRow[];
  by_teacher: FinanceTeacherRow[];
}

export interface StudentFinanceHistoryResponse {
  currency: string;
  student: {
    id: string;
    full_name: string;
    phone: string | null;
    email: string;
  };
  totals: {
    expected: number;
    paid: number;
    debt: number;
    credit: number;
  };
  enrollments: Array<{
    enrollment_id: string;
    group_id: string;
    group_name: string;
    status: string;
    effective_monthly_fee: number;
    discount_percent: number;
    billing_start_month: string | null;
    billing_end_month: string | null;
    total_expected: number;
    total_paid: number;
    total_debt: number;
    total_credit: number;
  }>;
  history: Array<{
    month: string;
    group_id: string;
    group_name: string;
    base_fee: number;
    discount_percent: number;
    expected: number;
    paid: number;
    debt: number;
    credit: number;
    payment_status: string | null;
    is_exempt: boolean;
    is_frozen: boolean;
    paid_at: string | null;
  }>;
}

export interface DebtorsFilters {
  group_id?: string;
  min_debt?: number;
  months_overdue?: number;
  search?: string;
}

export const financeApi = {
  getDebtors: async (params?: DebtorsFilters) => {
    const cleanParams = Object.fromEntries(
      Object.entries(params ?? {}).filter(([, v]) => v !== undefined && v !== "" && !Number.isNaN(v))
    );
    const { data } = await apiClient.get<DebtorsResponse>("/finance/debtors", {
      params: cleanParams,
    });
    return data;
  },
  getSummary: async (params?: { from?: string; to?: string }) => {
    const cleanParams = Object.fromEntries(
      Object.entries(params ?? {}).filter(([, v]) => v !== undefined && v !== "")
    );
    const { data } = await apiClient.get<FinanceSummaryResponse>("/finance/summary", {
      params: cleanParams,
    });
    return data;
  },
  getStudentHistory: async (studentId: string) => {
    const { data } = await apiClient.get<StudentFinanceHistoryResponse>(
      `/finance/student/${studentId}`
    );
    return data;
  },
  exportDebtors: async (format: "csv" | "xlsx", params?: DebtorsFilters) => {
    const cleanParams = Object.fromEntries(
      Object.entries({ format, ...(params ?? {}) }).filter(
        ([, v]) => v !== undefined && v !== "" && !Number.isNaN(v)
      )
    );
    const { data } = await apiClient.get<Blob>("/finance/debtors/export", {
      params: cleanParams,
      responseType: "blob",
    });
    const url = URL.createObjectURL(data);
    const a = document.createElement("a");
    a.href = url;
    a.download = `qarzdorlar_${new Date().toISOString().slice(0, 10)}.${format}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },
  exportSummary: async (format: "csv" | "xlsx", params?: { from?: string; to?: string }) => {
    const cleanParams = Object.fromEntries(
      Object.entries({ format, ...(params ?? {}) }).filter(([, v]) => v !== undefined && v !== "")
    );
    const { data } = await apiClient.get<Blob>("/finance/summary/export", {
      params: cleanParams,
      responseType: "blob",
    });
    const url = URL.createObjectURL(data);
    const a = document.createElement("a");
    a.href = url;
    a.download = `moliya_hisobot_${new Date().toISOString().slice(0, 10)}.${format}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },
};

export interface QuizQuestionOption {
  key: string;
  label: string;
}

export interface QuizQuestionItem {
  id: string;
  owner_id: string | null;
  subject: string;
  topic: string;
  difficulty: QuizDifficulty;
  question_type: QuizQuestionType;
  text: string;
  options_json: QuizQuestionOption[];
  correct_answer_json: Record<string, unknown>;
  points: number;
  explanation: string | null;
  is_shared: boolean;
  created_at: string;
}

export interface QuizSettingsDTO {
  selection_mode: "fixed" | "random";
  question_ids: string[];
  random_count: number | null;
  filter_subject: string | null;
  filter_topic: string | null;
  filter_difficulty: QuizDifficulty | null;
  shuffle_questions: boolean;
  shuffle_options: boolean;
  time_limit_minutes: number | null;
  max_attempts: number;
  pass_score_pct: number;
  show_correct_answers: "never" | "after_submit" | "after_due_date";
  score_policy?: "last" | "best" | "first";
}

export interface QuizAttemptQuestionDTO {
  index: number;
  question_id: string;
  question_type: QuizQuestionType;
  text: string;
  options: QuizQuestionOption[];
  points: number;
  student_answer: Record<string, unknown> | null;
  is_correct?: boolean;
  is_partial?: boolean;
  awarded_points?: number;
  correct_answer?: Record<string, unknown>;
  explanation?: string | null;
}

export interface QuizAttemptResponse {
  attempt_id: string;
  assignment_id: string;
  submission_id: string;
  attempt_number: number;
  status: "in_progress" | "graded";
  started_at: string;
  deadline_at: string | null;
  remaining_seconds: number | null;
  grace_period_seconds: number;
  submitted_at: string | null;
  auto_submitted: boolean;
  late_answers_ignored?: boolean;
  tab_switch_count: number;
  time_limit_minutes: number | null;
  pass_score_pct: number;
  show_correct_answers: "never" | "after_submit" | "after_due_date";
  answers_revealed: boolean;
  max_score: number;
  raw_score?: number;
  raw_max_score?: number;
  scaled_score?: number;
  percentage?: number;
  passed?: boolean;
  questions: QuizAttemptQuestionDTO[];
}

export interface QuizSummaryResponse {
  assignment_id: string;
  title: string;
  instructions: string | null;
  max_score: number;
  due_at: string | null;
  is_past_due: boolean;
  question_count: number;
  time_limit_minutes: number | null;
  max_attempts: number;
  attempts_used: number;
  attempts_remaining: number;
  pass_score_pct: number;
  show_correct_answers: "never" | "after_submit" | "after_due_date";
  open_attempt_id: string | null;
  open_attempt_remaining_seconds: number | null;
  attempts: Array<{
    attempt_id: string;
    attempt_number: number;
    status: "in_progress" | "graded";
    started_at: string;
    submitted_at: string | null;
    auto_submitted: boolean;
    raw_score: number;
    raw_max_score: number;
    scaled_score: number;
    percentage: number;
    passed: boolean;
    can_view_answers: boolean;
  }>;
}

export interface QuizQuestionStat {
  question_id: string;
  subject: string;
  topic: string;
  difficulty: QuizDifficulty;
  question_type: QuizQuestionType;
  text: string;
  options_json: QuizQuestionOption[];
  correct_answer_json: Record<string, unknown>;
  points: number;
  explanation: string | null;
  total_answered: number;
  correct_count: number;
  partial_count: number;
  correct_rate_pct: number;
  most_chosen_wrong_option: string | null;
  most_chosen_wrong_count: number;
}

export interface QuizResultsResponse {
  assignment: {
    id: string;
    group_id: string;
    title: string;
    max_score: number;
    due_at: string | null;
    settings: QuizSettingsDTO;
  };
  summary: {
    total_students: number;
    attempted_students: number;
    passed_students: number;
    average_pct: number;
    highest_pct: number;
    lowest_pct: number;
  };
  student_results: Array<{
    student_id: string;
    full_name: string;
    email: string;
    attempts_count: number;
    status: string;
    latest_attempt_id: string | null;
    latest_score: number | null;
    best_score: number | null;
    raw_score: number | null;
    raw_max_score: number | null;
    percentage: number | null;
    passed: boolean | null;
    auto_submitted: boolean;
    tab_switch_count: number;
    duration_seconds: number | null;
    submitted_at: string | null;
  }>;
  question_stats: QuizQuestionStat[];
}

export const quizApi = {
  listQuestions: async (params?: {
    subject?: string;
    topic?: string;
    difficulty?: string;
    question_type?: string;
    search?: string;
    mine_only?: boolean;
  }) => {
    const cleanParams = Object.fromEntries(
      Object.entries(params ?? {}).filter(([, v]) => v !== undefined && v !== "" && v !== false)
    );
    const { data } = await apiClient.get<QuizQuestionItem[]>("/quiz-questions", {
      params: cleanParams,
    });
    return data;
  },
  createQuestion: async (payload: {
    subject: string;
    topic: string;
    difficulty: QuizDifficulty;
    question_type: QuizQuestionType;
    text: string;
    options_json: QuizQuestionOption[];
    correct_answer_json: Record<string, unknown>;
    points: number;
    explanation?: string | null;
    is_shared: boolean;
  }) => {
    const { data } = await apiClient.post<QuizQuestionItem>("/quiz-questions", payload);
    return data;
  },
  updateQuestion: async (questionId: string, payload: Record<string, unknown>) => {
    const { data } = await apiClient.patch<QuizQuestionItem>(
      `/quiz-questions/${questionId}`,
      payload
    );
    return data;
  },
  deleteQuestion: async (questionId: string) => {
    await apiClient.delete(`/quiz-questions/${questionId}`);
  },
  downloadTemplate: async () => {
    const { data } = await apiClient.get<Blob>("/quiz-questions/template.xlsx", {
      responseType: "blob",
    });
    const url = URL.createObjectURL(data);
    const a = document.createElement("a");
    a.href = url;
    a.download = "savollar_shablon.xlsx";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },
  importXlsx: async (file: File) => {
    const form = new FormData();
    form.append("file", file);
    const { data } = await apiClient.post<{
      created: number;
      errors: Array<{ row: number; error: string }>;
    }>("/quiz-questions/import-xlsx", form, {
      headers: { "Content-Type": "multipart/form-data" },
    });
    return data;
  },
  exportXlsx: async (params?: { subject?: string; topic?: string; difficulty?: string }) => {
    const cleanParams = Object.fromEntries(
      Object.entries(params ?? {}).filter(([, v]) => v !== undefined && v !== "")
    );
    const { data } = await apiClient.get<Blob>("/quiz-questions/export-xlsx", {
      params: cleanParams,
      responseType: "blob",
    });
    const url = URL.createObjectURL(data);
    const a = document.createElement("a");
    a.href = url;
    a.download = `savollar_banki_${new Date().toISOString().slice(0, 10)}.xlsx`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },
  getSummary: async (assignmentId: string) => {
    const { data } = await apiClient.get<QuizSummaryResponse>(`/quizzes/${assignmentId}/summary`);
    return data;
  },
  startAttempt: async (assignmentId: string) => {
    const { data } = await apiClient.post<QuizAttemptResponse>(`/quizzes/${assignmentId}/start`);
    return data;
  },
  saveAnswers: async (
    attemptId: string,
    payload: { answers: Record<string, unknown>; tab_switch_count?: number }
  ) => {
    const { data } = await apiClient.put<{
      status: "in_progress" | "graded";
      auto_submitted: boolean;
      late_answers_ignored?: boolean;
      saved_at?: string;
      remaining_seconds?: number | null;
      attempt?: QuizAttemptResponse;
    }>(`/quiz-attempts/${attemptId}/answers`, payload);
    return data;
  },
  submitAttempt: async (
    attemptId: string,
    payload?: { answers?: Record<string, unknown>; tab_switch_count?: number }
  ) => {
    const { data } = await apiClient.post<QuizAttemptResponse>(
      `/quiz-attempts/${attemptId}/submit`,
      payload ?? {}
    );
    return data;
  },
  getAttempt: async (attemptId: string) => {
    const { data } = await apiClient.get<QuizAttemptResponse>(`/quiz-attempts/${attemptId}`);
    return data;
  },
  getResults: async (assignmentId: string) => {
    const { data } = await apiClient.get<QuizResultsResponse>(`/quizzes/${assignmentId}/results`);
    return data;
  },
  regrade: async (
    assignmentId: string,
    payload: {
      question_update?: {
        question_id: string;
        correct_answer_json?: Record<string, unknown>;
        points?: number;
        explanation?: string | null;
      };
      reason?: string;
    }
  ) => {
    const { data } = await apiClient.post<{
      assignment_id: string;
      regraded_attempts: number;
      changed_attempts: number;
      changes: Array<{
        attempt_id: string;
        student_id: string;
        old_score: number;
        new_score: number;
        old_pct: number;
        new_pct: number;
      }>;
    }>(`/quizzes/${assignmentId}/regrade`, payload);
    return data;
  },
  exportResultsXlsx: async (assignmentId: string) => {
    const { data } = await apiClient.get<Blob>(`/quizzes/${assignmentId}/results/export`, {
      responseType: "blob",
    });
    const url = URL.createObjectURL(data);
    const a = document.createElement("a");
    a.href = url;
    a.download = `test_natijalari_${new Date().toISOString().slice(0, 10)}.xlsx`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },
};
