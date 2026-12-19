"""Compare local ASR runners on bounded mono PCM samples. No remote inference.

uv run python scripts/benchmark_subtitle_languages.py --output NEW_REPORT.json
  --models balanced sensevoice paraformer [--runtime PYTHON] [--data MODEL_CACHE]
  [--samples FOLDER] [--cases zh-TW zh en ja yue mixed silence quiet music wrong long]
  [--auto] [--timeout 900]
Use prepared models only. The normal runner may download a missing selected model.
Samples are read-only. The report contains recognition text; keep it private.
"""

import argparse
import hashlib
import json
import math
import os
import re
import subprocess
import sys
import tempfile
import time
import unicodedata
import wave
from array import array
from pathlib import Path

from opencc import OpenCC

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))
from nassav.subtitles.languages import ASR_LANGUAGES
from nassav.subtitles.metrics import character_error_rate, timing_error, word_error_rate
from scripts.benchmark_subtitles import cues, peak_memory
from scripts.diagnose_subtitle_phases import system_sample

RATE = 16000
DEFAULT_CASES = ("zh-TW", "zh", "en", "ja", "yue", "mixed", "silence", "quiet", "music")
SCRIPT = OpenCC("t2s")


def cer(reference, hypothesis, case):
    def normalize(text):
        text = unicodedata.normalize("NFKC", text).casefold()
        if case not in ("ja", "en"):
            text = SCRIPT.convert(text)
        return "".join(char for char in text if char.isalnum())

    return character_error_rate(normalize(reference), normalize(hypothesis))


def read_utterance(path):
    with wave.open(str(path), "rb") as stream:
        if stream.getparams()[:3] != (1, 2, RATE) or stream.getnframes() > 60 * RATE:
            raise ValueError(f"{path.name}: expected mono 16 kHz PCM16, max 60 s")
        pcm = stream.readframes(stream.getnframes())
    samples = array("h", pcm)
    peak = max(map(abs, samples), default=0)
    if not peak:
        raise ValueError(f"{path.name}: reference utterance is silent")
    # Approximate boundaries independently of the engine's speech detector.
    frame = RATE // 50
    active = [
        i
        for i in range(0, len(samples), frame)
        if max(map(abs, samples[i : i + frame])) >= 0.03 * peak
    ]
    return pcm, (active[0] / RATE, min(len(samples), active[-1] + frame) / RATE)


