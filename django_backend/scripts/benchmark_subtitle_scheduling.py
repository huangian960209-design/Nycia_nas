"""Phase 6B private translation probes with projected ASR scheduling.

Subtitle Python: scripts/benchmark_subtitle_scheduling.py --baseline ABS_6A_DIR
 --sources ABS_5_8_RUNS --output ABS_NEW_DIR [--strategy serial grouped first]
One middle cue per 60/300/1800s fixture, full neighbors. No live ASR or publication.
"""

import argparse
import hashlib
import os
from pathlib import Path
import tempfile
import threading
import time

import requests

import diagnose_subtitle_phases as probe
from benchmark_subtitle_batch import PCM, digest, model_starts, peaks, read
from benchmark_subtitles import cues
from nassav.subtitles.asr_backend import gpu_lease
from nassav.subtitles.model_runtime import ScopedOllamaRuntime, SHARED_ENDPOINT
from nassav.subtitles.translation import (
    LARGE_MODEL,
    OllamaTranslationProvider,
    model_identity,
)


STRATEGIES = {
    "serial": ((60,), (300,), (1800,)),
    "grouped": ((60, 300, 1800),),
    "first": ((60,), (300, 1800)),
}


def evaluate(strategy, clips, measure):
    """Charge each group its ASR time first and release at the last job only."""
    groups, completed = [], []
    asr = measured = 0.0
    for group in STRATEGIES[strategy]:
        asr += sum(clips[s]["asr_s"] for s in group)
        report = measure(group)
        groups.append(report)
        measured += report["startup_s"]
        for job in report["jobs"]:
            measured += job["translation_s"]
            if job["seconds"] == group[-1]:
                measured += report["release_s"]
            completed.append(asr + measured)
    return {
        "strategy": strategy,
        "measured_translation_wall_s": measured,
        "estimated_completion_s": completed,
        "estimated_batch_s": completed[-1],
        "groups": groups,
    }


def load_clip(sources, seconds, baseline, identity):
    root = sources / f"installed-v3-{seconds}"
    source = root / "sample.ja.srt"
    sha = digest(source)
    proof = read(root / "sample.uav-subtitles.json")
    if (
        baseline["pcm_sha256"] != PCM[seconds]
        or read(root / "manifest.json")["audio_sha256"] != PCM[seconds]
        or sha != proof["tracks"]["ja"]["srt_sha256"]
        or baseline["model"]["digest"] != identity
        or baseline["asr_s"] <= 0
    ):
        raise ValueError(f"Invalid source or model provenance for {seconds}s")
    rows = cues(source)
    if len(rows) < 5:
        raise ValueError("Need two neighbors on each side")
    i = len(rows) // 2
    return {
        "srt_sha256": sha,
        "matches_6a_srt": sha == baseline["tracks"]["ja"],
        "asr_s": baseline["asr_s"],
        "id": rows[i]["id"],
        "text": rows[i]["text"],
        "neighbors": [rows[i + j]["text"] for j in (-2, -1, 1, 2)],
    }


def check_gpu(models, identity):
    if len(models) != 1 or not (
        models[0].get("digest") == identity
        and models[0].get("context_length") == 4096
        and models[0].get("size_vram", 0) >= models[0].get("size", 0) > 0
    ):
        raise ValueError("Expected the pinned P1/4096 model fully allocated to GPU")


def translate(clip, data, endpoint, identity, cancelled):
    with requests.Session() as session:
        provider = OllamaTranslationProvider(
            data,
            endpoint=endpoint,
            model=LARGE_MODEL,
            identity=identity,
            context=True,
            refine=True,
            session=session,
        )
        translated = provider.translate_one(
            clip["text"], clip["neighbors"], "zh-TW", cancelled
        )
        stats = provider.report()
        if (stats["draft_requests"], stats["refine_requests"]) != (1, 1):
            raise ValueError("Unexpected stage cache hit")
        return {
            "translated_sha256": hashlib.sha256(translated.encode()).hexdigest(),
            "http_requests": stats["http_requests"],
            "repeat_retries": stats["repeat_retries"],
        }


