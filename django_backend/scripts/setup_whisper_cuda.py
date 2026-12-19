"""Verify an official or previously installed CUDA runtime with one real model.

Usage (isolated subtitle Python): scripts/setup_whisper_cuda.py
  (--archive ABS_ZIP | --installed) --data ABS_ENGINE_DATA --sample ABS_PCM_WAV
  --output ABS_NEW_DIAGNOSTIC_DIR [--model large-v3|large-v3-turbo]
  [--language ja|zh|en] [--install]
The PCM sample must be 1–300s. CPU assets and user subtitles are never changed.
"""

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from nassav.subtitles.asr_backend import free_vram, gpu_lease, verified_runtime
from nassav.subtitles.runner import native_data_path

ARCHIVE_SHA256 = "106a2030eff8998e4ef320fe72e263a78449e9040386ee27c41ea80b001b601b"
MODEL_SHA256 = "d75795ecff3f83b5faa89d1900604ad8c780abd5739fae406de19f23ecd98ad1"
TURBO_SHA256 = "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2"
SOURCE = "https://github.com/ggml-org/whisper.cpp/releases/download/v1.9.1/whisper-cublas-12.4.0-bin-x64.zip"


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def extract_runtime(archive_path, candidate):
    candidate.mkdir()
    with zipfile.ZipFile(archive_path) as archive:
        for entry in archive.infolist():
            parts = Path(entry.filename).parts
            if len(parts) != 2 or parts[0] != "Release":
                continue
            name = parts[1]
            if name != "whisper-cli.exe" and not name.lower().endswith(".dll"):
                continue
            with archive.open(entry) as source, (candidate / name).open("wb") as target:
                shutil.copyfileobj(source, target)


def installed_receipt(release):
    _, receipt = verified_runtime(release)
    if (
        receipt.get("version") != "v1.9.1"
        or receipt.get("archive_sha256") != ARCHIVE_SHA256
        or receipt.get("model_sha256") not in (MODEL_SHA256, TURBO_SHA256)
    ):
        raise ValueError("Installed CUDA runtime is not the pinned official release")
    return receipt


