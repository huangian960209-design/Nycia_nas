"""Phase 6D. Run uv run python -m pytest tests/test_subtitle_job_control.py -q."""

from datetime import timedelta
from unittest.mock import patch
import uuid

import pytest
from django.utils import timezone

from nassav.subtitle_models import SubtitleJob
from nassav.subtitles import service
from nassav.subtitles.engine import SubtitleCancelled
from nassav.subtitles.files import sidecar

pytestmark = pytest.mark.django_db
TARGET = "DEMO-101"
URL = "/nassav/api/subtitles/" + TARGET
SRT = "1\n00:00:00,000 --> 00:00:02,000\nOriginal\n"


@pytest.fixture
def media(tmp_path, settings, resource_factory, monkeypatch):
    settings.VIDEO_DIR = tmp_path
    settings.SUBTITLE_DIR = None
    settings.CONFIG = {"Subtitles": {"DataDir": str(tmp_path / "data")}}
    monkeypatch.setenv("NYXIA_SUBTITLE_DATA_DIR", str(tmp_path / "data"))
    resource_factory(avid=TARGET)
    video = tmp_path / f"{TARGET}.mp4"
    video.write_bytes(b"sample")
    return video


@pytest.fixture
def dispatch():
    with patch("nassav.subtitle_tasks.generate_subtitles_task.apply_async") as send:
        yield send


def action(client, op, attempt, **params):
    return client.post(
        URL,
        {"operation": op, "attempt": str(attempt), **params},
        content_type="application/json",
    )


def test_queued_pause_resume_and_duplicate_delivery(
    media, client, dispatch, django_capture_on_commit_callbacks
):
    first = service.enqueue(TARGET, "all", "extreme", "hy-mt3-7b", refine=True)
    for _ in range(2):
        response = action(client, "pause", first.attempt)
        assert response.status_code == 200
        assert response.json()["data"]["state"] == "paused"
    service.run(TARGET, first.attempt, object())
    assert SubtitleJob.objects.get().state == "paused"
    with django_capture_on_commit_callbacks(execute=True):
        response = action(client, "resume", first.attempt, quality="fast")
        assert response.status_code == 200
        second = response.json()["data"]
        assert second["quality"] == "extreme" and second["refine"]
        assert second["state"] == "queued" and second["attempt"] != str(first.attempt)
        assert action(client, "resume", first.attempt).json()["data"] == second
    dispatch.assert_called_once_with(args=(TARGET, second["attempt"]))
    service.run(TARGET, first.attempt, object())
    assert action(client, "cancel", first.attempt).status_code == 409
    assert SubtitleJob.objects.get().state == "queued"
    assert (
        action(client, "cancel", second["attempt"]).json()["data"]["state"]
        == "cancelled"
    )


@pytest.mark.parametrize("operation", ["pause", "resume", "prioritize", "cancel"])
def test_control_requires_current_attempt(client, media, operation):
    job = SubtitleJob.objects.create(target=TARGET)
    assert action(client, operation, "invalid").status_code == 400
    assert action(client, operation, uuid.uuid4()).status_code == 409
    job.refresh_from_db()
    assert job.state == "queued"


@pytest.mark.parametrize("outcome", ["cancelled", "error", "success", "exception"])
def test_pause_wins_over_late_results_and_rolls_back_before_resume(media, outcome):
    path = sidecar(media, "ja")
    path.write_text(SRT, encoding="utf-8")
    job = SubtitleJob.objects.create(target=TARGET)

    class Pausing:
        def generate(self, video, mode, quality, progress, cancelled):
            progress("transcribe_ja", 40)
            path.write_text(SRT.replace("Original", "incomplete"), encoding="utf-8")
            assert service.control(TARGET, job.attempt, "pause").state == "pausing"
            progress("refine", 70)
            assert cancelled()
            if outcome == "cancelled":
                raise SubtitleCancelled()
            if outcome == "exception":
                raise RuntimeError("exited")
            return {"error": "interrupted"} if outcome == "error" else {}

    service.run(TARGET, job.attempt, Pausing())
    job.refresh_from_db()
    assert job.state == "paused" and job.progress == 40
    assert path.read_text(encoding="utf-8") == SRT
    assert not job.error
    with pytest.raises(service.JobConflict):
        service.enqueue(TARGET, "ja", "fast")
    assert service.control(TARGET, job.attempt, "cancel").state == "cancelled"


