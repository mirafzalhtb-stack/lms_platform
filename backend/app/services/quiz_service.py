from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from typing import Any, Literal

from pydantic import BaseModel, Field

from app.core.sanitize import sanitize_text
from app.models.assignment import Assignment
from app.models.enums import QuizDifficulty, QuizQuestionType, SubmissionStatus
from app.models.quiz import QuizAttempt, QuizQuestion
from app.models.submission import Submission

GRACE_PERIOD_SECONDS = 30
ZERO = Decimal("0.00")

_APOSTROPHE_RE = re.compile(r"['`’‘ʻʼ´\"]+")
_MULTISPACE_RE = re.compile(r"\s+")


class QuizSettingsModel(BaseModel):
    selection_mode: Literal["fixed", "random"] = "fixed"
    question_ids: list[str] = Field(default_factory=list)
    random_count: int | None = Field(default=None, ge=1, le=200)
    filter_subject: str | None = None
    filter_topic: str | None = None
    filter_difficulty: Literal["easy", "medium", "hard"] | None = None
    shuffle_questions: bool = False
    shuffle_options: bool = False
    time_limit_minutes: int | None = Field(default=None, ge=1, le=480)
    max_attempts: int = Field(default=1, ge=1, le=20)
    pass_score_pct: int = Field(default=60, ge=0, le=100)
    show_correct_answers: Literal["never", "after_submit", "after_due_date"] = "after_due_date"
    score_policy: Literal["last", "best", "first"] = "best"


def parse_quiz_settings(assignment: Assignment) -> QuizSettingsModel:
    raw = (assignment.settings_json or {}).get("quiz") or {}
    if not isinstance(raw, dict):
        return QuizSettingsModel()
    return QuizSettingsModel.model_validate(raw)


def normalize_short_answer(text: Any) -> str:
    """Case-, whitespace-, and apostrophe-insensitive normalization for short answers."""
    if text is None:
        return ""
    s = unicodedata.normalize("NFKC", str(text))
    s = _APOSTROPHE_RE.sub("", s)
    s = _MULTISPACE_RE.sub(" ", s.strip()).lower()
    return s


def sanitize_options(options: list[dict[str, Any]] | None) -> list[dict[str, str]]:
    cleaned: list[dict[str, str]] = []
    seen: set[str] = set()
    for idx, item in enumerate(options or []):
        if not isinstance(item, dict):
            continue
        raw_key = str(item.get("key") or chr(65 + idx)).strip().upper()
        if not raw_key or raw_key in seen:
            continue
        raw_label = sanitize_text(str(item.get("label") or "")).strip()
        if not raw_label:
            continue
        seen.add(raw_key)
        cleaned.append({"key": raw_key, "label": raw_label})
    return cleaned