def measure_group(group, clips, root, identity, cancelled):
    lock_root = Path(
        os.environ.get("NYXIA_SUBTITLE_GPU_LOCK_DIR")
        or os.environ.get("NASSAV_SUBTITLE_GPU_LOCK_DIR")
        or Path(tempfile.gettempdir()) / "nassav-subtitle-gpu"
    )
    events, jobs = [], []
    server = root / f"server-{group[0]}"
    with gpu_lease(lock_root, cancelled, timeout=120) as wait:
        runtime = ScopedOllamaRuntime(server, events, parallel=1)
        try:
            endpoint = runtime.open(LARGE_MODEL, identity, cancelled)
            if (
                endpoint == SHARED_ENDPOINT
                or not runtime.process
                or runtime.endpoint != endpoint
            ):
                raise RuntimeError("Private Ollama unavailable")
            for seconds in group:
                began = time.perf_counter()
                with runtime.request_scope():
                    row = translate(
                        clips[seconds],
                        root / str(seconds),
                        endpoint,
                        identity,
                        cancelled,
                    )
                jobs.append(
                    dict(
                        row, seconds=seconds, translation_s=time.perf_counter() - began
                    )
                )
                models = probe.api("ps", endpoint)["models"]
                check_gpu(models, identity)
        finally:
            runtime.close()
    if not events[-1].get("process_released"):
        raise RuntimeError("Private server release not confirmed")
    log = (server / f"server-{os.getpid()}.log").read_bytes()
    return {
        "startup_s": events[0]["startup_seconds"],
        "release_s": events[-1]["release_seconds"],
        "unload_confirmed": events[-1]["unload_confirmed"],
        "gpu_lock_s": wait,
        "model_starts": model_starts(log, sum(j["http_requests"] for j in jobs)),
        "size_vram": models[0]["size_vram"],
        "jobs": jobs,
    }


def run_strategy(output, strategy, clips, identity):
    samples, stop = [], threading.Event()
    cancelled = (output / "cancel").exists

    def monitor():
        while not stop.is_set():
            samples.append(probe.system_sample())
            stop.wait(0.5)

    with tempfile.TemporaryDirectory(dir=output) as scratch:
        thread = threading.Thread(target=monitor, daemon=True)
        thread.start()
        try:
            result = evaluate(
                strategy,
                clips,
                lambda group: measure_group(
                    group, clips, Path(scratch), identity, cancelled
                ),
            )
        finally:
            stop.set()
            thread.join()
    result["peak"] = peaks(samples)
    probe.publish(output / f"{strategy}.json", result)
    print(
        strategy,
        "sample translation seconds",
        round(result["measured_translation_wall_s"], 3),
        flush=True,
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("baseline", "sources", "output"):
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument(
        "--strategy", nargs="+", choices=STRATEGIES, default=list(STRATEGIES)
    )
    args = parser.parse_args()
    identity = model_identity(LARGE_MODEL)
    clips = {
        s: load_clip(args.sources, s, read(args.baseline / f"cold-{s}.json"), identity)
        for s in PCM
    }
    if probe.api("ps")["models"]:
        raise RuntimeError("Shared Ollama busy")
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=False)
    probe.publish(
        output / "inputs.json",
        {
            "model_digest": identity,
            "samples": {
                s: {k: v for k, v in clip.items() if k not in ("text", "neighbors")}
                for s, clip in clips.items()
            },
            "method": "Measured private P1/4096 translation of one cue per job including startup and release. Estimated completion adds historical native ASR seconds. Excludes GPU lock, telemetry, probes and publishing; no live ASR.",
        },
    )
    for strategy in dict.fromkeys(args.strategy):
        run_strategy(output, strategy, clips, identity)


if __name__ == "__main__":
    main()
