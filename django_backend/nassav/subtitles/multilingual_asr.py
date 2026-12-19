"""Local speech routing for the pinned UAV runtime. One runner owns one engine."""

import re
from contextlib import contextmanager
from pathlib import Path

from .languages import WHISPER

SPEECH = ("ja", "zh", "en", "yue")
VERSION = "vad-lid-v1"


def install_language(engine, source):
    """Check the real language before delegating timing checks to the Japanese-only parser."""
    arguments, parse = engine._whisper_cli_batch_args, engine._parse_whisper_cli_payload
    engine._nyxia_language = source if source in ("ja", "zh", "en") else "auto"

    def args(*values, **kwargs):
        command = arguments(*values, **kwargs)
        command[command.index("-l") + 1] = engine._nyxia_language
        return command

    def checked(root, island, duration):
        params, result = root.get("params"), root.get("result")
        language = result.get("language") if isinstance(result, dict) else None
        expected = engine._nyxia_language
        if (
            not isinstance(params, dict)
            or params.get("language") != expected
            or params.get("translate") is not False
            or not isinstance(language, str)
            or not re.fullmatch("[a-z]{2,3}", language)
            or (expected != "auto" and language != expected)
        ):
            raise engine.SubtitleError("Whisper 回傳語言與辨識設定不符")
        # UAV b775a3e checks both fields against a literal before validating timestamps.
        # Never change the actual payload used by checkpoints or native alignment.
        return parse(
            dict(
                root,
                params=dict(params, language="ja"),
                result=dict(result, language="ja"),
            ),
            island,
            duration,
        )

    engine._whisper_cli_batch_args = args
    engine._parse_whisper_cli_payload = checked


def samples(regions):
    """Spread up to five bounded speech excerpts across the whole recording."""
    candidates = [(a, min(a + 12, b)) for a, b in regions if b - a >= 1]
    if not candidates:
        candidates = list(regions)
    count = min(5, len(candidates))
    if count <= 1:
        return candidates
    return [
        candidates[round(index * (len(candidates) - 1) / (count - 1))]
        for index in range(count)
    ]


def consensus(languages):
    known = set(languages).intersection(SPEECH)
    if len(known) > 1:
        return "mixed"
    if not known or any(lang not in SPEECH for lang in languages):
        return "und"
    return next(iter(known))


def choose_model(quality, language, installed, gpu):
    if quality != "auto":
        return quality
    if language == "ja":
        return "reazon"
    if language == "yue":
        return "sensevoice"
    if language == "zh":
        for key in ("sensevoice", "paraformer"):
            if key in installed:
                return key
    order = (
        ("quality", "balanced", "fast", "extreme")
        if gpu
        else ("balanced", "fast", "quality", "extreme")
    )
    return next(
        (key for key in order if key in installed),
        "sensevoice" if "sensevoice" in installed else "quality" if gpu else "fast",
    )


def available_models(engine, data):
    from . import sherpa_asr

    ready = {
        key
        for key in WHISPER
        if (
            Path(engine._cache_root())
            / "models"
            / engine.RECOGNITION_PROFILES[key].model_name
        ).is_file()
    }
    if sherpa_asr.available():
        ready.update(
            key
            for key in ("sensevoice", "paraformer")
            if sherpa_asr.installed(data, key)
        )
    return ready


@contextmanager
def override(engine, name, replacement):
    original = getattr(engine, name)
    setattr(engine, name, replacement)
    try:
        yield
    finally:
        setattr(engine, name, original)


def vad_only(engine, progress, cancelled):
    # Keep UAV's lock, runtime verification and Silero digest checks. No ASR
    # weights are needed for silence or for a sherpa-onnx transcription.
    with (
        engine._recognition_profile_scope(engine.RECOGNITION_PROFILES["fast"]),
        override(engine, "_prepare_whisper_model", lambda *args: ""),
    ):
        exe, _, vad = engine._prepare_runtime(progress, cancelled)
    return exe, vad