def test_cancel_during_pause_is_terminal(media):
    job = SubtitleJob.objects.create(target=TARGET)

    class Cancelling:
        def generate(self, *args):
            service.control(TARGET, job.attempt, "pause")
            service.cancel(TARGET)
            return {"error": "interrupted"}

    service.run(TARGET, job.attempt, Cancelling())
    job.refresh_from_db()
    assert job.state == "cancelled" and not job.error


@pytest.mark.parametrize(
    "state,expected", [("pausing", "paused"), ("running", "failed")]
)
def test_lost_parent_can_resume_with_a_new_attempt(media, state, expected):
    job = SubtitleJob.objects.create(
        target=TARGET, state=state, updated_at=timezone.now() - timedelta(minutes=11)
    )
    service.recover_stale(TARGET)
    job.refresh_from_db()
    assert job.state == expected
    resumed = service.control(TARGET, job.attempt, "resume")
    assert resumed.state == "queued" and resumed.attempt != job.attempt


def test_prioritize_is_idempotent_and_does_not_reset_age(media, client):
    job = SubtitleJob.objects.create(target=TARGET)
    for _ in range(2):
        response = action(client, "prioritize", job.attempt)
        assert response.status_code == 200
        assert response.json()["data"]["priority"] == "immediate"
    assert SubtitleJob.objects.get().updated_at == job.updated_at


def test_fair_queue_ignores_stale_deliveries_and_protects_oldest(
    media, dispatch, django_capture_on_commit_callbacks
):
    oldest = SubtitleJob.objects.create(
        target=TARGET, updated_at=timezone.now() - timedelta(minutes=6)
    )
    normal = SubtitleJob.objects.create(target="NORMAL")
    high = SubtitleJob.objects.create(target="HIGH", priority="immediate")
    assert service.claim(normal.target, uuid.uuid4()) is None
    with django_capture_on_commit_callbacks(execute=True):
        assert service.claim(normal.target, normal.attempt).pk == oldest.pk
        assert service.claim(oldest.target, oldest.attempt) is None
        assert service.claim(normal.target, normal.attempt).pk == high.pk
        assert service.claim(high.target, high.attempt) is None
        assert service.claim(normal.target, normal.attempt).pk == normal.pk
        assert service.claim(normal.target, normal.attempt) is None
    assert dispatch.call_count == 2


def test_preparation_is_never_swapped_with_video(media):
    queued = SubtitleJob.objects.create(target=TARGET)
    model = SubtitleJob.objects.create(target="model:fast", mode="prepare")
    assert service.claim(model.target, model.attempt).pk == model.pk
    assert service.claim(TARGET, queued.attempt).pk == TARGET


def test_resume_broker_failure_remains_recoverable(
    media, dispatch, django_capture_on_commit_callbacks
):
    job = SubtitleJob.objects.create(target=TARGET, state="paused")
    dispatch.side_effect = RuntimeError("broker")
    with django_capture_on_commit_callbacks(execute=True):
        service.control(TARGET, job.attempt, "resume")
    job.refresh_from_db()
    assert job.state == "failed" and job.stage == "interrupted"
    assert service.control(TARGET, job.attempt, "resume").state == "queued"


def test_completed_attempt_with_leftover_journal_keeps_its_publication(
    media, tmp_path, dispatch
):
    from nassav.subtitles.versions import begin

    track = sidecar(media, "ja", legacy=True)
    track.write_text(SRT, encoding="utf-8")
    pending = begin(media, tmp_path / "data", [track])
    published = SRT.replace("Original", "Published")
    track.write_text(published, encoding="utf-8")
    # Worker exited after the database commit but before journal cleanup.
    SubtitleJob.objects.create(target=TARGET, state="done", stage="done")
    service.enqueue(TARGET, "ja", "auto")
    assert not pending.exists()
    assert track.read_text(encoding="utf-8") == published


def test_library_enqueue_skips_paused_video(media, dispatch, monkeypatch):
    from io import StringIO

    from django.core.management import call_command

    monkeypatch.setattr(service.UAVEngine, "available", lambda self: True)
    paused = SubtitleJob.objects.create(target=TARGET, state="paused")
    output = StringIO()
    call_command("subtitle_library", "--enqueue", stdout=output)
    assert TARGET not in output.getvalue()
    assert SubtitleJob.objects.get().attempt == paused.attempt
    dispatch.assert_not_called()


