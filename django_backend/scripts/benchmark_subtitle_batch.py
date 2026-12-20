"""Phase 6A complete subtitle Runner, isolated single-worker FIFO and recovery.

Subtitle Python: scripts/benchmark_subtitle_batch.py --samples ABS_PHASE12
 --models ABS_ENGINE_DATA --output ABS_NEW_REPORT [--suite single|translation|batch|all]
Internal --child forwards isolated flags to the production Runner.
"""

import argparse
from contextlib import closing
import hashlib
from itertools import zip_longest
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time

import diagnose_subtitle_phases as probe
from benchmark_subtitles import cues


def run_batch(jobs, execute, *, queued, clock=time.perf_counter):
    """Queue together or submit after the previous job exits. One local consumer."""
    rows = []
    began = clock()
    for job in jobs:
        start = clock()
        row = execute(job)
        finish = clock()
        rows.append(
            dict(
                row,
                queue_s=start - began if queued else 0,
                service_s=finish - start,
                finished_s=finish - began,
            )
        )
    return {"batch_s": clock() - began, "jobs": rows}


def asr_metrics(asr):
    events = asr["events"]
    plans = [e for e in events if e.get("phase") == "checkpoint_plan"]
    servers = [e for e in events if e.get("phase") == "model_runtime"]
    releases = [e for e in events if e.get("phase") == "model_release"]
    if (
        len(servers) != len(releases)
        or not all(e["owned"] for e in servers)
        or not all(e["process_released"] for e in releases)
    ):
        raise ValueError("Expected released private Ollama servers")
    native = asr["performance"]["native"]
    if asr.get("fallback_reason") or any(not n["cuda_confirmed"] for n in native):
        raise ValueError("Native CUDA inference unconfirmed")
    return {
        "windows": sum(e["windows"] for e in plans),
        "checkpoint_hits": sum(e["hits"] for e in plans),
        "asr_starts": len(native),
        "asr_s": sum(n["wall_seconds"] for n in native),
        "asr_load_s": sum(n["internal_ms"]["load"] for n in native) / 1000,
        "gpu_lock_s": sum(
            e["wait_seconds"]
            if e.get("phase") == "translation"
            else e.get("gpu_lock_wait_seconds", 0)
            for e in events
        ),
        "vram_probe_s": sum(e.get("vram_probe_wait_seconds", 0) for e in events),
        "vram_checks": [
            {
                "phase": e.get("phase", "asr"),
                "free_mib": e.get("vram_available_mib"),
                "budget": e["vram_budget"],
                "allocation": e.get("model_allocation"),
            }
            for e in events
            if "vram_budget" in e
        ],
        "server_starts": len(servers),
        "translation_leases": sum(e.get("phase") == "translation" for e in events),
        "startup_s": sum(e["startup_seconds"] for e in servers),
        "release_s": sum(e["release_seconds"] for e in releases),
        "unload_receipts": sum(bool(e.get("unload_confirmed")) for e in releases),
    }


def seed_partial(original, resume, *, missing_window=True):
    """Simulate two interrupted commits and optionally one missing ASR window."""
    resume.mkdir()
    folder = "recognition-windows"
    # Keys include a fresh model path. Omit the most recently published
    # checkpoint, as in a tail interruption, regardless of key ordering.
    windows = sorted(
        (original / folder).glob("*.json"), key=lambda p: p.stat().st_mtime_ns
    )
    if len(windows) < 2:
        raise ValueError("Need multiple ASR checkpoints")
    (resume / folder).mkdir()
    for window in windows[:-1] if missing_window else windows:
        shutil.copyfile(window, resume / folder / window.name)
    name = "context-translations.sqlite3"
    with (
        closing(
            sqlite3.connect((original / name).as_uri() + "?mode=ro", uri=True)
        ) as src,
        closing(sqlite3.connect(resume / name)) as dest,
    ):
        src.backup(dest)
        # Only accept the known single-provider insertion order. Do not derive
        # production cache keys or assume that an arbitrary historic DB is ordered.
        tail = dest.execute(
            "SELECT key FROM translations ORDER BY rowid DESC LIMIT 6"
        ).fetchall()
        kinds = [key.split("-", 1)[0] if ":" in key else "final" for (key,) in tail]
        if kinds != ["final", "refine", "draft"] * 2:
            raise ValueError("Expected two complete translation stages")
        with dest:
            dest.executemany(
                "DELETE FROM translations WHERE key=?", [tail[0], tail[1], tail[3]]
            )