def detect(engine, model_key, exe, wav, regions, frames, progress, cancelled):
    from . import sherpa_asr

    excerpts = samples(regions)
    progress("detect_language", 0)
    if model_key == "sensevoice":
        results = sherpa_asr.recognize(
            engine,
            model_key,
            wav,
            excerpts,
            "auto",
            lambda stage, p: progress("detect_language", p),
            cancelled,
        )
        labels = [item.get("language", "und") for item in results]
        if len(results) < len(excerpts):
            labels.append("und")
    else:
        with engine._recognition_profile_scope(engine.RECOGNITION_PROFILES[model_key]):
            _, model, _ = engine._prepare_runtime(progress, cancelled)
        work = wav.parent
        command = [exe, "-m", model, "-ng", "-l", "auto", "-dl", "-oj", "-np"]
        paths = []
        for index, (a, b) in enumerate(excerpts):
            clip = work / f"language-{index}.wav"
            engine._slice_pcm16_wav(
                str(wav), str(clip), engine.SpeechIsland(a, b), frames
            )
            command.extend(["-f", clip.name])
            paths.append(clip.with_suffix(".wav.json"))
        progress("detect_language", 10)
        engine._run_process(
            command,
            str(work / "language.log"),
            cancelled,
            cwd=str(work),
            timeout_seconds=engine._whisper_timeout_seconds(
                sum(b - a for a, b in excerpts)
            ),
            heartbeat_callback=lambda: progress(
                "detect_language",
                10 + sum(p.is_file() for p in paths) * 85 // len(paths),
            ),
        )
        labels = []
        for path in paths:
            result = engine._strict_json_file(str(path)).get("result")
            labels.append(
                result.get("language", "und") if isinstance(result, dict) else "und"
            )
    progress("detect_language", 100)
    return consensus(labels)


def native_recognition(
    engine, key, language, wav, islands, windows, records, progress, cancelled
):
    """Use the existing GPU lease, per-window retries, token alignment and checkpoint store."""
    from .alignment import install_native_timestamps

    profile = engine.RECOGNITION_PROFILES["auto" if key == "reazon" else key]
    engine._nyxia_language = language if language in ("ja", "zh", "en") else "auto"
    actual = [key]

    def outcome(used, fallback):
        if fallback:
            actual[0] = used.key
            records[:] = [
                r for r in records if not r.get("alignment", "").startswith("reazon")
            ]

    def notify(stage, percent):
        progress("transcribe" if stage == "transcribe_ja" else stage, percent)

    install_native_timestamps(engine, records)
    with engine._recognition_profile_scope(profile):
        exe, model, vad = engine._prepare_runtime(progress, cancelled)
        with (
            override(engine, "_run_external_vad", lambda *a, **kw: islands),
            override(engine, "_build_recognition_windows", lambda *a, **kw: windows),
        ):
            engine._run_recognition(
                profile,
                exe,
                model,
                vad,
                str(wav),
                str(wav.parent / "native"),
                "",
                cancelled,
                progress_callback=notify,
                outcome_callback=outcome,
            )
    return actual[0]