def test_external_mirror_edit_during_inference_survives_publication(
    media, settings, tmp_path
):
    settings.SUBTITLE_DIR = tmp_path / "store"
    source = sidecar(media, "ja", legacy=True)
    mirror = sidecar(media, "ja")
    mirror.parent.mkdir(parents=True, exist_ok=True)
    source.write_text(SRT, encoding="utf-8")
    mirror.write_text(SRT, encoding="utf-8")
    edited = SRT.replace("Original", "Manual edit")

    class RewriteEngine:
        def generate(self, *args):
            mirror.write_text(edited, encoding="utf-8")
            source.write_text(SRT.replace("Original", "New"), encoding="utf-8")
            return {}

    job = SubtitleJob.objects.create(target=TARGET)
    service.run(TARGET, job.attempt, RewriteEngine())
    job.refresh_from_db()
    assert job.state == "done"
    assert mirror.read_text(encoding="utf-8") == edited


def test_staged_history_is_a_list_and_private_until_commit(media, tmp_path):
    from nassav.subtitles.staging import prepare_publication, artifacts

    work = tmp_path / "job"
    publish = prepare_publication(media, tmp_path / "data", work)
    _, original, _ = artifacts(media, tmp_path / "data")
    _, staged_history, _ = artifacts(media, work / "artifacts")
    staged_history.parent.mkdir(parents=True, exist_ok=True)
    staged_history.write_text('[{"before": {}}]')
    assert not original.exists()
    publish()
    assert original.read_text() == '[{"before": {}}]'


@pytest.mark.parametrize("pause", [False, True])
def test_runner_writes_only_staged_tracks_and_artifacts(
    settings, media, tmp_path, monkeypatch, pause
):
    import sys
    import json
    from nassav.subtitles.engine import UAVEngine
    from nassav.subtitles.postprocess import cache_path

    settings.CONFIG["Subtitles"]["Python"] = sys.executable
    runner = tmp_path / "stub.py"
    runner.write_text(
        """import hashlib, json, sys, time
from pathlib import Path
work=Path(sys.argv[sys.argv.index('--work')+1])
video=Path(sys.argv[sys.argv.index('--video')+1])
assert (work/'stage-output').is_file()
dest=work/'staged'/video.with_suffix('.ja.srt').name
assert 'Original' in dest.read_text()
content=dest.read_bytes().replace(b'Original', b'New')
dest.write_bytes(content)
(work/'staged'/video.with_suffix('.uav-subtitles.json').name).write_text(json.dumps({
    'schema':1, 'kind':'uav_subtitle_provenance',
    'tracks':{'ja':{'srt_sha256':hashlib.sha256(content).hexdigest()}}
}))
cache=next((work/'artifacts'/'timing-cache').glob('*.json'))
assert json.loads(cache.read_text())['text']=='old'
cache.write_text('{"text":"new"}')
assert 'Original' in video.with_suffix('.ja.srt').read_text()
(work/'progress.json').write_text('{"stage":"refine","progress":33}')
"""
        + (
            """
for i in range(60):
    if (work/'pause').exists():
        assert not (work/'cancel').exists()
        (video.parent/'paused-observed').touch()
        break
    time.sleep(0.1)
"""
            if pause
            else ""
        )
        + """
(work/'result.json').write_text('{}')
""",
        encoding="utf-8",
    )
    monkeypatch.setattr(UAVEngine, "runner", runner)
    original = sidecar(media, "ja")
    original.write_text(SRT, encoding="utf-8")
    cache = cache_path(media, tmp_path / "data")
    cache.parent.mkdir(parents=True)
    cache.write_text('{"text":"old"}')
    job = SubtitleJob.objects.create(target=TARGET)
    original_generate = UAVEngine.generate

    def controlled(self, video, mode, quality, progress, cancelled):
        from nassav.subtitles.engine import configuration

        assert cache_path(video, configuration()["data"]) == cache

        def update(stage, percent):
            progress(stage, percent)
            if pause and stage == "refine":
                service.control(TARGET, job.attempt, "pause")

        result = original_generate(self, video, mode, quality, update, cancelled)
        assert original.read_text(encoding="utf-8") == SRT
        return result

    monkeypatch.setattr(UAVEngine, "generate", controlled)
    service.run(TARGET, job.attempt)
    job.refresh_from_db()
    assert job.state == ("paused" if pause else "done")
    assert (tmp_path / "paused-observed").exists() is pause
    assert original.read_text(encoding="utf-8") == (
        SRT if pause else SRT.replace("Original", "New")
    )
    assert json.loads(cache.read_text())["text"] == ("old" if pause else "new")
    assert not list(tmp_path.glob(".nassav-subtitle-*"))


