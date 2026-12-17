from __future__ import annotations

import asyncio
import io
import logging
import re
import uuid
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal, InvalidOperation
from typing import Any

import httpx
from openpyxl import load_workbook
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import AsyncSessionLocal
from app.core.sanitize import sanitize_text
from app.core.security import INITIAL_PASSWORD_VALIDITY_DAYS, build_initial_password, hash_password

logger = logging.getLogger("lms.crm_sync")
crm_sync_lock = asyncio.Lock()
from app.models.attendance import AttendanceRecord
from app.models.course import Course, CourseModule
from app.models.enums import (
    AttendanceStatus,
    EnrollmentStatus,
    PaymentSource,
    PaymentStatus,
    UserRole,
)
from app.models.group import GroupEnrollment, GroupTeacher, StudyGroup
from app.models.payment import StudentPayment
from app.models.schedule import ScheduleEntry
from app.models.user import TeacherFeaturePermission, User
from app.services.payment_service import SHEET_ID_RE, get_or_create_payment_settings

DAY_MAP = {
    "du": 0, "dush": 0, "dushanba": 0, "mon": 0,
    "se": 1, "sesh": 1, "seshanba": 1, "tue": 1,
    "ch": 2, "chor": 2, "chorshanba": 2, "wed": 2,
    "pa": 3, "pay": 3, "payshanba": 3, "thu": 3,
    "ju": 4, "jum": 4, "juma": 4, "fri": 4,
    "sh": 5, "shan": 5, "shanba": 5, "sat": 5,
    "ya": 6, "yak": 6, "yakshanba": 6, "sun": 6,
}


def _is_deleted(row: dict[str, Any]) -> bool:
    raw = str(row.get("O'chirilgan") or row.get("Oʻchirilgan") or "").strip().lower()
    return raw in {"ha", "yes", "true", "1"}


def _parse_uuid(raw: Any) -> uuid.UUID | None:
    if not raw:
        return None
    try:
        return uuid.UUID(str(raw).strip())
    except ValueError:
        return None


def _parse_time(raw: Any) -> time | None:
    if isinstance(raw, time):
        return raw
    if isinstance(raw, datetime):
        return raw.time()
    s = str(raw or "").strip()
    m = re.match(r"^(\d{1,2}):(\d{2})", s)
    if not m:
        return None
    h, mn = int(m.group(1)), int(m.group(2))
    if 0 <= h <= 23 and 0 <= mn <= 59:
        return time(h, mn)
    return None


def _parse_date(raw: Any, fallback_key: str = "") -> date | None:
    if isinstance(raw, datetime):
        return raw.date()
    if isinstance(raw, date):
        return raw
    if isinstance(raw, (int, float)) and raw > 20000:
        return date(1899, 12, 30) + timedelta(days=int(raw))
    s = str(raw or "").strip()
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})", s)
    if m:
        return date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
    m2 = re.match(r"^(\d{2})\.(\d{2})\.(\d{4})", s)
    if m2:
        return date(int(m2.group(3)), int(m2.group(2)), int(m2.group(1)))
    m3 = re.search(r"(\d{4}-\d{2}-\d{2})$", fallback_key)
    if m3:
        return date.fromisoformat(m3.group(1))
    return None


def _parse_decimal(raw: Any) -> Decimal | None:
    if raw is None or raw == "":
        return None
    cleaned = re.sub(r"[^\d.,-]", "", str(raw)).replace(",", ".")
    if not cleaned:
        return None
    try:
        return Decimal(cleaned)
    except InvalidOperation:
        return None


def _parse_attendance_status(raw: Any) -> AttendanceStatus:
    s = str(raw or "").strip().lower()
    if s in {"keldi", "present", "bor", "+", "1"}:
        return AttendanceStatus.PRESENT
    if s in {"kechikdi", "late"}:
        return AttendanceStatus.LATE
    if s in {"sababli", "excused"}:
        return AttendanceStatus.EXCUSED
    return AttendanceStatus.ABSENT