def recognize(pipeline, backend, data, work, source, quality):
    from . import sherpa_asr

    engine, progress, cancelled = pipeline.engine, pipeline.progress, pipeline.cancelled
    progress("extract_audio", 0)
    wav = Path(work) / "speech.wav"
    engine._extract_audio(
        pipeline.video, str(wav), str(wav.with_suffix(".log")), cancelled
    )
    frames, duration = engine._validate_pcm16_wav(str(wav))
    pipeline.duration = duration
    exe, vad = vad_only(engine, progress, cancelled)
    islands = engine._run_external_vad(
        str(Path(exe).with_name("whisper-vad-speech-segments.exe")),
        vad,
        str(wav),
        str(work),
        cancelled,
        audio_duration=duration,
    )
    if not islands:
        return [], "und", None
    short = source in ("mixed", "auto") or quality in ("sensevoice", "paraformer")
    windows = engine._build_recognition_windows(
        islands,
        duration,
        **({"max_gap_seconds": 0.45, "max_speech_span_seconds": 12} if short else {}),
    )
    regions = [(w.start, w.end) for w in windows]
    if not regions:
        return [], "und", None
    installed = available_models(engine, data)
    gpu = backend.cuda is not None
    detected = source
    if source in ("auto", "mixed"):
        detector = (
            "sensevoice"
            if quality == "auto" and "sensevoice" in installed
            else choose_model(quality, "und", installed, gpu)
        )
        detected = detect(
            engine, detector, exe, wav, regions, frames, progress, cancelled
        )
        # One short sample cannot justify locking an entire movie to a specialist.
        if source == "mixed" or len(samples(regions)) < 2 and detected == "ja":
            detected = "mixed" if source == "mixed" else "und"
    key = choose_model(quality, detected, installed, gpu)
    engine._nyxia_live_report = {"detected_language": detected, "recognizer": key}
    language = (
        source
        if source not in ("auto", "mixed")
        else "ja"
        if key == "reazon"
        else "zh"
        if key == "paraformer"
        else "auto"
    )
    progress("transcribe", 0)
    if key in ("sensevoice", "paraformer"):
        records = sherpa_asr.recognize(
            engine, key, wav, regions, language, progress, cancelled
        )
    else:
        records = []
        key = native_recognition(
            engine, key, language, wav, islands, windows, records, progress, cancelled
        )
    for record in records:
        label = record.get("language") if language == "auto" else language
        record["language"] = label if label in SPEECH else "und"
    if source in ("auto", "mixed") and records:
        detected = consensus([r["language"] for r in records])
    return records, detected, key


def repair_candidates(records, suspicious):
    flagged = {index for index, _, _ in suspicious}
    result = []
    for i, record in enumerate(records):
        start, end = record["start"], record["end"]
        probabilities = [
            unit["probability"]
            for unit in record.get("units", [])
            if type(unit.get("probability")) in (float, int)
            and 0 <= unit["probability"] <= 1
        ]
        low = len(probabilities) >= 2 and sum(probabilities) / len(probabilities) < 0.35
        if (
            (low or i in flagged)
            and 0 < end - start <= 30
            and record["language"] in ("ja", "en", "zh")
        ):
            result.append((i, start, end))
    return result[:12]


def repair(pipeline, work, records, candidates):
    """Decode only suspect phrases. Keep untouched ASR evidence and absolute bounds."""
    engine, progress, cancelled = pipeline.engine, pipeline.progress, pipeline.cancelled
    wav = Path(work) / "speech.wav"
    frames, _ = engine._validate_pcm16_wav(str(wav))
    result = list(records)
    with engine._recognition_profile_scope(engine.RECOGNITION_PROFILES["extreme"]):
        exe, model, _ = engine._prepare_runtime(progress, cancelled)
    for number, (index, start, end) in enumerate(candidates):
        pipeline.check_cancel()
        progress("rerecognize", int(number * 100 / len(candidates)))
        language = records[index]["language"]
        name = f"island-{number:05d}.wav"
        duration = engine._slice_pcm16_wav(
            str(wav), str(Path(work) / name), engine.SpeechIsland(start, end), frames
        )
        with override(engine, "_nyxia_language", language):
            (payload,) = engine._run_whisper_cli_batch(
                exe,
                model,
                str(work),
                [name],
                number,
                cancelled,
                batch_audio_seconds=duration,
            )
            # The native parser also appends evidence for the temporary slice.
            count = len(records)
            try:
                parsed = engine._parse_whisper_cli_payload(
                    payload, engine.SpeechIsland(start, end), duration
                )
            finally:
                del records[count:]
        text = " ".join(c.text for c in parsed).strip()
        if (
            text
            and text != records[index]["text"]
            and not re.search(r"(.{2,12})\1{3,}", text)
        ):
            result[index] = dict(
                start=start,
                end=end,
                text=text,
                language=language,
                alignment="segment-only",
            )
    progress("rerecognize", 100)
    return result