@pytest.fixture
def isolated_workspace(tmp_path):
    import tempfile
    from pathlib import Path

    with tempfile.TemporaryDirectory(dir=tmp_path) as directory:
        yield Path(directory)


def test_cuda_resume_from_a_real_checkpoint(
    settings, isolated_workspace, monkeypatch, dispatch
):
    """Opt in with NYXIA_PHASE6D_SAMPLES and NYXIA_PHASE6D_ENGINE (absolute paths)."""
    import os
    from pathlib import Path
    import shutil

    from nassav.subtitles.engine import UAVEngine

    samples = os.environ.get("NYXIA_PHASE6D_SAMPLES")
    models = os.environ.get("NYXIA_PHASE6D_ENGINE")
    if not samples or not models:
        pytest.skip(
            "requires the fixed PCM, verified CUDA and isolated subtitle Python"
        )
    root = Path(__file__).resolve().parents[1]
    monkeypatch.syspath_prepend(str(root / "scripts"))
    from benchmark_subtitle_batch import fixed_sample, link_assets

    tmp_path = isolated_workspace
    video = tmp_path / "sample.wav"
    shutil.copyfile(fixed_sample(Path(samples), 300), video)
    data = tmp_path / "data"
    tools = Path(models) / "subtitle_tools"
    link_assets(tools, data)
    settings.SUBTITLE_DIR = None
    settings.SUBTITLE_WORK_DIR = tmp_path / "scratch"
    monkeypatch.setenv("NYXIA_SUBTITLE_DATA_DIR", str(data))
    monkeypatch.setenv(
        "NYXIA_SUBTITLE_PYTHON", str(root / ".subtitle-venv/Scripts/python.exe")
    )
    monkeypatch.setenv("NYXIA_ASR_BACKEND", "cuda")
    monkeypatch.setenv(
        "NYXIA_ASR_CUDA_RUNTIME", str(tools / "whisper-cuda/v1.9.1/Release")
    )
    monkeypatch.setattr(service, "media_path", lambda target: (target, video))
    original = UAVEngine.generate
    job = service.enqueue(TARGET, "ja", "extreme")
    output = sidecar(video, "ja")
    checkpoints = data / "recognition-windows"

    def pause_when_ready(self, video, mode, quality, progress, cancelled):
        def check():
            if next(checkpoints.glob("*.json"), None):
                service.control(TARGET, job.attempt, "pause")
            return cancelled()

        return original(self, video, mode, quality, progress, check)

    monkeypatch.setattr(UAVEngine, "generate", pause_when_ready)
    service.run(TARGET, job.attempt)
    job.refresh_from_db()
    assert job.state == "paused" and not output.exists()
    assert not video.with_suffix(".uav-subtitles.json").exists()
    saved = {p.name: p.stat().st_mtime_ns for p in checkpoints.glob("*.json")}
    assert saved
    monkeypatch.setattr(UAVEngine, "generate", original)
    resumed = service.control(TARGET, job.attempt, "resume")
    service.run(TARGET, resumed.attempt)
    resumed.refresh_from_db()
    assert resumed.state == "done" and output.is_file()
    assert all(
        (checkpoints / name).stat().st_mtime_ns == stamp
        for name, stamp in saved.items()
    )
    plans = [
        e
        for e in resumed.quality_report["asr"]["events"]
        if e.get("phase") == "checkpoint_plan"
    ]
    assert sum(e["hits"] for e in plans) == len(saved)
    assert sum(e["windows"] for e in plans) == 14
    assert len(saved) < 14
    print("verified windows reused", len(saved), "out of 14")