def make_case(folder, name):
    if name == "silence":
        return {
            "pcm": bytes(RATE * 2 * 6),
            "reference": "",
            "spans": [],
            "source": "zh",
        }
    references = json.loads(
        (folder / "references.json").read_text(encoding="utf-8-sig")
    )
    if name in ("mixed", "long"):
        names = ["zh-TW", "en", "ja"]
        source = "mixed" if name == "mixed" else "auto"
    else:
        names = ["zh-TW" if name in ("quiet", "music", "wrong") else name]
        source = "en" if name == "wrong" else names[0].split("-")[0]
    parts, spans = [], []
    offset = 0.0
    for lang in names:
        if parts:
            gap = 900 if name == "long" else 1
            parts.append(bytes(gap * RATE * 2))
            offset += gap
        audio, (start, end) = read_utterance(folder / f"{lang}.wav")
        spans.append((offset + start, offset + end))
        parts.append(audio)
        offset += len(audio) / (2 * RATE)
    pcm = b"".join(parts)
    if name in ("music", "quiet"):
        samples = array("h", pcm)
        for index, value in enumerate(samples):
            if name == "quiet":
                samples[index] = round(value / 32)
            else:
                # Deterministic melodic accompaniment under the clean reference.
                frequency = (262, 330, 392, 523, 392, 330)[index * 3 // RATE % 6]
                tone = 1400 * math.sin(math.tau * index * frequency / RATE)
                samples[index] = max(-32768, min(32767, round(value + tone)))
        pcm = samples.tobytes()
    return {
        "pcm": pcm,
        "reference": " ".join(references[lang] for lang in names),
        "spans": spans,
        "source": source,
    }


def seconds(stamp):
    h, m, s = stamp.replace(",", ".").split(":")
    return int(h) * 3600 + int(m) * 60 + float(s)


def execute(command, log, timeout):
    peaks = {
        "runner_peak_bytes": None,
        "system_ram_peak_bytes": None,
        "system_vram_peak_mib": None,
    }
    samples = 0

    def record(key, value):
        if value is not None:
            peaks[key] = max(peaks[key] or 0, value)

    started = time.monotonic()
    with (
        log.open("wb") as output,
        subprocess.Popen(command, stdout=output, stderr=output) as child,
    ):
        try:
            while child.poll() is None:
                if time.monotonic() - started >= timeout:
                    raise TimeoutError("Benchmark runner timed out")
                if os.name == "nt":
                    record("runner_peak_bytes", peak_memory(child.pid))
                    try:
                        system = system_sample()
                        record("system_ram_peak_bytes", system["system_ram_used_bytes"])
                        gpu = system["gpu"]["stdout"].strip()
                        if re.fullmatch(r"\d+,\s*\d+", gpu):
                            record("system_vram_peak_mib", int(gpu.split(",")[1]))
                        samples += 1
                    except (OSError, subprocess.TimeoutExpired):
                        pass
                try:
                    child.wait(timeout=0.25)
                except subprocess.TimeoutExpired:
                    continue
        finally:
            if child.poll() is None:
                (log.parent / "cancel").touch()
                try:
                    child.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    child.kill()
    return {
        "elapsed_s": round(time.monotonic() - started, 3),
        "exit": child.returncode,
        "system_samples": samples,
        **peaks,
    }


def run(args, work, case, sample, model, source):
    video = work / "sample.wav"
    with wave.open(str(video), "wb") as stream:
        stream.setparams((1, 2, RATE, 0, "NONE", ""))
        stream.writeframes(sample["pcm"])
    command = [
        str(args.runtime),
        "-u",
        str(BACKEND / "nassav/subtitles/runner.py"),
        "--video",
        str(video),
        "--data",
        str(args.data.resolve()),
        "--work",
        str(work),
        "--source-language",
        source,
        "--quality",
        model,
        "--mode",
        "source",
        "--asr-backend",
        "cpu",
        "--operation",
        "regenerate",
    ]
    row = execute(command, work / "runner.log", args.timeout)
    receipt = work / "result.json"
    if row["exit"] or not receipt.is_file():
        row["error"] = (work / "runner.log").read_text(
            encoding="utf-8", errors="replace"
        )[-750:]
        return row
    result = json.loads(receipt.read_text(encoding="utf-8"))
    if result.get("error"):
        row["error"] = result["error"]
        return row
    entries = cues(video.with_suffix(".source.srt"))
    if not entries and not result.get("no_speech"):
        row["error"] = "Missing source track"
        return row
    hypothesis = " ".join(cue["text"] for cue in entries)
    observed = [tuple(map(seconds, cue["timing"].split(" --> "))) for cue in entries]
    duration = len(sample["pcm"]) / (2 * RATE)
    row.update(
        duration_s=duration,
        rtf=round(row["elapsed_s"] / duration, 4),
        no_speech=result.get("no_speech"),
        detected=result.get("detected_language"),
        languages=result.get("language_counts", {}),
        recognizer=result.get("recognizer"),
        cache_hit=result.get("asr_cache_hit"),
        window_hits=sum(
            item["hits"]
            for item in result.get("asr", {}).get("events", [])
            if item.get("phase") == "checkpoint_plan"
        ),
        cer=cer(sample["reference"], hypothesis, case) if sample["reference"] else None,
        wer=word_error_rate(sample["reference"], hypothesis) if case == "en" else None,
        timing=timing_error(sample["spans"], observed),
        cues=entries,
    )
    return row


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--runtime",
        type=Path,
        default=BACKEND
        / ".subtitle-venv"
        / ("Scripts/python.exe" if os.name == "nt" else "bin/python"),
    )
    parser.add_argument(
        "--data", type=Path, default=BACKEND / "resource/subtitle-engine"
    )
    parser.add_argument("--samples", type=Path)
    parser.add_argument("--models", nargs="+", required=True, choices=ASR_LANGUAGES)
    parser.add_argument(
        "--cases",
        nargs="+",
        default=DEFAULT_CASES,
        choices=(*DEFAULT_CASES, "long", "wrong"),
    )
    parser.add_argument("--auto", action="store_true")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--timeout", type=int, default=900)
    args = parser.parse_args()
    if args.output.exists() or args.timeout < 1:
        parser.error("Use a new output filename and positive timeout")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    rows = []
    for case in args.cases:
        sample = make_case(args.samples or args.data / "test-audio", case)
        source = "auto" if args.auto and case != "wrong" else sample["source"]
        for model in args.models:
            row = {
                "case": case,
                "model": model,
                "source": source,
                "pcm_sha256": hashlib.sha256(sample["pcm"]).hexdigest(),
                "expected": sample["reference"],
                "reference_spans": sample["spans"],
            }
            if source not in ASR_LANGUAGES[model]:
                row["skipped"] = "unsupported source"
            else:
                with tempfile.TemporaryDirectory(prefix="nyxia-asr-") as path:
                    row.update(run(args, Path(path), case, sample, model, source))
            rows.append(row)
            args.output.write_text(
                json.dumps(rows, ensure_ascii=False, indent=2), encoding="utf-8"
            )
            print(
                case,
                model,
                row.get(
                    "skipped", "failed" if "error" in row else row.get("elapsed_s")
                ),
                flush=True,
            )
    return int(any("error" in row for row in rows))


if __name__ == "__main__":
    raise SystemExit(main())