def verify_replay(row, *, partial, missing_window=True):
    cache = row["cache"]
    if not partial and (row["server_starts"] or row["translation_leases"]):
        raise ValueError("Full cache replay reserved translation resources")
    asr_requests = int(partial and missing_window)
    translation_requests = int(partial)
    if (
        row["checkpoint_hits"] <= 0
        or row["windows"] - row["checkpoint_hits"] != asr_requests
        or row["asr_starts"] != asr_requests
        or cache["http_requests"] != translation_requests
        or cache["final_hits"] <= 0
        or cache["final_misses"] != 2 * translation_requests
    ):
        raise ValueError("Unexpected replay work or missing cache hits")
    if partial and (
        cache["draft_hits"],
        cache["refine_hits"],
        cache["draft_requests"],
        cache["refine_requests"],
    ) != (2, 1, 0, 1):
        raise ValueError("Expected two drafts and one review to be reused")


PCM = {
    60: "716a99dcba251d9cb8b02911f5d3473c63f34d4175cf37f1fa827b6f3c944d1c",
    300: "e56bc248c69405de1af71fffc2c0b18f3fb54b02e5308b0508640324c28d8e77",
    1800: "a3387e46bd58fe8260f1efead2b3e19b3a50bfa553de398f670bd673a4fee2e7",
}


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def fixed_sample(samples, seconds):
    sample = samples / f"{seconds}-cold/sample.wav"
    if digest(sample) != PCM[seconds]:
        raise ValueError(f"Unexpected Phase 1/2 PCM for {seconds}s")
    return sample


def model_starts(log, requests):
    starts = log.count(b'msg="starting llama-server"')
    loaded = log.count(b'msg="loaded runners"')
    if starts != loaded or (requests and not loaded):
        return None  # format differs or missing evidence
    return loaded


def track_hashes(work, mode):
    tracks = {}
    timeline = None
    for lang in ("ja", "zh-TW", "en") if mode == "all" else ("ja", "zh-TW"):
        path = work / f"sample.{lang}.srt"
        stamps = [(cue["id"], cue["timing"]) for cue in cues(path)]
        if not stamps or (timeline is not None and stamps != timeline):
            raise ValueError(f"Missing or inconsistent {lang} timeline")
        timeline = stamps
        tracks[lang] = digest(path)
    return tracks


def replay_diff(cold, resumed, languages):
    """Count differing positions without retaining subtitle content or timestamps."""
    changes = {}
    for lang in languages:
        name = f"sample.{lang}.srt"
        before, after = cues(cold / name), cues(resumed / name)
        changes[lang] = {
            field: sum(
                a.get(field) != b.get(field)
                for a, b in zip_longest(before, after, fillvalue={})
            )
            for field in ("timing", "text")
        }
    return changes


def peaks(samples):
    gpu = []
    for point in samples:
        query = point["gpu"]
        if query["exit_code"] == 0:
            values = query["stdout"].split(",")
            if len(values) == 2 and all(v.strip().isdigit() for v in values):
                gpu.append(tuple(map(int, values)))
    return {
        "ram_bytes": max((p["system_ram_used_bytes"] for p in samples), default=None),
        "gpu_pct": max((g[0] for g in gpu), default=None),
        "vram_mib": max((g[1] for g in gpu), default=None),
        "gpu_samples": len(gpu),
    }


def private_only(runtime, logs):
    original = runtime.open

    def checked(self, *args, **kwargs):
        log = self.root / f"server-{os.getpid()}.log"
        offset = log.stat().st_size if log.exists() else 0
        endpoint = original(self, *args, **kwargs)
        if not self.process or self.endpoint != endpoint:
            raise RuntimeError("Benchmark needs a private Ollama instance")
        logs.append((log, offset))
        return endpoint

    runtime.open = checked


