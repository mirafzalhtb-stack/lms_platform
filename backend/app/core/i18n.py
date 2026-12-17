from __future__ import annotations

from fastapi import Request

SUPPORTED_LANGUAGES = ("uz", "ru", "en")
DEFAULT_LANGUAGE = "uz"


def normalize_language(raw: str | None) -> str:
    if not raw:
        return DEFAULT_LANGUAGE
    primary = raw.split(",")[0].strip().lower()
    if ";" in primary:
        primary = primary.split(";")[0].strip()
    if "-" in primary:
        primary = primary.split("-")[0].strip()
    if primary in SUPPORTED_LANGUAGES:
        return primary
    return DEFAULT_LANGUAGE


def get_request_language(request: Request | None) -> str:
    if request is None:
        return DEFAULT_LANGUAGE
    header = request.headers.get("Accept-Language") or request.headers.get("accept-language")
    return normalize_language(header)


def infer_error_code(status_code: int, message: str) -> str:
    low = (message or "").lower()

    if "boshlang'ich parol muddati tugagan" in low or "initial password" in low and "expired" in low:
        return "INITIAL_PASSWORD_EXPIRED"
    if "invalid email or password" in low or "invalid credentials" in low:
        return "INVALID_CREDENTIALS"
    if "mfa" in low and ("noto'g'ri" in low or "invalid" in low or "expired" in low):
        return "MFA_INVALID_CODE"
    if "mfa" in low and ("urinish" in low or "attempt" in low or "15" in low):
        return "MFA_RATE_LIMITED"
    if status_code == 429 or "too many" in low or "juda ko'p" in low or "rate limit" in low:
        return "RATE_LIMITED"
    if "maksimal urinishlar" in low or "max attempts" in low or "maximum number of attempts" in low:
        return "QUIZ_MAX_ATTEMPTS"
    if "test muddati tugagan" in low or "quiz" in low and "due" in low:
        return "QUIZ_PAST_DUE"
    if "vaqt tugadi" in low or "time is over" in low or "time limit" in low:
        return "QUIZ_TIME_OVER"
    if "attempt is already closed" in low:
        return "QUIZ_ALREADY_CLOSED"
    if "not published" in low:
        return "NOT_PUBLISHED"
    if "due date has passed" in low:
        return "ASSIGNMENT_PAST_DUE"
    if "account inactive" in low or "disabled" in low:
        return "ACCOUNT_DISABLED"
    if "to'lov" in low or "payment" in low and ("block" in low or "lock" in low):
        return "PAYMENT_BLOCKED"
    if "dars hali ochilmagan" in low or "lesson" in low and "lock" in low:
        return "LESSON_LOCKED"
    if "insufficient role" in low or "permission" in low:
        return "INSUFFICIENT_PERMISSIONS"
    if status_code == 401:
        return "UNAUTHORIZED"
    if status_code == 403:
        return "FORBIDDEN"
    if status_code == 404:
        return "NOT_FOUND"
    if status_code == 409:
        return "CONFLICT"
    if status_code == 413:
        return "PAYLOAD_TOO_LARGE"
    if status_code == 422:
        return "VALIDATION_ERROR"
    if status_code == 400:
        return "BAD_REQUEST"
    if status_code >= 500:
        return "INTERNAL_ERROR"
    return "API_ERROR"


# Localized export column headers (respecting Accept-Language)
DEBTORS_EXPORT_HEADERS: dict[str, list[str]] = {
    "uz": [
        "F.I.Sh",
        "Telefon",
        "Guruh",
        "Oylik to'lov (so'm)",
        "Chegirma %",
        "To'lanmagan oylar soni",
        "To'lanmagan oylar",
        "Jami qarz (so'm)",
        "Ortiqcha to'lov / Kredit (so'm)",
        "Oxirgi to'lov sanasi",
    ],
    "ru": [
        "Ф.И.О.",
        "Телефон",
        "Группа",
        "Ежемесячная оплата (сум)",
        "Скидка %",
        "Неоплаченных месяцев",
        "Неоплаченные месяцы",
        "Общий долг (сум)",
        "Переплата / Кредит (сум)",
        "Дата последнего платежа",
    ],
    "en": [
        "Full Name",
        "Phone",
        "Group",
        "Monthly Fee (so'm)",
        "Discount %",
        "Unpaid Months Count",
        "Unpaid Months",
        "Total Debt (so'm)",
        "Overpayment / Credit (so'm)",
        "Last Payment Date",
    ],
}

