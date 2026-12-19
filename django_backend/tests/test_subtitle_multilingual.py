"""Cross-language routing, durable settings and local-only execution contracts."""

from types import SimpleNamespace
from unittest.mock import patch

import pytest
from nassav.subtitles import service
from nassav.subtitles.files import sidecar, tracks


@pytest.mark.django_db
def test_active_job_exposes_detected_language_before_correction(
    tmp_path, settings, resource_factory
):
    settings.SUBTITLE_DIR = None
    settings.VIDEO_DIR = tmp_path
    resource_factory(avid="LANG-001")
    (tmp_path / "LANG-001.mp4").write_bytes(b"video")
    job = service.enqueue("LANG-001", "zh", "auto", "hy-mt3", source_language="auto")
    live = []

    class Engine:
        def generate(self, video, mode, quality, progress, cancelled):
            self.live_report = {
                "detected_language": "zh",
                "recognizer": "sensevoice",
                "asr_cache_hit": False,
            }
            progress("correct_text", 20)
            live.append(service.serialize(service.SubtitleJob.objects.get(pk=job.pk)))
            return self.live_report

    with patch(
        "nassav.subtitles.engine.configuration", return_value={"data": tmp_path}
    ):
        service.run(job.target, job.attempt, Engine())
    assert live[0]["state"] == "running"
    assert live[0]["quality_report"]["detected_language"] == "zh"


@pytest.mark.django_db
def test_retry_of_old_job_with_empty_languages_uses_original_output():
    job = service.enqueue("RETRY", "zh", "quality", languages=[])
    assert job.mode == "zh" and job.source_language == "ja"


@pytest.mark.django_db
def test_chinese_job_does_not_require_or_start_translation(
    client, settings, tmp_path, resource_factory
):
    settings.SUBTITLE_DIR = None
    settings.VIDEO_DIR = tmp_path
    resource_factory(avid="ZH-001")
    (tmp_path / "ZH-001.mp4").write_bytes(b"media")
    payload = dict(
        source_language="zh",
        mode="zh",
        quality="quality",
        translation="hy-mt3",
        refine=True,
        glossary={"台北": "臺北"},
    )
    with (
        patch("nassav.subtitle_views.UAVEngine.available", return_value=True),
        patch(
            "nassav.subtitle_views.model_identity",
            side_effect=AssertionError("Ollama probed"),
        ),
    ):
        response = client.post(
            "/nassav/api/subtitles/ZH-001", payload, content_type="application/json"
        )
    assert response.status_code == 202
    job = response.json()["data"]
    assert job["source_language"] == "zh" and job["glossary"] == payload["glossary"]
    assert not job["refine"] and not job["context"]
    assert service.serialize(service.SubtitleJob.objects.get(pk="ZH-001")) == job


@pytest.mark.django_db
def test_old_settings_still_use_japanese_and_language_specific_models_are_guarded():
    assert (
        service.serialize(service.enqueue("OLD", "zh", "auto"))["source_language"]
        == "ja"
    )
    for source, model, mode in [
        ("zh", "reazon", "zh"),
        ("mixed", "paraformer", "source"),
        ("ja", "paraformer", "ja"),
        ("yue", "fast", "yue"),
        ("en", "auto", "yue"),
        ("zh", "quality", "ja"),
        ("de", "quality", "source"),
    ]:
        with pytest.raises(ValueError):
            service.enqueue("INVALID", mode, model, source_language=source)
    for source, model, mode in [
        ("yue", "sensevoice", "yue"),
        ("en", "paraformer", "en"),
        ("mixed", "balanced", "source"),
        ("zh", "quality", "zh-CN"),
    ]:
        job = service.enqueue(source, mode, model, source_language=source)
        assert job.source_language == source
    with pytest.raises(ValueError):
        service.enqueue("BAD", "zh", "auto", source_language="zh", glossary={"x": "\n"})


def test_source_cantonese_and_simplified_tracks_are_independent(settings, tmp_path):
    settings.SUBTITLE_DIR = None
    video = tmp_path / "news.mp4"
    for lang in ("source", "yue", "zh-CN", "zh-TW"):
        sidecar(video, lang).write_text(
            "1\n00:00:00,000 --> 00:00:01,000\n你好\n", encoding="utf-8"
        )
    assert {item["language"] for item in tracks(video)} == {
        "source",
        "yue",
        "zh-CN",
        "zh-TW",
    }
    assert not sidecar(video, "ja").exists()


def test_whisper_auto_and_mandarin_are_checked_before_upstream_timestamp_validation():
    from nassav.subtitles.multilingual_asr import install_language

    def check(payload, island, duration):
        assert payload["params"]["translate"] is False
        assert payload["transcription"] == [{"text": "你好"}]
        return ["checked"]

    for source, cli in (
        ("zh", "zh"),
        ("en", "en"),
        ("mixed", "auto"),
        ("auto", "auto"),
    ):
        engine = SimpleNamespace(
            SubtitleError=ValueError,
            _whisper_cli_batch_args=lambda: ["-l", "ja", "-oj"],
            _parse_whisper_cli_payload=check,
        )
        install_language(engine, source)
        assert engine._whisper_cli_batch_args()[1] == cli
        root = {
            "params": {"language": cli, "translate": False},
            "result": {"language": "zh" if cli == "auto" else cli},
            "transcription": [{"text": "你好"}],
        }
        assert engine._parse_whisper_cli_payload(root, None, 1) == ["checked"]
        assert root["params"]["language"] == cli
        for bad in (
            dict(root, params={"language": "ja", "translate": False}),
            dict(root, result={"language": "../../xx"}),
            dict(root, params={"language": cli, "translate": True}),
        ):
            with pytest.raises(ValueError):
                engine._parse_whisper_cli_payload(bad, None, 1)


def test_repair_examines_low_confidence_and_does_not_erase_legitimate_repetitions():
    from nassav.subtitles.multilingual_asr import repair_candidates

    cues = [
        dict(start=i * 2, end=i * 2 + 1, text=text, language="zh")
        for i, text in enumerate(["好", "好", "好", "明天出發", "臺北車站"])
    ]
    cues[3]["units"] = [{"probability": 0.11}, {"probability": 0.12}]
    cues[4]["units"] = [{"probability": 0.99}]
    result = repair_candidates(cues, [(2, 4, 5)])
    assert result == [(2, 4, 5), (3, 6, 7)]
    assert [c["text"] for c in cues][:3] == ["好", "好", "好"]


def test_vad_samples_span_movie_and_uncertainty_uses_multilingual_engine():
    from nassav.subtitles.multilingual_asr import choose_model, consensus, samples

    regions = [(i * 60, i * 60 + 12) for i in range(240)]
    selected = samples(regions)
    assert 3 <= len(selected) <= 7
    assert selected[0][0] < 60 and selected[-1][0] >= 239 * 60
    assert any(110 * 60 <= start <= 130 * 60 for start, _ in selected)
    assert samples([]) == []
    assert consensus(["ja", "zh", "ja"]) == "mixed"
    assert consensus(["ja", "und"]) == "und"
    assert consensus(["ja", "ja", "ja"]) == "ja"
    assert choose_model("auto", "und", {"reazon", "quality"}, False) == "quality"
    assert (
        choose_model("auto", "zh", {"reazon", "sensevoice", "quality"}, False)
        == "sensevoice"
    )
    assert (
        choose_model("auto", "mixed", {"reazon", "quality", "fast"}, True) == "quality"
    )
    assert choose_model("auto", "en", {"reazon", "fast", "quality"}, False) == "fast"
    assert choose_model("quality", "zh", {"sensevoice"}, False) == "quality"