def sanitize_and_validate_question_payload(
    *,
    question_type: str,
    subject: str | None,
    topic: str | None,
    difficulty: str | None,
    text: str,
    options: list[dict[str, Any]] | None,
    correct_answer: dict[str, Any],
    points: Decimal,
    explanation: str | None,
) -> dict[str, Any]:
    qtype = QuizQuestionType(question_type).value
    diff = QuizDifficulty((difficulty or "medium").lower()).value
    clean_text = sanitize_text(text).strip()
    if not clean_text:
        raise ValueError("Question text cannot be empty")
    if points <= ZERO:
        raise ValueError("Question points must be positive")

    clean_subject = sanitize_text(subject or "General").strip() or "General"
    clean_topic = sanitize_text(topic or "").strip()
    clean_explanation = sanitize_text(explanation).strip() if explanation else None
    clean_options = sanitize_options(options)

    ans = dict(correct_answer or {})
    clean_correct: dict[str, Any]

    if qtype == QuizQuestionType.SINGLE_CHOICE.value:
        if len(clean_options) < 2:
            raise ValueError("single_choice requires at least 2 options")
        key = str(ans.get("key") or "").strip().upper()
        valid_keys = {o["key"] for o in clean_options}
        if key not in valid_keys:
            raise ValueError(f"Correct key '{key}' is not in options {sorted(valid_keys)}")
        clean_correct = {"key": key}

    elif qtype == QuizQuestionType.MULTIPLE_CHOICE.value:
        if len(clean_options) < 2:
            raise ValueError("multiple_choice requires at least 2 options")
        raw_keys = ans.get("keys") or []
        if isinstance(raw_keys, str):
            raw_keys = [k.strip() for k in raw_keys.split(",") if k.strip()]
        keys = sorted({str(k).strip().upper() for k in raw_keys if str(k).strip()})
        valid_keys = {o["key"] for o in clean_options}
        if not keys or not set(keys).issubset(valid_keys):
            raise ValueError("multiple_choice requires at least one valid correct key")
        clean_correct = {"keys": keys}

    elif qtype == QuizQuestionType.TRUE_FALSE.value:
        val = ans.get("value")
        if isinstance(val, str):
            low = val.strip().lower()
            if low in {"true", "1", "yes", "ha", "to'g'ri", "togri"}:
                val = True
            elif low in {"false", "0", "no", "yo'q", "yoq", "noto'g'ri", "notogri"}:
                val = False
        if not isinstance(val, bool):
            raise ValueError("true_false correct_answer requires boolean 'value'")
        clean_options = [
            {"key": "TRUE", "label": "To'g'ri (True)"},
            {"key": "FALSE", "label": "Noto'g'ri (False)"},
        ]
        clean_correct = {"value": val}

    elif qtype == QuizQuestionType.SHORT_ANSWER.value:
        raw_acc = ans.get("accepted")
        if isinstance(raw_acc, str):
            raw_acc = [s.strip() for s in raw_acc.split("|") if s.strip()]
        elif not isinstance(raw_acc, list):
            single = ans.get("value")
            raw_acc = [str(single)] if single is not None else []
        accepted = [sanitize_text(str(x)).strip() for x in raw_acc if sanitize_text(str(x)).strip()]
        if not accepted:
            raise ValueError("short_answer requires at least one accepted answer")
        clean_options = []
        clean_correct = {"accepted": accepted}

    elif qtype == QuizQuestionType.NUMERIC.value:
        raw_val = ans.get("value")
        if raw_val is None or str(raw_val).strip() == "":
            raise ValueError("numeric requires a numeric 'value'")
        try:
            num_val = float(str(raw_val).strip().replace(",", "."))
        except ValueError as exc:
            raise ValueError("numeric 'value' must be a valid number") from exc
        raw_tol = ans.get("tolerance", 0)
        try:
            tol_val = abs(float(str(raw_tol).strip().replace(",", "."))) if raw_tol not in (None, "") else 0.0
        except ValueError as exc:
            raise ValueError("numeric 'tolerance' must be a valid number") from exc
        clean_options = []
        clean_correct = {"value": num_val, "tolerance": tol_val}

    else:
        raise ValueError(f"Unsupported question type: {qtype}")

    return {
        "question_type": qtype,
        "subject": clean_subject[:120],
        "topic": clean_topic[:160],
        "difficulty": diff,
        "text": clean_text,
        "options_json": clean_options,
        "correct_answer_json": clean_correct,
        "points": Decimal(str(points)).quantize(Decimal("0.01")),
        "explanation": clean_explanation,
    }


def _coerce_bool(val: Any) -> bool | None:
    if isinstance(val, bool):
        return val
    if isinstance(val, str):
        low = val.strip().lower()
        if low in {"true", "1", "yes"}:
            return True
        if low in {"false", "0", "no"}:
            return False
    return None


@dataclass(frozen=True)
class QuestionGradeResult:
    question_id: str
    is_correct: bool
    is_partial: bool
    awarded_points: Decimal
    max_points: Decimal
    student_answer: Any
    chosen_key_for_stats: str | None