FINANCE_SUMMARY_MONTH_HEADERS: dict[str, list[str]] = {
    "uz": ["Oy", "Kutilayotgan (so'm)", "Yig'ilgan (so'm)", "Qarz (so'm)", "Kredit (so'm)", "Yig'im %"],
    "ru": ["Месяц", "Ожидается (сум)", "Собрано (сум)", "Долг (сум)", "Кредит (сум)", "Сбор %"],
    "en": ["Month", "Expected (so'm)", "Collected (so'm)", "Debt (so'm)", "Credit (so'm)", "Collection %"],
}

FINANCE_SUMMARY_GROUP_HEADERS: dict[str, list[str]] = {
    "uz": ["Guruh", "Kod", "Talabalar", "Kutilayotgan (so'm)", "Yig'ilgan (so'm)", "Qarz (so'm)", "Yig'im %"],
    "ru": ["Группа", "Код", "Студенты", "Ожидается (сум)", "Собрано (сум)", "Долг (сум)", "Сбор %"],
    "en": ["Group", "Code", "Students", "Expected (so'm)", "Collected (so'm)", "Debt (so'm)", "Collection %"],
}

FINANCE_SUMMARY_TEACHER_HEADERS: dict[str, list[str]] = {
    "uz": ["O'qituvchi", "Guruhlar", "Talabalar", "Kutilayotgan (so'm)", "Yig'ilgan (so'm)", "Qarz (so'm)", "Yig'im %"],
    "ru": ["Преподаватель", "Группы", "Студенты", "Ожидается (сум)", "Собрано (сум)", "Долг (сум)", "Сбор %"],
    "en": ["Teacher", "Groups", "Students", "Expected (so'm)", "Collected (so'm)", "Debt (so'm)", "Collection %"],
}

QUIZ_RESULTS_STUDENT_HEADERS: dict[str, list[str]] = {
    "uz": [
        "F.I.Sh", "Email", "Holat", "Urinishlar", "Oxirgi ball", "Eng yaxshi ball",
        "Foiz (%)", "O'tdi / O'tmadi", "Auto-submit", "Tab almashtirish", "Sarflangan vaqt (sek)", "Topshirilgan sana",
    ],
    "ru": [
        "Ф.И.О.", "Email", "Статус", "Попытки", "Последний балл", "Лучший балл",
        "Процент (%)", "Сдал / Не сдал", "Авто-отправка", "Переключения вкладок", "Время (сек)", "Дата сдачи",
    ],
    "en": [
        "Full Name", "Email", "Status", "Attempts", "Latest Score", "Best Score",
        "Percentage (%)", "Pass / Fail", "Auto-submitted", "Tab Switches", "Duration (sec)", "Submitted At",
    ],
}

QUIZ_RESULTS_QUESTION_HEADERS: dict[str, list[str]] = {
    "uz": ["#", "Savol matni", "Tur", "Qiyinlik", "Ball", "Jami javoblar", "To'g'ri", "Qisman", "To'g'ri %", "Eng ko'p xato javob", "Xato soni"],
    "ru": ["#", "Текст вопроса", "Тип", "Сложность", "Баллы", "Всего ответов", "Верно", "Частично", "Верно %", "Частый неверный ответ", "Кол-во ошибок"],
    "en": ["#", "Question Text", "Type", "Difficulty", "Points", "Total Answered", "Correct", "Partial", "Correct %", "Most Chosen Wrong Option", "Wrong Count"],
}
