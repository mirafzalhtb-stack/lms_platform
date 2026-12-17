export type UserRole = "super_admin" | "admin" | "teacher" | "student";

export interface EffectiveFeatures {
  python_compiler_enabled: boolean;
  ielts_module_enabled: boolean;
  server_video_upload_enabled: boolean;
}

export interface AuthUser {
  id: string;
  email: string;
  full_name: string;
  phone?: string | null;
  role: UserRole;
  preferred_language?: "uz" | "ru" | "en";
  must_change_password: boolean;
  mfa_enabled?: boolean;
  mfa_required?: boolean;
  features: EffectiveFeatures | null;
}

export interface PaymentAccessState {
  is_blocked: boolean;
  billing_month: string;
  due_day: number;
  payment_status: "paid" | "unpaid" | "partial" | "exempt";
  access_override: "auto" | "force_unlock" | "force_lock";
  days_until_block: number | null;
  reason: string | null;
  is_in_grace_period?: boolean;
  grace_period_ends_at?: string | null;
}

export interface CourseLevelOption {
  id: string;
  title: string;
  level_code: string | null;
  order_index: number;
}

export interface StudyGroup {
  id: string;
  name: string;
  code: string;
  subject: string | null;
  description: string | null;
  course_id?: string | null;
  course_module_id?: string | null;
  course_title?: string | null;
  module_title?: string | null;
  module_level_code?: string | null;
  module_order_index?: number | null;
  course_modules?: CourseLevelOption[];
  effective_features: EffectiveFeatures;
  payment_access?: PaymentAccessState | null;
}

export type MaterialType =
  | "html_presentation"
  | "youtube_video"
  | "server_video"
  | "pdf"
  | "docx"
  | "image";

export interface LessonMaterial {
  id: string;
  title: string;
  description: string | null;
  material_type: MaterialType;
  youtube_video_id: string | null;
  duration_seconds: number | null;
  is_downloadable: boolean;
  is_group_addition?: boolean;
}

export interface Lesson {
  id: string;
  source?: "shared" | "custom";
  module_id?: string | null;
  module_title?: string | null;
  module_level_code?: string | null;
  module_order_index?: number | null;
  level_status?: "previous_level" | "current_level" | "future_level" | "custom";
  is_unlocked?: boolean;
  is_completed?: boolean;
  lock_reason?: string | null;
  title: string;
  original_title?: string;
  description: string | null;
  custom_notes?: string | null;
  is_hidden?: boolean;
  order_index: number;
  is_published: boolean;
  materials: LessonMaterial[];
}

export interface VideoReminderQuestion {
  id: string;
  timestamp_seconds: number | null;
  question_text: string;
  is_resolved: boolean;
}

export type AssignmentType = "file_upload" | "python" | "ielts" | "quiz";

export type QuizQuestionType =
  | "single_choice"
  | "multiple_choice"
  | "true_false"
  | "short_answer"
  | "numeric";

export type QuizDifficulty = "easy" | "medium" | "hard";

export type IeltsQuestionType =
  | "multiple_choice"
  | "true_false_not_given"
  | "yes_no_not_given"
  | "matching_headings"
  | "gap_fill"
  | "summary_completion"
  | "writing_task_1"
  | "writing_task_2";
