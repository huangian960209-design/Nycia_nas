"""Phase 6A isolated FIFO, inference accounting and recovery fixtures.

Run: uv run pytest tests/test_subtitle_batch_benchmark.py -q
"""

from contextlib import closing
import os
from pathlib import Path
import sqlite3

import pytest


@pytest.fixture
def bench(monkeypatch):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1] / "scripts"))
    import benchmark_subtitle_batch

    return benchmark_subtitle_batch


@pytest.mark.parametrize("queued, waits", [(True, [0, 2, 5]), (False, [0, 0, 0])])
def test_fifo_distinguishes_backlog_from_service_and_batch_time(bench, queued, waits):
    elapsed = 10

    def execute(seconds):
        nonlocal elapsed
        elapsed += seconds
        return {"runner_s": seconds - 0.5}

    batch = bench.run_batch([2, 3, 7], execute, queued=queued, clock=lambda: elapsed)
    assert batch["batch_s"] == 12
    assert [v["queue_s"] for v in batch["jobs"]] == waits
    assert [v["finished_s"] for v in batch["jobs"]] == [2, 5, 12]
    assert [v["runner_s"] for v in batch["jobs"]] == [1.5, 2.5, 6.5]


def test_counts_only_native_work_and_separates_lock_from_vram_wait(bench):
    events = [
        {"phase": "checkpoint_plan", "windows": 5, "hits": 4, "pending": 1},
        {"phase": "checkpoint_save"},
        {
            "device": "cuda",
            "gpu_lock_wait_seconds": 0.1,
            "vram_probe_wait_seconds": 0.5,
            "wait_seconds": 0.6,
            "native_seconds": 4.1,
        },
        {
            "phase": "translation",
            "wait_seconds": 0.2,
            "vram_probe_wait_seconds": 0.3,
            "vram_available_mib": 6710,
            "vram_budget": {"required_mib": 6556},
            "model_allocation": {"vram_bytes": 5792333823},
        },
        {"phase": "model_runtime", "owned": True, "startup_seconds": 2},
        {"phase": "model_release", "process_released": True, "release_seconds": 0.1},
    ]
    native = [{"cuda_confirmed": True, "wall_seconds": 4, "internal_ms": {"load": 750}}]
    row = bench.asr_metrics({"events": events, "performance": {"native": native}})
    assert row["gpu_lock_s"] == pytest.approx(0.3)
    assert row["vram_probe_s"] == pytest.approx(0.8)
    assert row["vram_checks"] == [
        {
            "phase": "translation",
            "free_mib": 6710,
            "budget": {"required_mib": 6556},
            "allocation": {"vram_bytes": 5792333823},
        }
    ]
    assert row["asr_s"] == 4
    assert row["asr_load_s"] == 0.75
    assert row["asr_starts"] == row["server_starts"] == 1
    assert row["checkpoint_hits"] == 4
    assert row["windows"] == 5


@pytest.mark.parametrize(
    "event",
    [
        {"phase": "model_runtime", "owned": False},
        {"phase": "model_runtime", "owned": True, "startup_seconds": 1},
        {"phase": "model_release", "process_released": False},
    ],
)
def test_rejects_shared_or_unreleased_runtime(bench, event):
    with pytest.raises(ValueError, match="private"):
        bench.asr_metrics({"events": [event], "performance": {"native": []}})


def test_partial_cache_leaves_one_draft_and_one_review_to_resume(bench, tmp_path):
    original = tmp_path / "cold"
    windows = original / "recognition-windows"
    windows.mkdir(parents=True)
    for i in range(3):
        window = windows / f"{i}.json"
        window.write_text(str(i))
        os.utime(window, (1000, 1000 - i))
    name = "context-translations.sqlite3"
    with closing(sqlite3.connect(original / name)) as db:
        db.execute(
            "CREATE TABLE translations(key TEXT PRIMARY KEY, text TEXT NOT NULL)"
        )
        keys = [
            key for i in range(3) for key in (f"draft-v1:{i}", f"refine-v1:{i}", str(i))
        ]
        db.executemany(
            "INSERT INTO translations VALUES (?, 'ok')", [(k,) for k in keys]
        )
        db.commit()
        resume = tmp_path / "resume"
        bench.seed_partial(original, resume)
        assert db.execute("SELECT count(*) FROM translations").fetchone() == (9,)
    assert len(list(windows.glob("*.json"))) == 3
    assert {p.name for p in (resume / windows.name).glob("*.json")} == {
        "1.json",
        "2.json",
    }
    with closing(sqlite3.connect(resume / name)) as db:
        assert {k for (k,) in db.execute("SELECT key FROM translations")} == {
            "0",
            "draft-v1:0",
            "refine-v1:0",
            "draft-v1:1",
            "refine-v1:1",
            "draft-v1:2",
        }
    with pytest.raises(FileExistsError):
        bench.seed_partial(original, resume)


