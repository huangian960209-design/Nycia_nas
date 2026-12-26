"""ASR device selection, visible fallback, cache separation and GPU ownership.

Run: uv run pytest tests/test_subtitle_asr_backend.py -q
No model downloads or GPU required.
"""

import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import time
from types import SimpleNamespace

import pytest

from nassav.subtitles.asr_backend import ASRBackend, gpu_lease, verified_runtime


class NativeError(RuntimeError):
    pass


class Cancelled(NativeError):
    pass


class TimedOut(NativeError):
    pass


@pytest.fixture(autouse=True)
def isolated_gpu_ownership(tmp_path, monkeypatch):
    monkeypatch.setenv("NASSAV_SUBTITLE_GPU_LOCK_DIR", str(tmp_path / "gpu-owner"))


@pytest.fixture
def runtime(tmp_path):
    root = tmp_path / "cuda"
    root.mkdir()
    files = {}
    for name in ("whisper-cli.exe", "ggml-cuda.dll"):
        (root / name).write_bytes(name.encode())
        files[name] = hashlib.sha256(name.encode()).hexdigest()
    model = tmp_path / "model.bin"
    model.write_bytes(b"fixed-model")
    receipt = {
        "schema": 1,
        "validated": True,
        "files": files,
        "model_sha256": hashlib.sha256(model.read_bytes()).hexdigest(),
    }
    (root / "nassav-cuda.json").write_text(json.dumps(receipt))
    return root, model


def native(tmp_path, *, fail=None, gpu_evidence=True):
    calls = []
    engine = SimpleNamespace(
        SubtitleError=NativeError,
        SubtitleCancelled=Cancelled,
        SubtitleProcessTimeout=TimedOut,
        _whisper_cli_batch_args=lambda exe, *args: [
            exe,
            "-np",
            "-bs",
            "5",
            "-bo",
            "5",
            "-ojf",
        ],
        _check_cancel=lambda check: (
            (_ for _ in ()).throw(Cancelled()) if check and check() else None
        ),
    )

    def batch(exe, model, work, names, index, check, **kwargs):
        command = engine._whisper_cli_batch_args(exe)
        calls.append(command)
        if "cuda" in exe:
            if fail:
                raise fail
            (Path(work) / f"batch-{index:05d}.log").write_text(
                "ggml_cuda_init:   Device 0: NVIDIA GeForce RTX 5060 Ti, compute capability 12.0\n"
                "using CUDA0 backend"
                if gpu_evidence
                else "CPU only"
            )
        return [{"transcription": []} for _ in names]

    engine._run_whisper_cli_batch = batch
    return engine, calls


def invoke(engine, model, tmp_path, cancelled=None):
    return engine._run_whisper_cli_batch(
        "cpu.exe", str(model), str(tmp_path), ["island-00000.wav"], 0, cancelled
    )


def test_cuda_preserves_quality_proves_device_and_releases_lease(runtime, tmp_path):
    root, model = runtime
    backend = ASRBackend(tmp_path, "cuda", str(root), memory=lambda: 4096)
    engine, calls = native(tmp_path)
    backend.install(engine)
    result = invoke(engine, model, tmp_path)
    assert result[0]["nassav_asr_runtime"]["device"] == "cuda"
    assert calls[0][1:] == ["-bs", "5", "-bo", "5", "-ojf"]
    assert backend.report()["events"][0]["process_released"]
    assert backend.events[0]["vram_budget"]["required_mib"] == 3072
    assert backend.events[0]["vram_budget"]["outcome"] == "ready"
    with gpu_lease(backend.lock_root, lambda: False, timeout=0):
        pass


@pytest.mark.parametrize("mode", ["auto", "cuda"])
def test_vram_shortage_never_unloads_and_obeys_mode(runtime, tmp_path, mode):
    root, model = runtime
    backend = ASRBackend(tmp_path, mode, str(root), memory=lambda: 1024, timeout=0)
    engine, calls = native(tmp_path)
    backend.install(engine)
    if mode == "cuda":
        with pytest.raises(NativeError, match="Insufficient free VRAM"):
            invoke(engine, model, tmp_path)
        assert not calls
    else:
        result = invoke(engine, model, tmp_path)
        assert result[0]["nassav_asr_runtime"]["device"] == "cpu"
        assert "Insufficient free VRAM" in backend.report()["fallback_reason"]
        assert calls[0][0] == "cpu.exe"
        assert "-ng" in calls[0]
    assert backend.report()["events"][0]["vram_budget"]["outcome"] == "timeout"
    assert backend.events[0]["vram_available_mib"] == 1024


@pytest.mark.parametrize("failure", [NativeError("GPU initialization failed"), None])
def test_auto_runtime_failure_or_silent_cpu_falls_back_once(runtime, tmp_path, failure):
    root, model = runtime
    backend = ASRBackend(tmp_path, "auto", str(root), memory=lambda: 4096)
    engine, calls = native(tmp_path, fail=failure, gpu_evidence=False)
    backend.install(engine)
    invoke(engine, model, tmp_path)
    invoke(engine, model, tmp_path)
    assert ["cuda" in row[0] for row in calls] == [True, False, False]
    assert backend.report()["fallback_reason"]


