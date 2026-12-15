import uuid
import pytest

from app.api.v1.endpoints.presentations import _build_presentation_csp
from app.core.security import (
    create_access_token,
    create_media_token,
    create_presentation_token,
    decode_token,
    hash_password,
    verify_password,
)


def test_argon2_password_roundtrip():
    hashed = hash_password("StrongPass123!")
    assert hashed != "StrongPass123!"
    assert verify_password("StrongPass123!", hashed) is True
    assert verify_password("WrongPass", hashed) is False


def test_scoped_tokens_cannot_cross_boundaries():
    uid = uuid.uuid4()
    mid = uuid.uuid4()

    access = create_access_token(uid, "student")
    pres = create_presentation_token(uid, mid)
    media = create_media_token(uid, mid)

    assert decode_token(access, "access")["sub"] == str(uid)
    assert decode_token(pres, "presentation")["material_id"] == str(mid)
    assert decode_token(media, "media")["material_id"] == str(mid)

    with pytest.raises(ValueError):
        decode_token(pres, "access")
    with pytest.raises(ValueError):
        decode_token(media, "access")
    with pytest.raises(ValueError):
        decode_token(media, "presentation")


def test_html_presentation_csp_blocks_same_origin_and_exfiltration():
    csp = _build_presentation_csp()
    assert "sandbox allow-scripts allow-forms" in csp
    assert "allow-same-origin" not in csp
    assert "connect-src 'none'" in csp
    assert "base-uri 'none'" in csp
