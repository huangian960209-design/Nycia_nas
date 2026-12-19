"""Run with uv run python -m pytest tests/test_subtitle_language_metrics.py -q."""

import json
import wave

import pytest
from nassav.subtitles import metrics


def test_word_error_rate_counts_whole_words_and_extra_words():
    assert metrics.word_error_rate("We can go!", "we can't go") == pytest.approx(1 / 3)
    assert metrics.word_error_rate("Yes, please", "Yes please sir") == 0.5
    assert metrics.word_error_rate("", "hallucination") is None


def test_timing_uses_each_cue_once_and_reports_missed_reference_boundaries():
    windows = [(0.5, 1.5), (2, 3), (5, 6)]
    observed = [(0.4, 1), (1, 1.6), (2, 2.8), (7, 8)]
    score = metrics.timing_error(windows, observed)
    assert score["matched"] == 2
    assert score["unmatched_cues"] == 1
    assert score["reference_count"] == 3
    assert score["mae_ms"] == pytest.approx(100)
    assert metrics.timing_error(windows, [(0.5, 5.9)])["matched"] == 1
    assert metrics.timing_error(windows, [])["mae_ms"] is None


def test_case_generation_is_repeatable_and_preserves_reference_audio(tmp_path):
    from scripts import benchmark_subtitle_languages as bench

    references = {"zh-TW": "臺北。", "en": "Good morning", "ja": "駅", "zh": "北京"}
    (tmp_path / "references.json").write_text(json.dumps(references), encoding="utf-8")
    raw = b"\x00\x00" * 3200 + b"\x00\x20" * 16000 + b"\x00\x00" * 3200
    for lang in references:
        with wave.open(str(tmp_path / f"{lang}.wav"), "wb") as out:
            out.setparams((1, 2, 16000, 0, "NONE", ""))
            out.writeframes(raw)
    original = (tmp_path / "zh-TW.wav").read_bytes()
    mixed = bench.make_case(tmp_path, "mixed")
    assert len(mixed["spans"]) >= 3
    assert mixed["spans"][0] == pytest.approx((0.2, 1.2))
    assert "臺北" in mixed["reference"] and "Good morning" in mixed["reference"]
    assert bench.make_case(tmp_path, "music") == bench.make_case(tmp_path, "music")
    assert set(bench.make_case(tmp_path, "silence")["pcm"]) == {0}
    assert len(bench.make_case(tmp_path, "long")["pcm"]) >= 300 * 32000
    assert bench.make_case(tmp_path, "quiet")["pcm"] != raw
    assert (tmp_path / "zh-TW.wav").read_bytes() == original


def test_cer_ignores_script_and_punctuation_without_hiding_lexical_errors():
    from scripts import benchmark_subtitle_languages as bench

    assert bench.cer("臺灣。", "台湾！", "zh-TW") == 0
    assert bench.cer("台灣。", "台南", "zh-TW") == 0.5
    assert bench.cer("Good morning.", "good morning", "en") == 0
    assert bench.cer("駅", "驛", "ja") == 1
