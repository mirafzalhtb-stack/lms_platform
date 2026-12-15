from app.models.enums import PaymentStatus
from app.services.payment_service import (
    convert_google_sheet_to_csv_url,
    parse_payment_status_cell,
)


def test_google_sheet_url_conversion():
    url = "https://docs.google.com/spreadsheets/d/1AbC_xYz123/edit#gid=4567"
    assert (
        convert_google_sheet_to_csv_url(url)
        == "https://docs.google.com/spreadsheets/d/1AbC_xYz123/export?format=csv&gid=4567"
    )
    url_no_gid = "https://docs.google.com/spreadsheets/d/1AbC_xYz123/edit"
    assert (
        convert_google_sheet_to_csv_url(url_no_gid)
        == "https://docs.google.com/spreadsheets/d/1AbC_xYz123/export?format=csv&gid=0"
    )


def test_multilingual_payment_status_parsing():
    for val in ("paid", "To'langan", "tolangan", "Оплачено", "ha", "YES", "1", "+"):
        assert parse_payment_status_cell(val) == PaymentStatus.PAID
    for val in ("exempt", "grant", "bepul"):
        assert parse_payment_status_cell(val) == PaymentStatus.EXEMPT
    for val in ("partial", "qisman"):
        assert parse_payment_status_cell(val) == PaymentStatus.PARTIAL
    for val in ("unpaid", "yo'q", "", "не оплачено", "0"):
        assert parse_payment_status_cell(val) == PaymentStatus.UNPAID
