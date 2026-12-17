from app.models.assignment import Assignment, IeltsQuestion, IeltsSection, PythonTaskConfig
from app.models.attendance import AttendanceRecord
from app.models.audit import AuditLog
from app.models.base import Base
from app.models.center import Announcement, AnnouncementRead, AssignmentTemplate, StudentRequest
from app.models.course import Course, CourseModule, GroupLessonCustomization, GroupLessonProgress
from app.models.group import GroupEnrollment, GroupTeacher, StudyGroup
from app.models.lesson import Lesson, LessonMaterial, MediaAsset, VideoReminderQuestion
from app.models.payment import PaymentSettings, PaymentSubmission, StudentPayment
from app.models.quiz import QuizAttempt, QuizQuestion
from app.models.reminder import TeacherReminder
from app.models.schedule import ScheduleEntry
from app.models.submission import IeltsAnswer, PythonSubmission, Submission, SubmissionComment, SubmissionFile
from app.models.user import (
    LoginAttempt,
    MfaBackupCode,
    MfaChallenge,
    RefreshToken,
    TeacherFeaturePermission,
    User,
)

__all__ = [
    "Base",
    "Course",
    "CourseModule",
    "GroupLessonCustomization",
    "GroupLessonProgress",
    "User",
    "TeacherFeaturePermission",
    "RefreshToken",
    "LoginAttempt",
    "StudyGroup",
    "GroupTeacher",
    "GroupEnrollment",
    "TeacherReminder",
    "ScheduleEntry",
    "AttendanceRecord",
    "StudentRequest",
    "Announcement",
    "AnnouncementRead",
    "AssignmentTemplate",
    "PaymentSettings",
    "PaymentSubmission",
    "StudentPayment",
    "MediaAsset",
    "Lesson",
    "LessonMaterial",
    "VideoReminderQuestion",
    "Assignment",
    "PythonTaskConfig",
    "IeltsSection",
    "IeltsQuestion",
    "Submission",
    "SubmissionFile",
    "PythonSubmission",
    "IeltsAnswer",
    "SubmissionComment",
    "QuizQuestion",
    "QuizAttempt",
]
