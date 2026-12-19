"""CUDA receipt installation. The native CLI and GPU are replaced by local fixtures."""

import hashlib
import json
from pathlib import Path
import sys
from types import SimpleNamespace
import zipfile

import pytest

from scripts import setup_whisper_cuda as setup


def checksum(data):
    return hashlib.sha256(data).hexdigest()


@pytest.fixture
def smoke(tmp_path, monkeypatch):
    root = tmp_path / "subtitle_tools"
    release = root / "whisper-cuda/v1.9.1/Release"
    release.mkdir(parents=True)
    binaries = {"whisper-cli.exe": b"whisper", "ggml-cuda.dll": b"CUDA"}
    for name, data in binaries.items():
        (release / name).write_bytes(data)
    models = root / "models"
    models.mkdir()
    turbo = models / "ggml-large-v3-turbo-q5_0.bin"
    turbo.write_bytes(b"test-turbo")
    (models / "ggml-large-v3-q5_0.bin").write_bytes(b"test-large")
    monkeypatch.setattr(setup, "MODEL_SHA256", checksum(b"test-large"))
    monkeypatch.setattr(setup, "TURBO_SHA256", checksum(b"test-turbo"), raising=False)
    sample = tmp_path / "speech.wav"
    sample.write_bytes(b"sample")
    primary = release / "nassav-cuda.json"
    receipt = {
        "schema": 1,
        "validated": True,
        "version": "v1.9.1",
        "archive_sha256": setup.ARCHIVE_SHA256,
        "files": {name: checksum(data) for name, data in binaries.items()},
        "model_sha256": checksum(b"test-large"),
    }
    primary.write_text(json.dumps(receipt), encoding="utf-8")
    secondary = release / f"nassav-cuda-{checksum(b'test-turbo')}.json"
    state = SimpleNamespace(
        data=tmp_path,
        primary=primary,
        secondary=secondary,
        original=primary.read_bytes(),
        receipt=receipt,
        turbo=turbo,
        log=b"using CUDA0 backend",
        cues=[{"text": "你好"}],
        language=None,
    )
    monkeypatch.setenv("NYXIA_SUBTITLE_GPU_LOCK_DIR", str(tmp_path / "lock"))
    monkeypatch.setenv("NASSAV_SUBTITLE_GPU_LOCK_DIR", str(tmp_path / "lock"))
    monkeypatch.setattr(setup, "free_vram", lambda: 4096)

    def launch(command, *, cwd, stdout, **kwargs):
        stdout.write(state.log)
        language = command[command.index("-l") + 1]
        payload = {
            "params": {
                "language": language,
                "translate": False,
                "model": command[command.index("-m") + 1],
            },
            "result": {"language": state.language or language},
            "transcription": state.cues,
        }
        Path(cwd, "island-00000.wav.json").write_text(json.dumps(payload))
        return SimpleNamespace(returncode=0)

    monkeypatch.setattr(setup.subprocess, "run", launch)

    def run(output, *options, archive=None):
        engine = SimpleNamespace(
            _whisper_cli_batch_args=lambda exe, model, names: [
                exe,
                "-m",
                model,
                "-l",
                "ja",
                "-np",
                "-oj",
                "-f",
                *names,
            ],
            _validate_pcm16_wav=lambda path: (32000, 2.0),
            _parse_whisper_cli_payload=lambda root, *a: root["transcription"],
            SpeechIsland=lambda start, end: (start, end),
            SubtitleError=ValueError,
        )
        monkeypatch.setitem(
            sys.modules, "uav_downloader.core", SimpleNamespace(paths=SimpleNamespace())
        )
        monkeypatch.setitem(
            sys.modules, "uav_downloader.subtitles", SimpleNamespace(engine=engine)
        )
        mode = (
            ["--archive", str(archive)]
            if archive
            else ["--installed", "--model", "large-v3-turbo", "--language", "zh"]
        )
        monkeypatch.setattr(
            sys,
            "argv",
            [
                "setup_whisper_cuda.py",
                *mode,
                "--data",
                str(tmp_path),
                "--sample",
                str(sample),
                "--output",
                str(tmp_path / output),
                *options,
            ],
        )
        setup.main()

    state.run = run
    return state


def test_installed_cuda_binds_turbo_only_after_explicit_install(smoke):
    smoke.run("probe")
    assert not smoke.secondary.exists()
    payload = json.loads((smoke.data / "probe/island-00000.wav.json").read_text())
    assert payload["params"]["language"] == "zh"
    assert Path(payload["params"]["model"]).samefile(smoke.turbo)
    assert (smoke.data / "probe/native.log").read_bytes() == smoke.log
    smoke.run("install", "--install")
    saved = smoke.secondary.read_bytes()
    result = json.loads(saved)
    assert result["model_sha256"] == checksum(b"test-turbo")
    assert result["files"] == smoke.receipt["files"]
    assert result["sample_sha256"] == checksum(b"sample")
    assert result["language"] == "zh"
    assert result["cues"] == 1
    assert result["evidence"] == "using CUDA0 backend"
    smoke.run("repeat", "--install")
    assert smoke.secondary.read_bytes() == saved
    assert smoke.primary.read_bytes() == smoke.original


@pytest.mark.parametrize(
    "case", ["cuda", "cues", "language", "dll", "archive", "version", "primary"]
)
def test_failed_validation_cannot_publish_receipt(smoke, case):
    if case == "cuda":
        smoke.log = b"CPU only"
    elif case == "cues":
        smoke.cues = []
    elif case == "language":
        smoke.language = "ja"
    elif case == "dll":
        (smoke.primary.parent / "ggml-cuda.dll").write_bytes(b"changed")
    elif case == "primary":
        del smoke.receipt["model_sha256"]
        smoke.primary.write_text(json.dumps(smoke.receipt))
    else:
        key = "archive_sha256" if case == "archive" else "version"
        smoke.receipt[key] = "untrusted"
        smoke.primary.write_text(json.dumps(smoke.receipt))
    with pytest.raises((RuntimeError, ValueError)):
        smoke.run("probe", "--install")
    assert not smoke.secondary.exists()


def test_unpinned_turbo_never_invokes_cli(smoke):
    smoke.turbo.write_bytes(b"modified model")
    with pytest.raises(SystemExit):
        smoke.run("invalid", "--install")
    assert not (smoke.data / "invalid/native.log").exists()
    assert not smoke.secondary.exists()
    assert smoke.primary.read_bytes() == smoke.original


def test_conflicting_receipt_never_overwritten(smoke):
    smoke.secondary.write_bytes(b"conflict")
    with pytest.raises(FileExistsError):
        smoke.run("probe", "--install")
    assert smoke.secondary.read_bytes() == b"conflict"
    assert smoke.primary.read_bytes() == smoke.original


def test_fresh_archive_defaults_to_original_model_and_language(smoke, monkeypatch):
    archive = smoke.data / "runtime.zip"
    with zipfile.ZipFile(archive, "w") as package:
        for name in smoke.receipt["files"]:
            package.write(smoke.primary.parent / name, "Release/" + name)
    monkeypatch.setattr(setup, "ARCHIVE_SHA256", checksum(archive.read_bytes()))
    smoke.run("clean", archive=archive)
    result = json.loads((smoke.data / "clean/Release/nassav-cuda.json").read_text())
    assert result["model_sha256"] == checksum(b"test-large")
    assert result["language"] == "ja"