def _slug(text: str, max_len: int = 18) -> str:
    s = re.sub(r"[^a-zA-Z0-9]+", "", text or "").lower()
    return (s or "item")[:max_len]


def _make_unique_email(
    prefix: str,
    raw_login: str | None,
    phone: Any,
    uid: uuid.UUID,
    taken: set[str],
) -> str:
    candidates: list[str] = []
    if raw_login:
        clean_login = re.sub(r"[^a-zA-Z0-9._-]+", "", raw_login.strip().lower())
        if clean_login:
            candidates.append(f"{clean_login}@lms.com")
    digits = re.sub(r"\D", "", str(phone or ""))
    if len(digits) >= 7:
        candidates.append(f"{prefix}.{digits[-9:]}@lms.com")
    candidates.append(f"{prefix}.{str(uid)[:8]}@lms.com")

    for c in candidates:
        if c not in taken:
            taken.add(c)
            return c
    fallback = f"{prefix}.{uid.hex[:10]}@lms.com"
    taken.add(fallback)
    return fallback


def _read_sheet_rows(wb, sheet_name: str) -> list[dict[str, Any]]:
    if sheet_name not in wb.sheetnames:
        return []
    ws = wb[sheet_name]
    rows_iter = ws.iter_rows(values_only=True)
    header_row = next(rows_iter, None)
    if not header_row:
        return []
    headers = [str(h).strip() if h is not None else "" for h in header_row]
    result: list[dict[str, Any]] = []
    for values in rows_iter:
        if not any(v is not None and str(v).strip() != "" for v in values):
            continue
        row = {headers[i]: values[i] for i in range(min(len(headers), len(values))) if headers[i]}
        result.append(row)
    return result


async def fetch_google_sheet_xlsx(sheet_url: str) -> bytes:
    match = SHEET_ID_RE.search(sheet_url.strip())
    if not match:
        raise ValueError("Noto'g'ri Google Sheets URL. https://docs.google.com/spreadsheets/d/<ID>/... kutilgan.")
    sheet_id = match.group(1)
    xlsx_url = f"https://docs.google.com/spreadsheets/d/{sheet_id}/export?format=xlsx"
    async with httpx.AsyncClient(follow_redirects=True, timeout=45.0) as client:
        resp = await client.get(xlsx_url)
        if resp.status_code != 200:
            raise ValueError(
                f"Google Sheets yuklab bo'lmadi (HTTP {resp.status_code}). "
                "Jadval 'Anyone with the link -> Viewer' ekanligini tekshiring."
            )
        if not resp.content.startswith(b"PK\x03\x04"):
            raise ValueError("Google Sheets XLSX o'rniga HTML qaytardi — jadval ulashish ruxsatini tekshiring.")
        return resp.content


