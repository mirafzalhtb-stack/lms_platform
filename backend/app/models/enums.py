import enum


class UserRole(str, enum.Enum):
    SUPER_ADMIN = "super_admin"
    ADMIN = "admin"
    TEACHER = "teacher"
    STUDENT = "student"


class EnrollmentStatus(str, enum.Enum):
    ACTIVE = "active"
    COMPLETED = "completed"
    DROPPED = "dropped"


class ReminderPriority(str, enum.Enum):
    LOW = "low"
    MEDIUM = "medium"
    HIGH = "high"


class StorageBackend(str, enum.Enum):
    LOCAL = "local"
    S3 = "s3"
    R2 = "r2"


class MaterialType(str, enum.Enum):
    HTML_PRESENTATION = "html_presentation"
    YOUTUBE_VIDEO = "youtube_video"
    SERVER_VIDEO = "server_video"
    PDF = "pdf"
    DOCX = "docx"
    IMAGE = "image"


class AssignmentType(str, enum.Enum):
    FILE_UPLOAD = "file_upload"
    PYTHON = "python"
    IELTS = "ielts"
    QUIZ = "quiz"


class QuizQuestionType(str, enum.Enum):
    SINGLE_CHOICE = "single_choice"
    MULTIPLE_CHOICE = "multiple_choice"
    TRUE_FALSE = "true_false"
    SHORT_ANSWER = "short_answer"
    NUMERIC = "numeric"


class QuizDifficulty(str, enum.Enum):
    EASY = "easy"
    MEDIUM = "medium"
    HARD = "hard"


class IeltsQuestionType(str, enum.Enum):
    MULTIPLE_CHOICE = "multiple_choice"
    TRUE_FALSE_NOT_GIVEN = "true_false_not_given"
    YES_NO_NOT_GIVEN = "yes_no_not_given"
    MATCHING_HEADINGS = "matching_headings"
    GAP_FILL = "gap_fill"
    SUMMARY_COMPLETION = "summary_completion"
    WRITING_TASK_1 = "writing_task_1"
    WRITING_TASK_2 = "writing_task_2"


class SubmissionStatus(str, enum.Enum):
    DRAFT = "draft"
    SUBMITTED = "submitted"
    GRADED = "graded"
    RETURNED = "returned"


class PythonRuntime(str, enum.Enum):
    PYODIDE = "pyodide"
    SANDBOX_API = "sandbox_api"


class PaymentStatus(str, enum.Enum):
    PAID = "paid"
    UNPAID = "unpaid"
    PARTIAL = "partial"
    EXEMPT = "exempt"


class PaymentSource(str, enum.Enum):
    MANUAL = "manual"
    GOOGLE_SHEETS = "google_sheets"
    RECEIPT = "receipt"
    WEBHOOK = "webhook"


class ReceiptReviewStatus(str, enum.Enum):
    PENDING = "pending"
    APPROVED = "approved"
    REJECTED = "rejected"


class AccessOverride(str, enum.Enum):
    AUTO = "auto"
    FORCE_UNLOCK = "force_unlock"
    FORCE_LOCK = "force_lock"


class AttendanceStatus(str, enum.Enum):
    PRESENT = "present"
    LATE = "late"
    EXCUSED = "excused"
    ABSENT = "absent"
