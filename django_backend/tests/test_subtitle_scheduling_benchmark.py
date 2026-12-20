"""Isolated Phase 6B timeline and sample checks. No Ollama, GPU or video required.

Run: uv run python -m pytest tests/test_subtitle_scheduling_benchmark.py -q
"""

import hashlib
import json
from pathlib import Path

import pytest


@pytest.fixture
def bench(monkeypatch):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1] / "scripts"))
    import benchmark_subtitle_scheduling

    return benchmark_subtitle_scheduling


@pytest.mark.parametrize(
    "strategy, finished, wall",
    [
        ("serial", [9, 28, 57], 27),
        ("grouped", [36, 37, 41], 11),
        ("first", [9, 45, 49], 19),
    ],
)
def test_completion_clocks_include_only_preceding_asr_and_one_startup_per_group(
    bench, strategy, finished, wall
):
    # One second per cue, five seconds per startup, three for each shutdown.
    clips = {60: {"asr_s": 0}, 300: {"asr_s": 10}, 1800: {"asr_s": 20}}

    def measure(group):
        return {
            "startup_s": 5,
            "release_s": 3,
            "jobs": [{"seconds": s, "translation_s": 1} for s in group],
        }

    result = bench.evaluate(strategy, clips, measure)
    assert result["estimated_completion_s"] == finished
    assert result["estimated_batch_s"] == finished[-1]
    assert result["measured_translation_wall_s"] == wall


def test_inputs_validate_pcm_and_saved_track_and_keep_full_neighbors(bench, tmp_path):
    d = tmp_path / "installed-v3-60"
    d.mkdir()
    source = d / "sample.ja.srt"
    source.write_text(
        "\n\n".join(
            f"{s}\n00:00:0{s},000 --> 00:00:0{s + 1},000\nline{s}" for s in range(1, 8)
        )
    )
    sha = hashlib.sha256(source.read_bytes()).hexdigest()
    (d / "sample.uav-subtitles.json").write_text(
        json.dumps({"tracks": {"ja": {"srt_sha256": sha}}})
    )
    pcm = bench.PCM[60]
    (d / "manifest.json").write_text(json.dumps({"audio_sha256": pcm}))
    baseline = {
        "pcm_sha256": pcm,
        "asr_s": 5,
        "tracks": {"ja": "different"},
        "model": {"digest": "abc"},
    }
    clip = bench.load_clip(tmp_path, 60, baseline, "abc")
    assert clip["text"] == "line4"
    assert clip["neighbors"] == ["line2", "line3", "line5", "line6"]
    assert not clip["matches_6a_srt"]
    with pytest.raises(ValueError):
        bench.load_clip(tmp_path, 60, baseline, "wrong")
    with pytest.raises(ValueError):
        bench.load_clip(tmp_path, 60, dict(baseline, pcm_sha256="swapped"), "abc")
    source.write_text("unexpected change")
    with pytest.raises(ValueError):
        bench.load_clip(tmp_path, 60, baseline, "abc")


@pytest.mark.parametrize(
    "bad",
    [{"size_vram": 80}, {"size": 0}, {"digest": "wrong"}, {"context_length": 2048}],
)
def test_cpu_spill_or_model_mismatch_stops_measurement(bench, bad):
    model = {"size": 100, "size_vram": 100, "digest": "abc", "context_length": 4096}
    bench.check_gpu([model], "abc")
    with pytest.raises(ValueError):
        bench.check_gpu([{**model, **bad}], "abc")


def test_each_job_performs_one_fresh_draft_and_review_without_leaking_text(
    bench, tmp_path, monkeypatch
):
    calls = []

    def request(self, prompt, cancelled, **kwargs):
        calls.append(prompt)
        return "譯文"

    monkeypatch.setattr(bench.OllamaTranslationProvider, "request", request)
    clip = {"text": "字幕", "neighbors": ["甲", "乙", "丙", "丁"]}
    result = bench.translate(clip, tmp_path, "http://private", "abc", lambda: False)
    assert len(calls) == 2
    assert "甲\n乙\n丙\n丁" in calls[0]
    assert "[Draft]\n譯文" in calls[1]
    assert result["translated_sha256"] == hashlib.sha256("譯文".encode()).hexdigest()
    assert "譯文" not in json.dumps(result, ensure_ascii=False)
    with pytest.raises(ValueError, match="cache"):
        bench.translate(clip, tmp_path, "http://private", "abc", lambda: False)


@pytest.mark.parametrize("shared", [True, False])
def test_fallback_and_translation_errors_leave_no_owned_runtime(
    bench, tmp_path, monkeypatch, shared
):
    # Simulate the OS-owned server boundary; run the real cross-directory lock.
    from contextlib import nullcontext

    monkeypatch.setenv("NYXIA_SUBTITLE_GPU_LOCK_DIR", str(tmp_path))
    marker = tmp_path / "private-server"

    class Runtime:
        def __init__(self, root, events, parallel):
            self.process = None

        def open(self, *args):
            if shared:
                return bench.SHARED_ENDPOINT
            marker.touch()
            self.process = object()
            self.endpoint = "http://private"
            return self.endpoint

        def request_scope(self):
            return nullcontext()

        def close(self):
            marker.unlink(missing_ok=True)

    def deny_request(*args):
        raise InterruptedError("cancelled")

    monkeypatch.setattr(bench, "ScopedOllamaRuntime", Runtime)
    monkeypatch.setattr(bench, "translate", deny_request)
    with pytest.raises(RuntimeError if shared else InterruptedError):
        bench.measure_group((60,), {60: {}}, tmp_path, "abc", lambda: False)
    assert not marker.exists()
    with bench.gpu_lease(tmp_path, lambda: False, timeout=0):
        pass