def require_private_requests(provider):
    """A shared resident can bypass runtime.open, even after an idle precheck."""
    from nassav.subtitles.translation import ENDPOINT

    original = provider.request

    def checked(self, *args, **kwargs):
        if self.endpoint == ENDPOINT:
            raise RuntimeError("Benchmark needs a private Ollama instance")
        return original(self, *args, **kwargs)

    provider.request = checked


def child(arguments):
    logs = []

    def prepare(engine):
        from nassav.subtitles.model_runtime import ScopedOllamaRuntime
        from nassav.subtitles.translation import OllamaTranslationProvider

        private_only(ScopedOllamaRuntime, logs)
        require_private_requests(OllamaTranslationProvider)
        # Classify by actual phase, including retry prompts. The production
        # provider runs serially in this dedicated child.
        stage = OllamaTranslationProvider.stage_result

        def timed_stage(self, phase, *args, **kwargs):
            probe.translation_stage = lambda _: phase
            return stage(self, phase, *args, **kwargs)

        OllamaTranslationProvider.stage_result = timed_stage

    probe.child(arguments, prepare_engine=prepare)
    work = Path(arguments[arguments.index("--work") + 1])
    text = b""
    for path, offset in logs:
        with path.open("rb") as stream:
            stream.seek(offset)
            text += stream.read()
    requests = read(work / "measurements.json")["counts"].get("translation_requests", 0)
    probe.publish(work / "starts.json", model_starts(text, requests))


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def measurements(result, metrics):
    cache = result["translation_cache"]
    if metrics["counts"].get("translation_requests", 0) != cache["http_requests"]:
        raise ValueError("Inconsistent translation request count")
    stages = metrics["inclusive_seconds"]
    events = metrics["ollama_events"]
    model = events[0]["allocation"]["models"][0] if events else {}
    return {
        **asr_metrics(result["asr"]),
        "cache": cache,
        "runner_s": metrics["total_seconds"],
        "draft_s": stages.get("draft", 0),
        "refine_s": stages.get("refine", 0),
        "ollama_load_s": sum(e["load_duration"] for e in events) / 1e9,
        "model": {
            k: model.get(k) for k in ("digest", "size", "size_vram", "context_length")
        },
    }


def matrix(suite, output, execute):
    with tempfile.TemporaryDirectory(dir=output) as scratch:
        root = Path(scratch).resolve()
        if suite in ("all", "single", "translation"):
            data = root / "single"
            single = run_batch(
                [60], lambda s: execute("single", s, "all", data), queued=False
            )
            probe.publish(output / "single.json", single)
            replay = run_batch(
                [60], lambda s: execute("single-full", s, "all", data), queued=False
            )
            probe.publish(output / "single-full.json", replay)
            if single["jobs"][0]["tracks"] != replay["jobs"][0]["tracks"]:
                raise ValueError("Full replay changed multilingual subtitles")
            # V2 checkpoint identity includes the resolved model pathname.
            # Preserve that path while keeping the cold results untouched.
            snapshot = root / "snapshot"
            data.rename(snapshot)
            case = "translation" if suite == "translation" else "partial"
            seed_partial(snapshot, data, missing_window=case == "partial")
            partial = run_batch(
                [60], lambda s: execute(case, s, "all", data), queued=False
            )
            probe.publish(output / f"{case}.json", partial)
            if single["jobs"][0]["tracks"] != partial["jobs"][0]["tracks"]:
                probe.publish(
                    output / f"{case}-diff.json",
                    replay_diff(
                        root / "single-60",
                        root / f"{case}-60",
                        partial["jobs"][0]["tracks"],
                    ),
                )
                raise ValueError("Recovered subtitles differ from cold output")
        if suite in ("all", "batch"):

            def cold(s):
                return execute("cold", s, "zh", root / str(s))

            def full(s):
                return execute("full", s, "zh", root / str(s))

            queued = run_batch(PCM, cold, queued=True)
            probe.publish(output / "queued.json", queued)
            sequential = run_batch(PCM, full, queued=False)
            probe.publish(output / "sequential.json", sequential)
            for before, after in zip(queued["jobs"], sequential["jobs"], strict=True):
                if before["tracks"] != after["tracks"]:
                    raise ValueError("Full replay changed subtitle text or timing")