def grade_single_question(question: QuizQuestion, answer: Any) -> QuestionGradeResult:
    """
    Deterministic server-side grading for all 5 quiz question types:
      - single_choice: exact key match -> full points or 0
      - true_false: boolean match -> full points or 0
      - multiple_choice: partial credit = max(0, (correct_hits - wrong_hits) / len(C)) * points
                         is_correct is True only on exact match S == C
      - short_answer: normalized exact match against accepted list (case/space/apostrophe-insensitive)
      - numeric: abs(student_val - target) <= tolerance
    """
    max_pts = Decimal(str(question.points)).quantize(Decimal("0.01"))
    qtype = question.question_type
    correct = question.correct_answer_json or {}
    qid = str(question.id)

    if answer is None or answer == "" or answer == {} or answer == []:
        return QuestionGradeResult(qid, False, False, ZERO, max_pts, None, None)

    if qtype == QuizQuestionType.SINGLE_CHOICE.value:
        chosen = answer.get("key") if isinstance(answer, dict) else answer
        chosen_key = str(chosen).strip().upper() if chosen is not None else ""
        expected_key = str(correct.get("key") or "").strip().upper()
        ok = bool(chosen_key) and chosen_key == expected_key
        return QuestionGradeResult(
            qid, ok, False, max_pts if ok else ZERO, max_pts, {"key": chosen_key}, chosen_key or None
        )

    if qtype == QuizQuestionType.TRUE_FALSE.value:
        raw_val = answer.get("value") if isinstance(answer, dict) else answer
        student_bool = _coerce_bool(raw_val)
        expected_bool = _coerce_bool(correct.get("value"))
        ok = student_bool is not None and expected_bool is not None and student_bool is expected_bool
        stat_key = None if student_bool is None else ("TRUE" if student_bool else "FALSE")
        return QuestionGradeResult(
            qid, ok, False, max_pts if ok else ZERO, max_pts, {"value": student_bool}, stat_key
        )

    if qtype == QuizQuestionType.MULTIPLE_CHOICE.value:
        raw_keys = answer.get("keys") if isinstance(answer, dict) else answer
        if not isinstance(raw_keys, (list, tuple, set)):
            raw_keys = [raw_keys] if raw_keys else []
        selected = {str(k).strip().upper() for k in raw_keys if str(k).strip()}
        expected = {str(k).strip().upper() for k in (correct.get("keys") or []) if str(k).strip()}
        stat_key = ",".join(sorted(selected)) if selected else None

        if not selected or not expected:
            return QuestionGradeResult(qid, False, False, ZERO, max_pts, {"keys": sorted(selected)}, stat_key)

        if selected == expected:
            return QuestionGradeResult(qid, True, False, max_pts, max_pts, {"keys": sorted(selected)}, stat_key)

        correct_hits = len(selected & expected)
        wrong_hits = len(selected - expected)
        net = max(0, correct_hits - wrong_hits)
        fraction = Decimal(net) / Decimal(len(expected))
        awarded = (max_pts * fraction).quantize(Decimal("0.01"))
        is_partial = awarded > ZERO
        return QuestionGradeResult(
            qid, False, is_partial, awarded, max_pts, {"keys": sorted(selected)}, stat_key
        )

    if qtype == QuizQuestionType.SHORT_ANSWER.value:
        raw_text = answer.get("text") if isinstance(answer, dict) else answer
        if raw_text is None and isinstance(answer, dict):
            raw_text = answer.get("value")
        clean_raw = sanitize_text(str(raw_text or "")).strip()
        norm_student = normalize_short_answer(clean_raw)
        accepted_list = correct.get("accepted") or []
        norm_accepted = {normalize_short_answer(x) for x in accepted_list if normalize_short_answer(x)}
        ok = bool(norm_student) and norm_student in norm_accepted
        return QuestionGradeResult(
            qid, ok, False, max_pts if ok else ZERO, max_pts, {"text": clean_raw}, clean_raw or None
        )

    if qtype == QuizQuestionType.NUMERIC.value:
        raw_num = answer.get("value") if isinstance(answer, dict) else answer
        try:
            student_num = Decimal(str(raw_num).strip().replace(",", "."))
            target_num = Decimal(str(correct.get("value")))
            tol = abs(Decimal(str(correct.get("tolerance", 0))))
        except (InvalidOperation, ValueError, TypeError):
            return QuestionGradeResult(qid, False, False, ZERO, max_pts, {"value": raw_num}, str(raw_num))
        ok = abs(student_num - target_num) <= tol
        return QuestionGradeResult(
            qid, ok, False, max_pts if ok else ZERO, max_pts, {"value": float(student_num)}, str(student_num)
        )

    return QuestionGradeResult(qid, False, False, ZERO, max_pts, answer, None)