@pytest.mark.parametrize("failure", [Cancelled(), TimedOut()])
def test_cancel_and_timeout_never_restart_on_cpu(runtime, tmp_path, failure):
    root, model = runtime
    backend = ASRBackend(tmp_path, "auto", str(root), memory=lambda: 4096)
    engine, calls = native(tmp_path, fail=failure)
    backend.install(engine)
    with pytest.raises(type(failure)):
        invoke(engine, model, tmp_path)
    assert len(calls) == 1


def test_receipt_tamper_and_unverified_runtime_rejected(runtime, tmp_path):
    root, _ = runtime
    (root / "ggml-cuda.dll").write_bytes(b"changed")
    with pytest.raises(ValueError, match="checksum"):
        verified_runtime(root)
    assert ASRBackend(tmp_path, "auto", str(root)).cuda is None
    with pytest.raises(ValueError, match="unavailable"):
        ASRBackend(tmp_path, "cuda", str(root))


def test_changed_model_rejected_before_inference(runtime, tmp_path):
    root, model = runtime
    model.write_bytes(b"another-model")
    backend = ASRBackend(tmp_path, "cuda", str(root), memory=lambda: 4096)
    engine, calls = native(tmp_path)
    backend.install(engine)
    with pytest.raises(NativeError, match="Model differs"):
        invoke(engine, model, tmp_path)
    assert not calls


def add_model_receipt(root, model, **overrides):
    digest = hashlib.sha256(model.read_bytes()).hexdigest()
    primary = root / "nassav-cuda.json"
    base = json.loads(primary.read_text())
    base.update(version="v1.9.1", archive_sha256="a" * 64)
    primary.write_text(json.dumps(base))
    receipt = dict(
        base,
        model_sha256=digest,
        sample_sha256="b" * 64,
        sample_seconds=12.5,
        cues=3,
        evidence="using CUDA0 backend",
    )
    receipt.update(overrides)
    (root / f"nassav-cuda-{digest}.json").write_text(json.dumps(receipt))
    return digest


@pytest.mark.parametrize("mode", ["auto", "cuda"])
def test_additional_model_uses_its_own_evidence_and_keeps_primary(
    runtime, tmp_path, mode
):
    root, first = runtime
    turbo = tmp_path / "turbo.bin"
    turbo.write_bytes(b"turbo")
    digest = add_model_receipt(root, turbo)
    backend = ASRBackend(tmp_path, mode, str(root), memory=lambda: 4096)
    engine, calls = native(tmp_path)
    backend.install(engine)
    for model in (turbo, first, turbo):
        invoke(engine, model, tmp_path)
        report = backend.report()
        assert (
            report["setup"]["model_sha256"]
            == hashlib.sha256(model.read_bytes()).hexdigest()
        )
        assert report["events"][-1]["device"] == "cuda"
        assert report["events"][-1]["gpu_name"] == "NVIDIA GeForce RTX 5060 Ti"
        assert not report["fallback_reason"]
    assert all("-ng" not in cmd for cmd in calls)
    assert backend.report()["setup"]["model_sha256"] == digest


@pytest.mark.parametrize(
    "change",
    [
        {"files": {}},
        {"validated": False},
        {"version": "other"},
        {"archive_sha256": "0" * 64},
        {"model_sha256": "c" * 64},
        {"evidence": "CPU"},
        {"sample_sha256": "bad"},
        {"sample_seconds": 0},
        {"cues": 0},
        {"cues": True},
        {"schema": 2},
    ],
)
def test_invalid_extra_receipt_cannot_authorize_cuda(runtime, tmp_path, change):
    root, _ = runtime
    turbo = tmp_path / "turbo.bin"
    turbo.write_bytes(b"turbo")
    add_model_receipt(root, turbo, **change)
    engine, calls = native(tmp_path)
    ASRBackend(tmp_path, "cuda", str(root), memory=lambda: 4096).install(engine)
    with pytest.raises(NativeError, match="Model differs"):
        invoke(engine, turbo, tmp_path)
    assert not calls


def test_unvalidated_model_fallback_reports_actual_hash_and_cpu_duration(
    runtime, tmp_path
):
    root, model = runtime
    model.write_bytes(b"unvalidated")
    backend = ASRBackend(tmp_path, "auto", str(root), memory=lambda: 4096)
    engine, calls = native(tmp_path)
    backend.install(engine)
    invoke(engine, model, tmp_path)
    assert calls[0][0] == "cpu.exe"
    report = backend.report()
    assert (
        report["setup"]["model_sha256"]
        == hashlib.sha256(model.read_bytes()).hexdigest()
    )
    assert report["events"][-1]["native_seconds"] >= 0