def link_assets(tools, data):
    target = data / "subtitle_tools"
    if target.exists():
        return
    for relative in ("models/ggml-large-v3-q5_0.bin", "models/ggml-silero-v6.2.0.bin"):
        (target / relative).parent.mkdir(parents=True, exist_ok=True)
        os.link(tools / relative, target / relative)
    shutil.copytree(
        tools / "whisper/v1.9.1", target / "whisper/v1.9.1", copy_function=os.link
    )


def execute(args, case, seconds, mode, data):
    name = f"{case}-{seconds}"
    tools = args.models / "subtitle_tools"
    link_assets(tools, data)
    work = data.parent / name
    work.mkdir()
    audio = work / "sample.wav"
    shutil.copyfile(fixed_sample(args.samples, seconds), audio)
    command = [
        sys.executable,
        "-u",
        __file__,
        "--child",
        "--video",
        str(audio),
        "--work",
        str(work),
        "--data",
        str(data),
        "--mode",
        mode,
        "--quality",
        "extreme",
        "--translation",
        "hy-mt3-7b",
        "--context",
        "yes",
        "--refine",
        "yes",
        "--rerecognize",
        "yes",
        "--asr-backend",
        "cuda",
        "--model-lifecycle",
        "dynamic",
        "--cuda-runtime",
        str(tools / "whisper-cuda/v1.9.1/Release"),
    ]
    print(name, "starting", flush=True)
    samples = []
    with (
        (work / "run.log").open("wb") as log,
        subprocess.Popen(
            command,
            stdout=log,
            stderr=log,
            creationflags=probe.FLAGS,
            env=dict(os.environ, OLLAMA_NUM_PARALLEL="1", PYTHONUTF8="1"),
        ) as process,
    ):
        deadline = time.monotonic() + 900
        while process.poll() is None:
            if time.monotonic() > deadline:
                (work / "cancel").touch()
                try:
                    process.wait(timeout=150)
                except subprocess.TimeoutExpired:
                    process.kill()
                raise TimeoutError(name)
            samples.append(probe.system_sample())
            try:
                process.wait(timeout=0.5)
            except subprocess.TimeoutExpired:
                pass
    if process.returncode or not (work / "result.json").is_file():
        shutil.copyfile(work / "run.log", args.output / f"{name}.failed.log")
        raise RuntimeError(f"Runner failed in {name}, see private failure log")
    result = read(work / "result.json")
    if result.get("error") or result.get("no_speech"):
        raise ValueError(f"Runner rejected {name}: {result.get('error', 'no speech')}")
    row = {
        "case": name,
        "mode": mode,
        "pcm_sha256": PCM[seconds],
        **measurements(result, read(work / "measurements.json")),
        "model_starts": read(work / "starts.json"),
        "peak": peaks(samples),
        "tracks": track_hashes(work, mode),
    }
    probe.publish(args.output / f"{name}.json", row)
    if case in ("partial", "translation", "full", "single-full"):
        verify_replay(
            row,
            partial=case in ("partial", "translation"),
            missing_window=case == "partial",
        )
    elif (
        not row["asr_starts"]
        or not row["cache"]["refine_requests"]
        or row["checkpoint_hits"]
        or row["cache"]["final_hits"]
    ):
        raise ValueError(f"Expected cold ASR and translation in {name}")
    print(
        name,
        round(row["runner_s"], 3),
        "seconds",
        row["cache"]["http_requests"],
        "requests",
        flush=True,
    )
    return row


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for flag in ("samples", "models", "output"):
        parser.add_argument("--" + flag, type=Path)
    parser.add_argument(
        "--suite", choices=("single", "translation", "batch", "all"), default="all"
    )
    parser.add_argument("--child", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    if args.child:
        child(args.child)
        return
    if not all((args.samples, args.models, args.output)):
        parser.error("--samples, --models and --output are required")
    args.output = args.output.resolve()
    args.models = args.models.resolve()
    args.output.mkdir(parents=True, exist_ok=False)
    if probe.api("ps")["models"]:
        raise RuntimeError("Shared Ollama busy; baseline deferred")
    matrix(args.suite, args.output, lambda *job: execute(args, *job))


if __name__ == "__main__":
    main()