def get_hard_deadline(attempt: QuizAttempt) -> datetime | None:
    if attempt.deadline_at is None:
        return None
    dl = attempt.deadline_at
    if dl.tzinfo is None:
        dl = dl.replace(tzinfo=timezone.utc)
    return dl + timedelta(seconds=GRACE_PERIOD_SECONDS)


def is_attempt_expired(attempt: QuizAttempt, now: datetime | None = None) -> bool:
    hard = get_hard_deadline(attempt)
    if hard is None:
        return False
    cur = now or datetime.now(timezone.utc)
    return cur > hard


def can_reveal_correct_answers(
    assignment: Assignment,
    attempt: QuizAttempt,
    now: datetime | None = None,
    *,
    attempts_used: int | None = None,
) -> bool:
    """
    Strictly controls when students may see per-question grading (is_correct /
    is_partial / awarded_points) and correct answers / explanations:
      - Requires attempt.status == 'graded'
      - Requires show_correct_answers policy to allow it ('after_submit' or 'after_due_date' past due)
      - AND requires (attempts_used >= max_attempts OR due_at has passed) so students
        with remaining attempts cannot leak answers for subsequent attempts.
    """
    if attempt.status != "graded":
        return False
    settings = parse_quiz_settings(assignment)
    if settings.show_correct_answers == "never":
        return False

    cur = now or datetime.now(timezone.utc)
    due_passed = False
    if assignment.due_at is not None:
        due = assignment.due_at
        if due.tzinfo is None:
            due = due.replace(tzinfo=timezone.utc)
        due_passed = cur >= due

    if settings.show_correct_answers == "after_due_date":
        return due_passed

    # show_correct_answers == "after_submit":
    # Only reveal once all attempts are exhausted OR the due date has passed.
    effective_used = attempts_used if attempts_used is not None else attempt.attempt_number
    attempts_exhausted = effective_used >= settings.max_attempts
    return attempts_exhausted or due_passed


def select_score_by_policy(
    scores_in_attempt_order: list[Decimal | float],
    score_policy: str = "best",
) -> float | None:
    """Selects effective quiz score according to score_policy ('best' | 'last' | 'first')."""
    if not scores_in_attempt_order:
        return None
    floats = [float(s) for s in scores_in_attempt_order]
    if score_policy == "first":
        return floats[0]
    if score_policy == "last":
        return floats[-1]
    return max(floats)