async def import_full_crm_workbook(
    db: AsyncSession,
    xlsx_bytes: bytes,
    *,
    admin_id: uuid.UUID | None = None,
    import_attendance: bool = True,
    import_payments: bool = True,
) -> dict[str, Any]:
    """
    Idempotently imports multi-tab CRM Google Sheet workbook:
      Fanlar -> Courses
      Levellar -> CourseModules
      Oqituvchilar (+ Foydalanuvchilar logins) -> Teachers
      Oquvchilar -> Students
      Guruhlar -> StudyGroups + GroupTeachers + ScheduleEntries (Raspisaniya)
      GuruhOquvchi -> GroupEnrollments
      Davomat -> AttendanceRecords
      Tolovlar -> StudentPayments
    """
    wb = load_workbook(io.BytesIO(xlsx_bytes), read_only=True, data_only=True)

    counts = {
        "courses": 0,
        "modules": 0,
        "teachers": 0,
        "students": 0,
        "groups": 0,
        "schedules": 0,
        "enrollments": 0,
        "attendance": 0,
        "payments": 0,
    }

    # Preload existing emails & codes to avoid collisions
    existing_users = (await db.scalars(select(User))).all()
    user_by_id = {u.id: u for u in existing_users}
    taken_emails = {u.email.lower() for u in existing_users}

    existing_courses = (await db.scalars(select(Course))).all()
    course_by_id = {c.id: c for c in existing_courses}
    taken_course_codes = {c.code.upper() for c in existing_courses}

    existing_modules = (await db.scalars(select(CourseModule))).all()
    module_by_id = {m.id: m for m in existing_modules}

    existing_groups = (await db.scalars(select(StudyGroup))).all()
    group_by_id = {g.id: g for g in existing_groups}
    taken_group_codes = {g.code.upper() for g in existing_groups}

    # 1. Fanlar -> Courses
    english_course_id: uuid.UUID | None = None
    it_course_ids: set[uuid.UUID] = set()
    english_course_ids: set[uuid.UUID] = set()

    for row in _read_sheet_rows(wb, "Fanlar"):
        if _is_deleted(row):
            continue
        cid = _parse_uuid(row.get("kalit"))
        title = sanitize_text(str(row.get("Fan") or ""), max_length=200)
        if not cid or not title:
            continue

        low = title.lower()
        if "ingliz" in low or "english" in low or "ielts" in low:
            english_course_ids.add(cid)
            if english_course_id is None:
                english_course_id = cid
        if "it" == low or "dastur" in low or "python" in low or "kompyuter" in low:
            it_course_ids.add(cid)

        course = course_by_id.get(cid)
        if not course:
            base_code = _slug(title, 6).upper()
            code = base_code
            n = 1
            while code in taken_course_codes:
                code = f"{base_code}{n}"
                n += 1
            taken_course_codes.add(code)
            course = Course(
                id=cid,
                title=title,
                code=code,
                description=sanitize_text(str(row.get("Izoh") or ""), max_length=500),
                created_by_id=admin_id,
            )
            db.add(course)
            course_by_id[cid] = course
        else:
            course.title = title
        counts["courses"] += 1

    await db.flush()

    # 2. Levellar -> CourseModules (attached to English course by default, plus on-demand per Fan+Level)
    level_defs: dict[uuid.UUID, tuple[str, int]] = {}
    for row in _read_sheet_rows(wb, "Levellar"):
        if _is_deleted(row):
            continue
        lid = _parse_uuid(row.get("kalit"))
        lvl_name = sanitize_text(str(row.get("Level") or ""), max_length=180)
        if not lid or not lvl_name:
            continue
        order_idx = int(float(row.get("Tartib") or 0))
        level_defs[lid] = (lvl_name, order_idx)

        if english_course_id:
            mod = module_by_id.get(lid)
            if not mod:
                mod = CourseModule(
                    id=lid,
                    course_id=english_course_id,
                    title=lvl_name,
                    level_code=f"L{order_idx or 1}",
                    order_index=order_idx,
                )
                db.add(mod)
                module_by_id[lid] = mod
            else:
                mod.title = lvl_name
                mod.order_index = order_idx
            counts["modules"] += 1

    await db.flush()

    # Optional login lookup from Foydalanuvchilar tab
    teacher_logins: dict[uuid.UUID, str] = {}
    for row in _read_sheet_rows(wb, "Foydalanuvchilar"):
        if _is_deleted(row):
            continue
        tid = _parse_uuid(row.get("oqituvchiId"))
        login_val = str(row.get("Login") or "").strip()
        if tid and login_val:
            teacher_logins[tid] = login_val

    now_utc = datetime.now(timezone.utc)
    initial_expiry = now_utc + timedelta(days=INITIAL_PASSWORD_VALIDITY_DAYS)
    imported_credentials: list[dict[str, Any]] = []

    # 3. Oqituvchilar -> Teachers (including soft-delete deactivation)
    for row in _read_sheet_rows(wb, "Oqituvchilar"):
        tid = _parse_uuid(row.get("kalit"))
        if _is_deleted(row):
            if tid and tid in user_by_id:
                user_by_id[tid].is_active = False
            continue
        name = sanitize_text(str(row.get("F.I.Sh") or ""), max_length=150)
        if not tid or not name:
            continue
        phone_str = sanitize_text(str(row.get("Telefon") or ""), max_length=40)
        is_active = str(row.get("Holat") or "faol").strip().lower() == "faol"
        user = user_by_id.get(tid)
        if not user:
            email = _make_unique_email("teacher", teacher_logins.get(tid), phone_str, tid, taken_emails)
            initial_pwd, is_random = build_initial_password(name, phone_str)
            user = User(
                id=tid,
                email=email,
                password_hash=hash_password(initial_pwd),
                full_name=name,
                phone=phone_str,
                role=UserRole.TEACHER,
                is_active=is_active,
                must_change_password=True,
                initial_password_expires_at=initial_expiry,
                created_by_id=admin_id,
            )
            db.add(user)
            user_by_id[tid] = user
            db.add(TeacherFeaturePermission(teacher_id=tid, updated_by_id=admin_id))
            imported_credentials.append({
                "full_name": name,
                "login": email,
                "role": UserRole.TEACHER.value,
                "password_type": "random" if is_random else "initial",
                "random_password": initial_pwd if is_random else None,
            })
        else:
            # Never overwrite passwords of existing users
            user.full_name = name
            user.is_active = is_active
            if phone_str:
                user.phone = phone_str
        counts["teachers"] += 1

    # 4. Oquvchilar -> Students (including soft-delete deactivation)
    for row in _read_sheet_rows(wb, "Oquvchilar"):
        sid = _parse_uuid(row.get("kalit"))
        if _is_deleted(row):
            if sid and sid in user_by_id:
                user_by_id[sid].is_active = False
            continue
        name = sanitize_text(str(row.get("F.I.Sh") or ""), max_length=150)
        if not sid or not name:
            continue
        phone_str = sanitize_text(str(row.get("Telefon") or ""), max_length=40)
        is_active = str(row.get("Holat") or "faol").strip().lower() == "faol"
        user = user_by_id.get(sid)
        if not user:
            email = _make_unique_email("student", None, phone_str, sid, taken_emails)
            initial_pwd, is_random = build_initial_password(name, phone_str)
            user = User(
                id=sid,
                email=email,
                password_hash=hash_password(initial_pwd),
                full_name=name,
                phone=phone_str,
                role=UserRole.STUDENT,
                is_active=is_active,
                must_change_password=True,
                initial_password_expires_at=initial_expiry,
                created_by_id=admin_id,
            )
            db.add(user)
            user_by_id[sid] = user
            imported_credentials.append({
                "full_name": name,
                "login": email,
                "role": UserRole.STUDENT.value,
                "password_type": "random" if is_random else "initial",
                "random_password": initial_pwd if is_random else None,
            })
        else:
            # Never overwrite passwords of existing users
            user.full_name = name
            user.is_active = is_active
            if phone_str:
                user.phone = phone_str
        counts["students"] += 1

    await db.flush()

    # 5. Guruhlar -> StudyGroups + GroupTeachers + ScheduleEntries
    existing_gt = {
        (gt.group_id, gt.teacher_id)
        for gt in (await db.scalars(select(GroupTeacher))).all()
    }
    teachers_needing_ielts: set[uuid.UUID] = set()
    teachers_needing_python: set[uuid.UUID] = set()

    for row in _read_sheet_rows(wb, "Guruhlar"):
        gid = _parse_uuid(row.get("kalit"))
        if _is_deleted(row):
            if gid and gid in group_by_id:
                group_by_id[gid].is_archived = True
                await db.execute(delete(ScheduleEntry).where(ScheduleEntry.group_id == gid))
            continue
        gname = sanitize_text(str(row.get("Guruh") or ""), max_length=180)
        if not gid or not gname:
            continue

        fan_id = _parse_uuid(row.get("fanId"))
        level_id = _parse_uuid(row.get("levelId"))
        teacher_id = _parse_uuid(row.get("oqituvchiId"))
        fan_name = sanitize_text(str(row.get("Fan") or ""), max_length=120)
        holat = str(row.get("Holat") or "faol").strip().lower()
        is_archived = holat != "faol"

        # Optional monthly fee column (Narx / Oylik narx / Oylik to'lov / Fee / Price / Summa)
        parsed_monthly_fee: Decimal | None = None
        for col_name, col_val in row.items():
            low_col = col_name.strip().lower()
            if low_col in {
                "narx",
                "narxi",
                "oylik narx",
                "oylik to'lov",
                "oylik tolov",
                "to'lov",
                "tolov",
                "fee",
                "price",
                "monthly_fee",
                "monthly fee",
                "summa",
            }:
                candidate = _parse_decimal(col_val)
                if candidate is not None and candidate >= Decimal("0"):
                    parsed_monthly_fee = candidate.quantize(Decimal("0.01"))
                    break

        # Resolve CourseModule for (fan_id, level_id)
        resolved_module_id: uuid.UUID | None = None
        if level_id and level_id in level_defs:
            if fan_id and fan_id in course_by_id and fan_id != english_course_id:
                derived_mod_id = uuid.uuid5(fan_id, str(level_id))
                if derived_mod_id not in module_by_id:
                    lvl_title, lvl_order = level_defs[level_id]
                    mod = CourseModule(
                        id=derived_mod_id,
                        course_id=fan_id,
                        title=lvl_title,
                        level_code=f"L{lvl_order or 1}",
                        order_index=lvl_order,
                    )
                    db.add(mod)
                    module_by_id[derived_mod_id] = mod
                    counts["modules"] += 1
                resolved_module_id = derived_mod_id
            elif level_id in module_by_id:
                resolved_module_id = level_id

        grp = group_by_id.get(gid)
        if not grp:
            base_code = _slug(gname, 14).upper()
            code = base_code
            n = 1
            while code in taken_group_codes:
                code = f"{base_code[:10]}-{n}"
                n += 1
            taken_group_codes.add(code)
            grp = StudyGroup(
                id=gid,
                name=gname,
                code=code,
                subject=fan_name,
                monthly_fee=parsed_monthly_fee,
                is_archived=is_archived,
                course_module_id=resolved_module_id,
                created_by_id=admin_id,
            )
            db.add(grp)
            group_by_id[gid] = grp
        else:
            grp.name = gname
            grp.subject = fan_name
            grp.is_archived = is_archived
            if parsed_monthly_fee is not None:
                grp.monthly_fee = parsed_monthly_fee
            if resolved_module_id:
                grp.course_module_id = resolved_module_id
        counts["groups"] += 1

        if teacher_id and teacher_id in user_by_id:
            if (gid, teacher_id) not in existing_gt:
                db.add(GroupTeacher(group_id=gid, teacher_id=teacher_id, is_primary=True))
                existing_gt.add((gid, teacher_id))
            if fan_id in english_course_ids:
                teachers_needing_ielts.add(teacher_id)
            if fan_id in it_course_ids:
                teachers_needing_python.add(teacher_id)

        # Schedule (Raspisaniya) from Dars kunlari, Boshlanish, Tugash, Xona
        start_t = _parse_time(row.get("Boshlanish"))
        end_t = _parse_time(row.get("Tugash"))
        days_raw = str(row.get("Dars kunlari") or "")
        room = sanitize_text(str(row.get("Xona") or ""), max_length=200)
        if start_t and end_t and end_t > start_t and days_raw.strip() and not is_archived:
            day_nums: list[int] = []
            for tok in re.split(r"[,;/\s]+", days_raw.strip().lower()):
                if tok in DAY_MAP and DAY_MAP[tok] not in day_nums:
                    day_nums.append(DAY_MAP[tok])
            if day_nums:
                await db.execute(delete(ScheduleEntry).where(ScheduleEntry.group_id == gid))
                for d_idx in day_nums:
                    db.add(
                        ScheduleEntry(
                            group_id=gid,
                            teacher_id=teacher_id if teacher_id in user_by_id else None,
                            day_of_week=d_idx,
                            start_time=start_t,
                            end_time=end_t,
                            room_or_link=room,
                        )
                    )
                    counts["schedules"] += 1

    await db.flush()

    # Auto-enable relevant modules for IT / English teachers
    for tid in teachers_needing_ielts | teachers_needing_python:
        perms = await db.get(TeacherFeaturePermission, tid)
        if not perms:
            perms = TeacherFeaturePermission(teacher_id=tid, updated_by_id=admin_id)
            db.add(perms)
        if tid in teachers_needing_ielts:
            perms.ielts_module_enabled = True
        if tid in teachers_needing_python:
            perms.python_compiler_enabled = True

    # 6. GuruhOquvchi -> GroupEnrollments
    existing_enrollments = {
        (e.group_id, e.student_id): e
        for e in (await db.scalars(select(GroupEnrollment))).all()
    }
    for row in _read_sheet_rows(wb, "GuruhOquvchi"):
        gid = _parse_uuid(row.get("guruhId"))
        sid = _parse_uuid(row.get("oquvchiId"))
        if _is_deleted(row):
            if gid and sid and (gid, sid) in existing_enrollments:
                existing_enrollments[(gid, sid)].status = EnrollmentStatus.DROPPED
            continue
        if not gid or not sid or gid not in group_by_id or sid not in user_by_id:
            continue
        left_val = str(row.get("Chiqqan sana") or "").strip()
        en_status = EnrollmentStatus.DROPPED if left_val else EnrollmentStatus.ACTIVE
        joined_date = _parse_date(
            row.get("Qo'shilgan sana") or row.get("Kirgan sana") or row.get("Boshlangan sana")
        )
        existing = existing_enrollments.get((gid, sid))
        if not existing:
            en = GroupEnrollment(
                group_id=gid,
                student_id=sid,
                status=en_status,
                enrolled_by_id=admin_id,
                **(
                    {"enrolled_at": datetime.combine(joined_date, time(0, 0), tzinfo=timezone.utc)}
                    if joined_date
                    else {}
                ),
            )
            db.add(en)
            existing_enrollments[(gid, sid)] = en
        else:
            existing.status = en_status
        counts["enrollments"] += 1

    await db.flush()

    # 7. Davomat -> AttendanceRecords
    if import_attendance:
        existing_att = {
            (a.group_id, a.student_id, a.session_date): a
            for a in (await db.scalars(select(AttendanceRecord))).all()
        }
        for row in _read_sheet_rows(wb, "Davomat"):
            gid = _parse_uuid(row.get("guruhId"))
            sid = _parse_uuid(row.get("oquvchiId"))
            s_date = _parse_date(row.get("Sana"), str(row.get("kalit") or ""))
            if _is_deleted(row):
                if gid and sid and s_date and (gid, sid, s_date) in existing_att:
                    await db.delete(existing_att.pop((gid, sid, s_date)))
                continue
            if not gid or not sid or not s_date or gid not in group_by_id or sid not in user_by_id:
                continue
            att_status = _parse_attendance_status(row.get("Holat"))
            key = (gid, sid, s_date)
            rec = existing_att.get(key)
            if not rec:
                rec = AttendanceRecord(
                    group_id=gid,
                    student_id=sid,
                    session_date=s_date,
                    status=att_status,
                    marked_by_id=admin_id,
                )
                db.add(rec)
                existing_att[key] = rec
            else:
                rec.status = att_status
            counts["attendance"] += 1

    # 8. Tolovlar -> StudentPayments (aggregated by student + group + billing_month)
    if import_payments:
        agg: dict[tuple[uuid.UUID, uuid.UUID | None, str], dict[str, Any]] = {}
        for row in _read_sheet_rows(wb, "Tolovlar"):
            if _is_deleted(row):
                continue
            sid = _parse_uuid(row.get("oquvchiId"))
            gid = _parse_uuid(row.get("guruhId"))
            if not sid or sid not in user_by_id:
                continue
            if gid and gid not in group_by_id:
                gid = None
            month = str(row.get("Qaysi oy uchun") or "").strip()
            if not re.match(r"^\d{4}-\d{2}$", month):
                pdate = _parse_date(row.get("Sana"))
                if not pdate:
                    continue
                month = f"{pdate.year:04d}-{pdate.month:02d}"
            amt = _parse_decimal(row.get("Summa")) or Decimal("0")
            if amt <= 0:
                continue
            key = (sid, gid, month)
            bucket = agg.setdefault(key, {"amount": Decimal("0"), "methods": set(), "last_date": None})
            bucket["amount"] += amt
            method = sanitize_text(str(row.get("To'lov usuli") or ""), max_length=40)
            if method:
                bucket["methods"].add(method)
            pdate = _parse_date(row.get("Sana"))
            if pdate:
                bucket["last_date"] = pdate

        existing_pay = {
            (p.student_id, p.group_id, p.billing_month): p
            for p in (await db.scalars(select(StudentPayment))).all()
        }
        now = datetime.now(timezone.utc)
        for (sid, gid, month), info in agg.items():
            rec = existing_pay.get((sid, gid, month))
            if not rec:
                rec = StudentPayment(student_id=sid, group_id=gid, billing_month=month)
                db.add(rec)
                existing_pay[(sid, gid, month)] = rec
            rec.status = PaymentStatus.PAID
            rec.amount_paid = info["amount"]
            rec.source = PaymentSource.GOOGLE_SHEETS
            rec.notes = f"CRM sync ({', '.join(sorted(info['methods']))})" if info["methods"] else "CRM sync"
            rec.paid_at = (
                datetime.combine(info["last_date"], time(12, 0), tzinfo=timezone.utc)
                if info["last_date"]
                else now
            )
            rec.updated_by_id = admin_id
            counts["payments"] += 1

        # If a previously Google-Sheets-synced payment was deleted in Excel, revert it to UNPAID
        for key, rec in existing_pay.items():
            if rec.source == PaymentSource.GOOGLE_SHEETS and key not in agg and rec.status == PaymentStatus.PAID:
                rec.status = PaymentStatus.UNPAID
                rec.amount_paid = Decimal("0")
                rec.paid_at = None

    settings = await get_or_create_payment_settings(db)
    settings.last_synced_at = datetime.now(timezone.utc)
    # Never store plain passwords in DB (only aggregate counts)
    settings.last_sync_summary = {"crm_full_import": counts}
    settings.last_sync_error = None

    await db.commit()
    wb.close()
    return {
        "status": "imported",
        "counts": counts,
        "imported_credentials": imported_credentials,
    }


async def run_scheduled_crm_sync_tick() -> None:
    """Checks PaymentSettings and triggers background CRM Google Sheets sync when due."""
    if crm_sync_lock.locked():
        return
    async with crm_sync_lock:
        async with AsyncSessionLocal() as db:
            settings = await get_or_create_payment_settings(db)
            if not settings.auto_sync_enabled or not settings.google_sheet_url:
                return
            now = datetime.now(timezone.utc)
            interval = timedelta(minutes=max(1, settings.auto_sync_interval_minutes or 5))
            if settings.last_synced_at and (now - settings.last_synced_at) < interval:
                return

            try:
                logger.info("Running scheduled CRM Google Sheets auto-sync...")
                xlsx_bytes = await fetch_google_sheet_xlsx(settings.google_sheet_url)
                res = await import_full_crm_workbook(db, xlsx_bytes)
                logger.info("Scheduled CRM auto-sync complete: %s", res["counts"])
            except Exception as exc:
                logger.warning("Scheduled CRM auto-sync failed: %s", exc)
                settings.last_sync_error = str(exc)[:500]
                settings.last_synced_at = now
                await db.commit()