def test_full_cache_requires_real_hits_and_no_inference(bench):
    row = {
        "asr_starts": 0,
        "server_starts": 0,
        "translation_leases": 0,
        "checkpoint_hits": 5,
        "windows": 5,
        "cache": {"http_requests": 0, "final_hits": 12, "final_misses": 0},
    }
    bench.verify_replay(row, partial=False)
    for wrong in (
        {"server_starts": 1},
        {"translation_leases": 1},
        {"asr_starts": 1},
        {"windows": 0, "checkpoint_hits": 0},
        {"cache": dict(row["cache"], http_requests=1)},
        {"cache": dict(row["cache"], final_hits=0)},
    ):
        with pytest.raises(ValueError):
            bench.verify_replay({**row, **wrong}, partial=False)


def test_resume_counts_the_two_separate_translation_stages(bench):
    cache = {
        "final_hits": 10,
        "final_misses": 2,
        "draft_hits": 2,
        "refine_hits": 1,
        "draft_requests": 0,
        "refine_requests": 1,
        "http_requests": 1,
    }
    row = {"asr_starts": 1, "checkpoint_hits": 4, "windows": 5, "cache": cache}
    bench.verify_replay(row, partial=True)
    with pytest.raises(ValueError):
        bench.verify_replay(row, partial=True, missing_window=False)
    bench.verify_replay(
        dict(row, asr_starts=0, checkpoint_hits=5), partial=True, missing_window=False
    )
    with pytest.raises(ValueError):
        bench.verify_replay(dict(row, cache=dict(cache, refine_hits=0)), partial=True)


def test_inference_accounting_rejects_missing_cuda_evidence(bench):
    with pytest.raises(ValueError, match="CUDA"):
        bench.asr_metrics(
            {"events": [], "performance": {"native": [{"cuda_confirmed": False}]}}
        )


def test_pinned_pcm_cannot_be_substituted_or_written_in_place(bench, tmp_path):
    sample = tmp_path / "60-cold"
    sample.mkdir()
    audio = sample / "sample.wav"
    audio.write_bytes(b"changed")
    with pytest.raises(ValueError, match="PCM"):
        bench.fixed_sample(tmp_path, 60)
    assert audio.read_bytes() == b"changed"


def test_model_start_evidence_is_distinct_from_http_requests_and_server_boot(bench):
    log = b'msg="starting llama-server"\nmsg="llama-server started"\nmsg="llama-server started"\nmsg="loaded runners"\n'
    assert bench.model_starts(log, 24) == 1
    assert bench.model_starts(b"", 0) == 0
    assert bench.model_starts(b"unknown log", 2) is None


def test_track_check_rejects_desynchronized_translation(bench, tmp_path):
    cue = "1\n00:00:00,000 --> 00:00:02,000\n"
    (tmp_path / "sample.ja.srt").write_text(cue + "source")
    (tmp_path / "sample.zh-TW.srt").write_text(cue + "translation")
    assert set(bench.track_hashes(tmp_path, "zh")) == {"ja", "zh-TW"}
    (tmp_path / "sample.zh-TW.srt").write_text(
        cue.replace("02,", "03,") + "translation"
    )
    with pytest.raises(ValueError, match="timeline"):
        bench.track_hashes(tmp_path, "zh")