def test_forced_cpu_records_the_same_model_without_cuda_validation(runtime, tmp_path):
    _, model = runtime
    backend = ASRBackend(tmp_path, "cpu")
    engine, calls = native(tmp_path)
    backend.install(engine)
    invoke(engine, model, tmp_path)
    report = backend.report()
    assert (
        report["setup"]["model_sha256"]
        == hashlib.sha256(model.read_bytes()).hexdigest()
    )
    assert report["setup"]["cuda_asset_checks"] == 0
    assert report["events"][-1]["native_seconds"] >= 0
    assert "-ng" in calls[0]


def test_fallback_report_does_not_disclose_private_paths(runtime, tmp_path):
    root, model = runtime
    backend = ASRBackend(tmp_path, "auto", str(root), memory=lambda: 4096)
    engine, _ = native(tmp_path, fail=NativeError("failed E:/private/video.mp4"))
    backend.install(engine)
    invoke(engine, model, tmp_path)
    assert "private/video" not in json.dumps(backend.report())
    diagnostic = next((tmp_path / "asr-errors").glob("*.json"))
    assert "private/video" in diagnostic.read_text(encoding="utf-8")


def test_translation_waits_for_same_gpu_lease_and_releases_after_error(tmp_path):
    backend = ASRBackend(tmp_path, "cpu")
    engine = SimpleNamespace(
        translate_cues=lambda: (_ for _ in ()).throw(ValueError("translation"))
    )
    backend.guard_translation(engine, lambda: False)
    with pytest.raises(ValueError, match="translation"):
        engine.translate_cues()
    with gpu_lease(backend.lock_root, lambda: False, timeout=0):
        pass
    assert backend.events[-1]["phase"] == "translation"


def test_gpu_lease_cancel_and_busy_are_bounded(tmp_path):
    with pytest.raises(InterruptedError):
        with gpu_lease(tmp_path, lambda: True):
            pytest.fail("cancelled lease was acquired")
    with gpu_lease(tmp_path, lambda: False):
        with pytest.raises(TimeoutError):
            with gpu_lease(tmp_path, lambda: False, timeout=0):
                pytest.fail("busy lease was acquired")


def test_different_data_directories_share_gpu_ownership(tmp_path):
    first = ASRBackend(tmp_path / "first", "cpu")
    second = ASRBackend(tmp_path / "second", "cpu")
    with gpu_lease(first.lock_root, lambda: False):
        with pytest.raises(TimeoutError):
            with gpu_lease(second.lock_root, lambda: False, timeout=0):
                pytest.fail("different DataDir bypassed resource ownership")


def test_contended_translation_notifies_wait_and_cancels_before_vram_probe(tmp_path):
    stages = []
    backend = ASRBackend(
        tmp_path,
        "cpu",
        progress=lambda *args: stages.append(args),
        memory=lambda: pytest.fail("probed while locked"),
    )
    with gpu_lease(backend.lock_root, lambda: False):
        with pytest.raises(InterruptedError):
            with gpu_lease(
                backend.lock_root,
                lambda: bool(stages),
                timeout=0.4,
                progress=backend.progress,
            ):
                pytest.fail("cancelled GPU wait entered")
    assert stages == [("waiting_gpu", None)]


def test_forced_cuda_rejects_cached_cpu_fallback(runtime, tmp_path):
    root, _ = runtime
    backend = ASRBackend(tmp_path, "cuda", str(root))
    engine, _ = native(tmp_path)
    backend.install(engine)
    with pytest.raises(NativeError, match="cannot reuse"):
        engine._nassav_cached_asr({"nassav_asr_runtime": {"device": "cpu"}})
    assert not backend.events


def test_gpu_ownership_is_released_when_owner_process_is_killed(tmp_path):
    ready = tmp_path / "ready"
    code = """
from pathlib import Path
import sys, time
from nassav.subtitles.asr_backend import gpu_lease
with gpu_lease(sys.argv[1], lambda: False):
    Path(sys.argv[2]).write_text('ready')
    time.sleep(30)
"""
    # The base executable bypasses the venv redirector and its site-packages.
    env = dict(os.environ, PYTHONPATH=os.pathsep.join(sys.path))
    process = subprocess.Popen(
        # Windows venv python.exe can be a redirector with a surviving child.
        [
            getattr(sys, "_base_executable", sys.executable),
            "-c",
            code,
            str(tmp_path),
            str(ready),
        ],
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    try:
        began = time.monotonic()
        while (
            not ready.exists()
            and time.monotonic() - began < 10
            and process.poll() is None
        ):
            time.sleep(0.05)
        assert ready.exists(), "child never acquired the GPU lease"
        process.terminate()
        process.wait(timeout=5)
        with gpu_lease(tmp_path, lambda: False, timeout=1):
            pass
    finally:
        if process.poll() is None:
            process.kill()
            process.wait(timeout=5)
