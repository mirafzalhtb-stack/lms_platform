import pytest
from fastapi import HTTPException

from app.core.sanitize import safe_download_filename, sanitize_text, validate_http_url
from app.core.storage import _verify_magic_bytes


def test_sanitize_text_strips_script_and_html_tags():
    payload = 'Chek xira <script>alert("xss")</script><img src=x onerror=alert(1)> qayta yuklang'
    cleaned = sanitize_text(payload)
    assert cleaned is not None
    assert "<script" not in cleaned.lower()
    assert "onerror" not in cleaned.lower()
    assert "Chek xira" in cleaned
    assert "qayta yuklang" in cleaned


def test_validate_http_url_blocks_javascript_and_data_schemes():
    assert validate_http_url("https://payme.uz/checkout/123") == "https://payme.uz/checkout/123"
    assert validate_http_url("  ") is None

    for bad in ("javascript:alert(1)", "JAVASCRIPT:void(0)", "data:text/html,<script>alert(1)</script>", "vbscript:msgbox"):
        with pytest.raises(ValueError):
            validate_http_url(bad)


def test_magic_bytes_blocks_html_disguised_as_jpg_or_pdf():
    fake_jpg = b"<html><script>alert(1)</script></html>"
    with pytest.raises(HTTPException) as exc:
        _verify_magic_bytes(fake_jpg, ".jpg")
    assert exc.value.status_code == 400

    with pytest.raises(HTTPException):
        _verify_magic_bytes(fake_jpg, ".pdf")

    # Valid JPEG and PDF headers pass
    _verify_magic_bytes(b"\xff\xd8\xff\xe0rest", ".jpg")
    _verify_magic_bytes(b"%PDF-1.7\n...", ".pdf")


def test_safe_download_filename_blocks_header_injection():
    evil = 'receipt"\r\nX-Injected: yes\r\n<script>.jpg'
    cleaned = safe_download_filename(evil)
    assert "\r" not in cleaned
    assert "\n" not in cleaned
    assert '"' not in cleaned
    assert "<" not in cleaned