def test_replay_diff_reports_timing_and_text_separately_without_content(
    bench, tmp_path
):
    cold, resumed = tmp_path / "cold", tmp_path / "resumed"
    cold.mkdir()
    resumed.mkdir()
    cue = "1\n00:00:00,000 --> 00:00:02,000\nprivate"
    for lang in ("ja", "en"):
        (cold / f"sample.{lang}.srt").write_text(cue)
    (resumed / "sample.ja.srt").write_text(cue.replace("02,", "03,"))
    (resumed / "sample.en.srt").write_text(cue.replace("private", "changed"))
    assert bench.replay_diff(cold, resumed, ["ja", "en"]) == {
        "ja": {"timing": 1, "text": 0},
        "en": {"timing": 0, "text": 1},
    }


def test_resource_peaks_ignore_failed_gpu_queries(bench):
    points = [
        {"system_ram_used_bytes": 300, "gpu": {"exit_code": 0, "stdout": "60, 5000"}},
        {"system_ram_used_bytes": 500, "gpu": {"exit_code": 1, "stdout": ""}},
        {"system_ram_used_bytes": 400, "gpu": {"exit_code": 0, "stdout": "20, 7300"}},
    ]
    assert bench.peaks(points) == {
        "ram_bytes": 500,
        "gpu_pct": 60,
        "vram_mib": 7300,
        "gpu_samples": 2,
    }
    assert bench.peaks(points[1:2])["vram_mib"] is None


def test_matrix_isolates_video_caches_and_replays_only_own_results(bench, tmp_path):
    calls = []

    def execute(case, seconds, mode, data):
        calls.append((case, seconds, mode, data))
        return {"tracks": {"ja": str(seconds)}}

    bench.matrix("batch", tmp_path, execute)
    assert [(c, s, m) for c, s, m, _ in calls] == [
        (kind, seconds, "zh")
        for kind in ("cold", "full")
        for seconds in (60, 300, 1800)
    ]
    assert len({p for _, _, _, p in calls}) == 3
    assert calls[0][3] == calls[3][3]
    assert (tmp_path / "queued.json").is_file()
    assert (tmp_path / "sequential.json").is_file()


def test_isolated_probe_refuses_shared_ollama_before_translation(bench, tmp_path):
    class Shared:
        root = tmp_path
        process = None

        def open(self, *_):
            return "http://127.0.0.1:11434"

    bench.private_only(Shared, tmp_path)
    with pytest.raises(RuntimeError, match="private"):
        Shared().open("model", "hash", lambda: False)


def test_isolated_probe_refuses_already_resident_shared_model(bench):
    from nassav.subtitles.translation import ENDPOINT

    class Provider:
        endpoint = ENDPOINT

        def request(self, *args):
            pytest.fail("shared service received a translation request")

    bench.require_private_requests(Provider)
    with pytest.raises(RuntimeError, match="private"):
        Provider().request("text", lambda: False)


def test_measurements_check_requests_against_provider(bench):
    with pytest.raises(ValueError, match="request"):
        bench.measurements(
            {"translation_cache": {"http_requests": 2}},
            {"counts": {"translation_requests": 1}},
        )


@pytest.mark.parametrize(
    "suite,case,retained", [("single", "partial", 1), ("translation", "translation", 2)]
)
def test_partial_replay_preserves_absolute_asr_model_identity(
    bench, tmp_path, suite, case, retained
):
    models = []
    order = []
    counts = []

    def execute(case, _seconds, _mode, data):
        order.append(case)
        if case in ("translation", "partial"):
            counts.append(len(list((data / "recognition-windows").glob("*.json"))))
        models.append((data / "subtitle_tools/models/whisper.bin").resolve())
        if case == "single":
            windows = data / "recognition-windows"
            windows.mkdir(parents=True)
            for i in range(2):
                (windows / f"{i}.json").write_text(str(i))
            with closing(sqlite3.connect(data / "context-translations.sqlite3")) as db:
                db.execute("CREATE TABLE translations(key TEXT PRIMARY KEY)")
                for i in range(2):
                    for k in (f"draft-v1:{i}", f"refine-v1:{i}", str(i)):
                        db.execute("INSERT INTO translations VALUES (?)", (k,))
                db.commit()
        return {"tracks": {"ja": "same"}}

    bench.matrix(suite, tmp_path, execute)
    assert len(models) == 3 and models[0] == models[1] == models[2]
    assert order == ["single", "single-full", case]
    assert counts == [retained]
    assert (tmp_path / "single-full.json").is_file()
