"""Publish multilingual sidecars from immutable local recognition evidence."""

import hashlib
import json
from collections import Counter
from contextlib import nullcontext
from dataclasses import asdict
from pathlib import Path

from . import multilingual_asr as asr
from . import postprocess, translation
from .advanced import LARGE_SHA256, suspicious_indices
from .languages import LOCAL_PAIRS, OUTPUTS, outputs, validate_request
from .pipeline import VERSION, cache_layers, digest, owned
from .presentation import finish_cues
from .segmentation import SubtitleSegmenter, SubtitleTimingValidator

SOURCE = "source"


def install_tracks(engine):
    """UAV's reader and writer whitelist only ja/en/zh-TW and discard Nyxia metadata."""
    paths = engine.subtitle_paths
    load = engine._load_subtitle_provenance

    def extended(video):
        result = paths(video)
        for lang in OUTPUTS:
            result.setdefault(lang, str(Path(video).with_suffix(f".{lang}.srt")))
        return result

    def read(path):
        original = load(path)
        file = Path(path)
        if (
            not file.is_file()
            or file.stat().st_size > engine.MAX_SUBTITLE_PROVENANCE_BYTES
        ):
            return original
        try:
            value = json.loads(file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return original
        if (
            not isinstance(value, dict)
            or value.get("kind") != original["kind"]
            or value.get("schema") != original["schema"]
            or not isinstance(value.get("tracks"), dict)
        ):
            return original
        for key, entry in value["tracks"].items():
            if key in OUTPUTS and isinstance(entry, dict):
                original["tracks"][key] = entry
        original.update(
            {key: val for key, val in value.items() if key.startswith("nassav_")}
        )
        return original

    def write(path, value):
        payload = engine._empty_subtitle_provenance()
        payload["tracks"] = {
            key: entry
            for key, entry in value["tracks"].items()
            if key in OUTPUTS and isinstance(entry, dict)
        }
        payload.update(
            {key: val for key, val in value.items() if key.startswith("nassav_")}
        )
        text = json.dumps(
            payload,
            sort_keys=True,
            ensure_ascii=False,
            allow_nan=False,
            separators=(",", ":"),
        )
        if len(text.encode("utf-8")) > engine.MAX_SUBTITLE_PROVENANCE_BYTES:
            raise ValueError("字幕來源資訊過大")
        engine._atomic_write_text(path, text)

    engine.subtitle_paths = extended
    engine._load_subtitle_provenance = read
    engine._save_subtitle_provenance = write


def signature(value):
    return hashlib.sha256(
        json.dumps(value, ensure_ascii=False, allow_nan=False, sort_keys=True).encode()
    ).hexdigest()


def model_version(engine, key):
    from .sherpa_asr import PROVIDERS

    if key in PROVIDERS:
        return PROVIDERS[key].metadata()
    return engine.RECOGNITION_PROFILES["auto" if key == "reazon" else key].model_sha256


def identity(engine, args, key):
    return signature(
        [
            asr.VERSION,
            args.source_language,
            args.quality,
            key,
            model_version(engine, key),
            engine.WHISPER_VERSION,
            engine.VAD_MODEL_SHA256,
            args.asr_backend,
            args.rerecognize,
            LARGE_SHA256 if args.rerecognize == "yes" else None,
        ]
    )


def load_cache(pipeline, args):
    path = pipeline.cache_path
    engine, video = pipeline.engine, pipeline.video
    if (
        args.operation != "regenerate"
        and path.is_file()
        and owned(engine, video, SOURCE)
    ):
        try:
            cache = postprocess.load_bounded(path)
            if (
                cache["version"] == VERSION
                and cache["media"] == pipeline.media
                and cache["source_track"] == SOURCE
                and cache["source_sha256"]
                == digest(engine.subtitle_paths(video)[SOURCE])
                and cache["layers"]
                == cache_layers(cache["records"], cache["source_segments"])
                and (
                    args.operation == "retranslate"
                    or cache["asr_signature"]
                    == identity(engine, args, cache["recognizer"])
                )
            ):
                return cache
        except (ValueError, TypeError, KeyError, OSError):
            pass
    if args.operation == "retranslate":
        raise ValueError("重新翻譯需要同一影片的原文字幕與有效辨識快取，不會重跑辨識")
    return None


class LocalTranslation(translation.TranslationProvider):
    def __init__(self, engine):
        self.engine = engine

    def translate(self, texts, source, target, progress, cancelled):
        if len(set(source)) != 1 or (source[0], target) not in LOCAL_PAIRS:
            raise ValueError("本機低資源翻譯不支援此語言組合")
        return self.engine.translate_cues(
            texts,
            source[0],
            target,
            "translate",
            lambda stage, p: progress(p),
            cancelled,
        )

    def report(self):
        return {}


def segment(records, settings):
    segmenter = SubtitleSegmenter(settings)
    return [
        dict(cue, language=record["language"])
        for record in records
        for cue in segmenter.segment([record])
    ]


def run(pipeline, backend, args, work, glossary):
    engine, video = pipeline.engine, pipeline.video
    data, progress, cancelled = Path(args.data), pipeline.progress, pipeline.cancelled
    targets = outputs(args.mode, json.loads(args.languages))
    validate_request(
        args.source_language, args.quality, targets, args.translation, args.operation
    )
    paths = engine.subtitle_paths(video)
    manifest_path = engine._subtitle_provenance_path(video)
    manifest = engine._load_subtitle_provenance(manifest_path)
    languages = list(dict.fromkeys([SOURCE, *targets]))
    initial = {
        lang: digest(paths[lang]) if Path(paths[lang]).is_file() else None
        for lang in languages
    }
    protected = [
        lang for lang in languages if initial[lang] and not owned(engine, video, lang)
    ]
    if SOURCE in protected:
        raise ValueError("原文字幕已手動修改，已保留原檔，請先確認字幕版本")
    targets = [lang for lang in targets if lang != SOURCE and lang not in protected]
    pipeline.check_cancel()
    progress("timing_cache", None)
    cache = load_cache(pipeline, args)
    hit = bool(cache)
    if not cache:
        records, detected, key = asr.recognize(
            pipeline, backend, data, work, args.source_language, args.quality
        )
        if not records:
            return {
                "no_speech": True,
                "asr": backend.report(),
                "detected_language": "und",
            }
        cache = {
            "version": VERSION,
            "source_track": SOURCE,
            "source_language": args.source_language,
            "detected_language": detected,
            "recognizer": key,
            "quality": args.quality,
            "media": pipeline.media,
            "duration": pipeline.duration,
            "records": records,
            "asr_signature": identity(engine, args, key),
        }
        if args.rerecognize == "yes" and args.source_language in ("ja", "zh", "en"):
            suspect = suspicious_indices(
                engine.parse_srt(postprocess.render(engine, records))
            )
            candidates = asr.repair_candidates(records, suspect)
            if candidates:
                cache["native_records"] = records
                cache["records"] = asr.repair(pipeline, work, records, candidates)
                cache["examined"] = len(candidates)
                cache["repaired"] = sum(
                    a != b for a, b in zip(records, cache["records"], strict=True)
                )
    records = cache["records"]
    engine._nyxia_live_report = {
        "detected_language": cache["detected_language"],
        "recognizer": cache["recognizer"],
        "asr_cache_hit": hit,
    }
    validator = SubtitleTimingValidator(pipeline.settings)
    validator.validate(records, duration=cache["duration"])
    progress("segmentation", 0)
    if args.operation == "retranslate":
        cues = cache["source_segments"]
    else:
        cues = segment(records, pipeline.settings)
    report = validator.validate(cues, duration=cache["duration"], source=records)
    progress("segmentation", 100)
    source_text = postprocess.render(engine, cues)
    suspicious = suspicious_indices(engine.parse_srt(source_text))
    settings = {
        "source_language": cache["source_language"],
        "source_track": SOURCE,
        "quality": cache.get("quality", args.quality),
        "translation": args.translation,
        "context": args.context == "yes",
        "refine": args.refine == "yes",
        "glossary": glossary,
    }
    processing = signature(
        [
            cache["asr_signature"],
            cues,
            asdict(pipeline.settings),
            glossary,
            translation.TEXT_VERSION,
        ]
    )
    provider = None
    session = nullcontext()
    if any(
        translation.needs_translation(c["language"], target)
        for target in targets
        for c in cues
    ):
        if args.translation == "local":
            provider = LocalTranslation(engine)
        else:
            model = (
                translation.LARGE_MODEL
                if args.translation == "hy-mt3-7b"
                else translation.MODEL
            )
            try:
                provider = translation.OllamaTranslationProvider(
                    data,
                    model=model,
                    context=settings["context"],
                    refine=settings["refine"],
                    asr_signature=processing,
                )
            except (translation.requests.RequestException, ValueError) as exc:
                raise ValueError(
                    "偵測到需要翻譯的語音，請準備所選的本機 Hy-MT3 模型後重試"
                ) from exc
            session = backend.ollama_session(
                model, provider.identity, cancelled, phase="translation"
            )
    rendered = {}
    reports = {}
    if args.operation != "retranslate":
        rendered[SOURCE] = source_text
        reports[SOURCE] = report
    with session as endpoint:
        if endpoint and isinstance(provider, translation.OllamaTranslationProvider):
            provider.endpoint = endpoint
        for target in targets:
            pipeline.check_cancel()
            translated = translation.render_cues(
                cues, target, progress, cancelled, provider=provider, glossary=glossary
            )
            finished = finish_cues(translated, pipeline.settings, punctuation=False)
            reports[target] = validator.validate(finished, duration=cache["duration"])
            rendered[target] = postprocess.render(engine, finished)
    progress("timing_validation", 0)
    source_times = [c.timing for c in engine.parse_srt(source_text)]
    for text in rendered.values():
        parsed = engine.parse_srt(text)
        if [c.timing for c in parsed] != source_times or any(
            not c.text for c in parsed
        ):
            raise ValueError("字幕輸出不完整")
    progress("timing_validation", 100)
    pipeline.check_cancel()
    if pipeline.media != engine._media_identity(video) or any(
        (digest(paths[lang]) if Path(paths[lang]).is_file() else None) != initial[lang]
        for lang in languages
    ):
        raise ValueError("影片或字幕已在處理中變更，請重新整理")
    revision = (
        postprocess.capture_revision(engine, video, data, list(rendered))
        if args.operation in ("regenerate", "retranslate")
        else None
    )
    progress("saving", 0)
    for lang, text in rendered.items():
        engine._atomic_write_text(paths[lang], text)
        entry = {
            "generator": "uav",
            "media_identity": pipeline.media,
            "asr_signature": cache["asr_signature"],
            "srt_sha256": digest(paths[lang]),
            "source_language": cache["detected_language"],
            "source_track": SOURCE,
        }
        if lang != SOURCE:
            entry["source_sha256"] = digest(paths[SOURCE])
            entry["translation_signature"] = signature(
                [
                    processing,
                    settings,
                    lang,
                    translation.PROMPT_VERSION,
                    getattr(
                        provider,
                        "identity",
                        getattr(engine, "TRANSLATION_PACK_SHA256", None),
                    ),
                ]
            )
            entry["translated"] = any(
                translation.needs_translation(c["language"], lang) for c in cues
            )
        manifest["tracks"][lang] = entry
    manifest["nassav_translation_settings"] = settings
    engine._save_subtitle_provenance(manifest_path, manifest)
    if args.operation != "retranslate":
        cache.update(
            source_segments=cues,
            source_sha256=digest(paths[SOURCE]),
            settings=asdict(pipeline.settings),
            layers=cache_layers(records, cues),
        )
        pipeline.cache_path.parent.mkdir(parents=True, exist_ok=True)
        engine._atomic_write_text(
            str(pipeline.cache_path),
            json.dumps(cache, ensure_ascii=False, allow_nan=False),
        )
    postprocess.save_revision(engine, video, data, revision)
    progress("saving", 100)
    return {
        "no_speech": False,
        "detected_language": cache["detected_language"],
        "recognizer": cache["recognizer"],
        "asr_cache_hit": hit,
        "language_counts": dict(Counter(c["language"] for c in cues)),
        "examined": cache.get("examined", 0),
        "repaired": cache.get("repaired", 0),
        "asr": backend.report(),
        "timing": report,
        "tracks": reports,
        "skipped_manual": bool(protected),
        "suspicious": len(suspicious),
        "translation_cache": provider.report() if provider else {},
    }