def grade_attempt_against_questions(
    attempt: QuizAttempt,
    assignment: Assignment,
    questions_by_id: dict[str, QuizQuestion],
    submission: Submission | None,
    *,
    now: datetime | None = None,
    auto_submitted: bool = False,
    preserve_submitted_at: bool = False,
) -> dict[str, Any]:
    """
    Server-grades all questions in attempt.question_order_json using attempt.answers_json,
    updates attempt metrics and linked Submission (status=GRADED, score=scaled_score).
    Used on submit, auto-submit (timeout), and teacher regrade!
    """
    cur = now or datetime.now(timezone.utc)
    settings = parse_quiz_settings(assignment)
    answers_map = attempt.answers_json or {}

    raw_score = ZERO
    raw_max = ZERO
    details: list[dict[str, Any]] = []

    for entry in attempt.question_order_json or []:
        qid = str(entry.get("question_id"))
        q = questions_by_id.get(qid)
        if not q:
            continue
        res = grade_single_question(q, answers_map.get(qid))
        raw_score += res.awarded_points
        raw_max += res.max_points
        details.append({
            "question_id": qid,
            "is_correct": res.is_correct,
            "is_partial": res.is_partial,
            "awarded_points": float(res.awarded_points),
            "max_points": float(res.max_points),
            "student_answer": res.student_answer,
            "chosen_key_for_stats": res.chosen_key_for_stats,
        })

    if raw_max > ZERO:
        pct = ((raw_score / raw_max) * Decimal("100")).quantize(Decimal("0.01"))
        scaled = ((raw_score / raw_max) * assignment.max_score).quantize(Decimal("0.01"))
        scaled = min(assignment.max_score, max(ZERO, scaled))
    else:
        pct = ZERO
        scaled = ZERO

    passed = pct >= Decimal(str(settings.pass_score_pct))

    attempt.grading_details_json = details
    attempt.raw_score = raw_score
    attempt.raw_max_score = raw_max
    attempt.scaled_score = scaled
    attempt.percentage = pct
    attempt.passed = passed
    attempt.status = "graded"
    if auto_submitted:
        attempt.auto_submitted = True
    if not preserve_submitted_at or attempt.submitted_at is None:
        attempt.submitted_at = cur

    if submission is not None:
        submission.status = SubmissionStatus.GRADED
        submission.score = scaled
        if not preserve_submitted_at or submission.submitted_at is None:
            submission.submitted_at = attempt.submitted_at
        submission.graded_at = cur

    return {
        "raw_score": float(raw_score),
        "raw_max_score": float(raw_max),
        "scaled_score": float(scaled),
        "percentage": float(pct),
        "passed": passed,
        "details": details,
    }


def build_attempt_questions_payload(
    attempt: QuizAttempt,
    questions_by_id: dict[str, QuizQuestion],
    *,
    reveal_answers: bool,
) -> list[dict[str, Any]]:
    """
    Serializes the attempt's questions in exact frozen order and option order.
    NEVER includes correct_answer or explanation when reveal_answers is False.
    """
    detail_by_qid = {
        str(d.get("question_id")): d for d in (attempt.grading_details_json or []) if isinstance(d, dict)
    }
    answers_map = attempt.answers_json or {}
    out: list[dict[str, Any]] = []

    for idx, entry in enumerate(attempt.question_order_json or []):
        qid = str(entry.get("question_id"))
        q = questions_by_id.get(qid)
        if not q:
            continue

        opts = list(q.options_json or [])
        opt_order = entry.get("option_order")
        if opt_order and opts:
            by_key = {str(o.get("key")): o for o in opts if isinstance(o, dict)}
            ordered_opts = [by_key[k] for k in opt_order if k in by_key]
            # Append any newly added options if question was edited
            seen_keys = {str(o.get("key")) for o in ordered_opts}
            for o in opts:
                if str(o.get("key")) not in seen_keys:
                    ordered_opts.append(o)
            opts = ordered_opts

        item: dict[str, Any] = {
            "index": idx + 1,
            "question_id": qid,
            "question_type": q.question_type,
            "text": q.text,
            "options": opts,
            "points": float(q.points),
            "student_answer": answers_map.get(qid),
        }

        if reveal_answers:
            if attempt.status == "graded":
                d = detail_by_qid.get(qid)
                if d:
                    item["is_correct"] = d.get("is_correct")
                    item["is_partial"] = d.get("is_partial")
                    item["awarded_points"] = d.get("awarded_points")
            item["correct_answer"] = q.correct_answer_json
            item["explanation"] = q.explanation

        out.append(item)

    return out
