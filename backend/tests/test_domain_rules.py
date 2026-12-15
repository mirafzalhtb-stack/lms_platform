from app.api.v1.endpoints.materials import YOUTUBE_ID_RE
from app.models.enums import IeltsQuestionType


def test_youtube_url_extraction():
    urls = [
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        "https://youtu.be/dQw4w9WgXcQ?t=42",
        "https://www.youtube.com/embed/dQw4w9WgXcQ",
        "https://www.youtube.com/shorts/dQw4w9WgXcQ",
    ]
    for url in urls:
        match = YOUTUBE_ID_RE.search(url)
        assert match is not None
        assert match.group(1) == "dQw4w9WgXcQ"


def test_ielts_module_has_no_speaking_or_audio_types():
    values = {t.value for t in IeltsQuestionType}
    assert "speaking" not in values
    assert "audio" not in values
    assert "voice" not in values
    assert "multiple_choice" in values
    assert "true_false_not_given" in values
    assert "matching_headings" in values
    assert "gap_fill" in values
    assert "writing_task_1" in values
    assert "writing_task_2" in values