def add_receipt(target, receipt, primary):
    """Publish complete bytes once, without replacing another process's receipt."""
    from nassav.subtitles.asr_backend import valid_model_receipt

    stream = tempfile.NamedTemporaryFile(dir=target.parent, delete=False)
    temporary = Path(stream.name)
    try:
        with stream:
            stream.write(json.dumps(receipt, indent=2).encode("utf-8"))
        try:
            # Windows rename fails if occupied, while POSIX rename replaces.
            if os.name == "nt":
                temporary.rename(target)
            else:
                os.link(temporary, target)
        except FileExistsError:
            if (
                target.is_symlink()
                or not target.is_file()
                or target.stat().st_size > 65536
            ):
                raise
            try:
                existing = json.loads(target.read_text(encoding="utf-8"))
            except ValueError as exc:
                raise FileExistsError("Conflicting CUDA model receipt") from exc
            if not valid_model_receipt(existing, primary, receipt["model_sha256"]):
                raise
    finally:
        temporary.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    runtime = parser.add_mutually_exclusive_group(required=True)
    runtime.add_argument("--archive", type=Path)
    runtime.add_argument("--installed", action="store_true")
    parser.add_argument(
        "--model", choices=("large-v3", "large-v3-turbo"), default="large-v3"
    )
    parser.add_argument("--language", choices=("ja", "zh", "en"), default="ja")
    for name in ("data", "sample", "output"):
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--install", action="store_true")
    args = parser.parse_args()
    args.output = args.output.resolve()
    if args.output.exists():
        parser.error("Use a new diagnostic output directory")
    data_root = args.data.resolve()
    destination = (data_root / "subtitle_tools/whisper-cuda/v1.9.1/Release").resolve()
    if not destination.is_relative_to(data_root) or args.output.is_relative_to(
        destination
    ):
        parser.error("Use a CUDA installation inside DataDir and separate diagnostics")
    primary = None
    if args.installed:
        primary = installed_receipt(destination)
    elif sha256(args.archive) != ARCHIVE_SHA256:
        parser.error("Official archive SHA-256 mismatch")
    model = data_root / "subtitle_tools/models" / f"ggml-{args.model}-q5_0.bin"
    digest = TURBO_SHA256 if args.model == "large-v3-turbo" else MODEL_SHA256
    if sha256(model) != digest:
        parser.error(f"Existing {args.model} Q5_0 model SHA-256 mismatch")
    from uav_downloader.core import paths

    data_path = native_data_path(data_root)
    paths.product_data_dir = lambda *a, **kw: data_path
    from uav_downloader.subtitles import engine
    from nassav.subtitles.recognition import install_whisper_timing_compatibility
    from nassav.subtitles.multilingual_asr import install_language

    _, duration = engine._validate_pcm16_wav(str(args.sample))
    if not 1 <= duration <= 300:
        parser.error("Smoke sample must be 1–300 seconds of PCM16 mono 16kHz audio")
    args.output.mkdir(parents=True)
    candidate = destination if args.installed else args.output / "Release"
    if not args.installed:
        extract_runtime(args.archive, candidate)
    install_whisper_timing_compatibility(engine)
    install_language(engine, args.language)
    shutil.copy2(args.sample, args.output / "island-00000.wav")
    command = engine._whisper_cli_batch_args(
        str(native_data_path(candidate) / "whisper-cli.exe"),
        str(native_data_path(model.parent) / model.name),
        ["island-00000.wav"],
    )
    command = [
        "-ojf" if value == "-oj" else value for value in command if value != "-np"
    ]
    lock_root = Path(
        os.environ.get("NYXIA_SUBTITLE_GPU_LOCK_DIR")
        or os.environ.get("NASSAV_SUBTITLE_GPU_LOCK_DIR")
        or Path(tempfile.gettempdir()) / "nassav-subtitle-gpu"
    )
    began = time.monotonic()
    with gpu_lease(lock_root, lambda: False):
        while free_vram() < 3072:
            if time.monotonic() - began > 120:
                raise TimeoutError("Insufficient VRAM; no models were unloaded")
            time.sleep(1)
        waited = time.monotonic() - began
        with (args.output / "native.log").open("wb") as log:
            result = subprocess.run(
                command,
                cwd=native_data_path(args.output),
                stdout=log,
                stderr=log,
                timeout=600,
                check=False,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
    if result.returncode:
        raise RuntimeError("Native CUDA inference failed; see native.log")
    evidence = (args.output / "native.log").read_text(
        encoding="utf-8", errors="replace"
    )
    if "using CUDA0 backend" not in evidence:
        raise RuntimeError("Native runtime did not confirm actual CUDA execution")
    payload = json.loads(
        (args.output / "island-00000.wav.json").read_text(encoding="utf-8")
    )
    cues = engine._parse_whisper_cli_payload(
        payload, engine.SpeechIsland(0, duration), duration
    )
    if not cues:
        raise ValueError("Use a known speech sample; no cues were validated")
    if sha256(model) != digest or (primary and installed_receipt(candidate) != primary):
        raise ValueError("CUDA assets changed during validation")
    receipt = {
        "schema": 1,
        "validated": True,
        "version": "v1.9.1",
        "source": SOURCE,
        "archive_sha256": ARCHIVE_SHA256,
        "model": args.model,
        "model_sha256": digest,
        "language": args.language,
        "files": primary["files"]
        if primary
        else {p.name: sha256(p) for p in sorted(candidate.iterdir())},
        "evidence": "using CUDA0 backend",
        "systeminfo": payload.get("systeminfo"),
        "sample_sha256": sha256(args.output / "island-00000.wav"),
        "sample_seconds": duration,
        "cues": len(cues),
        "wait_seconds": waited,
        "total_seconds": time.monotonic() - began,
        "note": "Observed compatibility; does not imply native sm_120 cubins or accuracy.",
    }
    report = (
        args.output / f"nassav-cuda-{digest}.json"
        if args.installed
        else candidate / "nassav-cuda.json"
    )
    report.write_text(json.dumps(receipt, indent=2), encoding="utf-8")
    if args.install and primary:
        add_receipt(destination / report.name, receipt, primary)
    elif args.install:
        if destination.exists():
            raise FileExistsError(
                "Existing CUDA assets preserved; select another DataDir"
            )
        destination.parent.mkdir(parents=True, exist_ok=True)
        staging = destination.with_name("Release.staging-" + str(os.getpid())).resolve()
        if not staging.is_relative_to(data_root):
            raise ValueError("CUDA staging path escapes DataDir")
        shutil.copytree(candidate, staging)
        staging.rename(destination)
    print(
        json.dumps(
            {
                "validated": True,
                "installed": args.install,
                "model": args.model,
                "language": args.language,
                "cues": len(cues),
                "receipt": str(report),
                "report": str(args.output),
            },
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    main()
