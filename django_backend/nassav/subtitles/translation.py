"""Local-only, cue-preserving translation providers and versioned context cache."""

import hashlib
import ctypes
from ctypes import wintypes
import json
import logging
import os
import re
import sqlite3
import unicodedata
from abc import ABC, abstractmethod
from contextlib import contextmanager
from pathlib import Path

import requests

from nassav.subtitles.presentation import (
    apply_glossary,
    validate_glossary,
    written_chinese,
)

MODEL = "nassav-hymt3:1.8b-q4"
LARGE_MODEL = "nassav-hymt3:7b-q4"
ENDPOINT = "http://127.0.0.1:11434"
PROMPT_VERSION = "nassav-context-cue-v4"
TEXT_VERSION = "multilingual-cue-v2"
# Language coverage shared by the two Tencent Hy-MT3 model cards. "und"
# leaves the source unspecified when language identification is inconclusive.
SOURCES = {
    "ja": "Japanese",
    "en": "English",
    "zh": "Mandarin Chinese",
    "yue": "Cantonese",
    "und": "original",
}
TARGETS = {
    "ja": "Japanese",
    "en": "English",
    "zh-TW": "Traditional Chinese (Taiwan)",
    "zh-CN": "Simplified Chinese",
}
INFERENCE_OPTIONS = {
    "temperature": 0,
    "num_ctx": 4096,
    "num_predict": 512,
    "num_thread": 8,
}
REPEAT_RECOVERY_PROMPT = (
    "\n[Output Requirement]\n"
    "For continuous nonverbal vocalizations, use a brief natural equivalent in the target language. "
    "Preserve all spoken words and emotional tone. Do not spell out or expand repeated sounds. "
    "Output only the translation."
)


STRUCTURED_TRANSLATION = {
    "type": "object",
    "properties": {"translation": {"type": "string"}},
    "required": ["translation"],
    "additionalProperties": False,
}


class TranslationResponseError(ValueError):
    """An incomplete or invalid model response must never become a subtitle."""


class TranslationRepeatLimitError(ValueError):
    """The model explicitly aborted a repeating token stream; never accept it."""


def needs_translation(source, target):
    if target == "source":
        return False
    if target == "yue":
        if source != "yue":
            raise ValueError("粵語原文僅供粵語音訊使用")
        return False
    if target not in TARGETS or source not in SOURCES:
        raise ValueError("不支援此字幕語言組合")
    return source != target.split("-")[0]


def render_cues(cues, target, progress, cancelled, *, provider=None, glossary=None):
    """Render one output track, retaining the original timeline and per-cue language."""
    terms = validate_glossary(glossary)
    sources = [cue["language"] for cue in cues]
    translate = [needs_translation(language, target) for language in sources]
    if cancelled():
        raise InterruptedError("字幕處理已取消")
    if target in ("source", "yue"):
        return [dict(cue) for cue in cues]
    texts = apply_glossary([cue["text"] for cue in cues], terms)
    if any(translate):
        if provider is None:
            raise ValueError("此語言組合需要本機翻譯模型")
        texts = provider.translate(
            texts,
            sources,
            target,
            lambda percent: progress("translate", percent),
            cancelled,
        )
    chinese = target in ("zh-TW", "zh-CN")
    result = []
    last = -1
    for index, (cue, text) in enumerate(zip(cues, texts, strict=True)):
        if cancelled():
            raise InterruptedError("字幕處理已取消")
        if chinese:
            pause = (
                index + 1 == len(cues) or cues[index + 1]["start"] - cue["end"] >= 0.6
            )
            text = written_chinese(text, target, pause=pause)
        result.append(dict(cue, text=text))
        percent = (index + 1) * 100 // len(cues)
        if (chinese or terms) and percent != last:
            progress("correct_text", percent)
            last = percent
    return result


def checked_translation(text):
    if (
        not isinstance(text, str)
        or not text.strip()
        or len(text) > 4096
        or re.search(r"\d{2}:\d{2}:\d{2}|```|<\||<｜hy_", text)
        or any(unicodedata.category(c) == "Cc" and c not in "\n\r\t" for c in text)
    ):
        raise ValueError("本機模型傳回無效字幕")
    return text


def model_identity(model_name=MODEL):
    with requests.Session() as session:
        session.trust_env = False
        response = session.get(f"{ENDPOINT}/api/tags", timeout=5)
    response.raise_for_status()
    for model in response.json().get("models", []):
        if model.get("name") == model_name and model.get("digest"):
            return model["digest"]
    raise ValueError("Hy-MT3 模型尚未安裝，請先設定本機 Ollama")


class TranslationProvider(ABC):
    @abstractmethod
    def translate(self, texts, source, target, progress, cancelled):
        """Accept one source code or one per cue. Preserve count and ordering."""

    @abstractmethod
    def report(self):
        """Distinguish validated cache reuse from new inference attempts."""


class OllamaTranslationProvider(TranslationProvider):
    def __init__(
        self,
        data,
        *,
        context=True,
        identity=None,
        session=None,
        model=MODEL,
        refine=False,
        endpoint=ENDPOINT,
        asr_signature="",
    ):
        self.context = context
        self.model = model
        self.refine = refine
        self.endpoint = endpoint
        self.before_inference = None
        self.verify_allocation = None
        self.identity = identity or model_identity(model)
        self.asr_signature = asr_signature
        self.session = session or requests.Session()
        self.session.trust_env = False
        self.cache_path = Path(data) / "context-translations.sqlite3"
        self.cache_path.parent.mkdir(parents=True, exist_ok=True)
        self._connection = None
        self.journal_mode = None
        self.stats = {
            key: 0
            for key in (
                "final_hits",
                "final_misses",
                "draft_hits",
                "draft_requests",
                "refine_hits",
                "refine_requests",
                "refine_rejected",
                "invalid_cache_rows",
                "http_requests",
                "http_completed",
                "repeat_retries",
                "repeat_recovery_hits",
            )
        }

    @contextmanager
    def cache(self):
        if self._connection is not None:
            yield self._connection
            return
        cache = sqlite3.connect(self.cache_path, timeout=30)
        self._connection = cache
        try:
            if os.name == "nt":
                drive_type = ctypes.WinDLL("kernel32").GetDriveTypeW
                drive_type.argtypes = [wintypes.LPCWSTR]
                drive_type.restype = wintypes.UINT
                if drive_type(self.cache_path.resolve().anchor) == 3:
                    try:
                        cache.execute("PRAGMA journal_mode=WAL")
                    except sqlite3.OperationalError:
                        logging.getLogger(__name__).warning(
                            "Translation cache retains its existing journal mode"
                        )
            cache.execute("PRAGMA synchronous=FULL")
            self.journal_mode = cache.execute("PRAGMA journal_mode").fetchone()[0]
            with cache:
                cache.execute(
                    "CREATE TABLE IF NOT EXISTS translations (key TEXT PRIMARY KEY, text TEXT NOT NULL)"
                )
                yield cache
        finally:
            self._connection = None
            cache.close()

    def report(self):
        return dict(self.stats, journal_mode=self.journal_mode)

    def cached_text(self, cache, key):
        row = cache.execute(
            "SELECT text FROM translations WHERE key=?", (key,)
        ).fetchone()
        if row:
            try:
                return checked_translation(row[0])
            except ValueError:
                cache.execute("DELETE FROM translations WHERE key=?", (key,))
                cache.commit()
                self.stats["invalid_cache_rows"] += 1
        return None

    def stage_result(
        self,
        phase,
        prompt,
        text,
        neighbors,
        target,
        cancelled,
        source="ja",
        *,
        draft=None,
    ):
        prompts = [prompt, prompt + REPEAT_RECOVERY_PROMPT]
        if (
            source == "ja"
            and re.fullmatch(r"[あぁアァ]{8,}", text.strip())
            and prompt.endswith(text)
        ):
            # A sustained open-vowel sound has no lexical words to abbreviate.
            # Keep the original text/context in cache identity and native evidence;
            # give the failed model a compact representation of the same sound.
            prompts.append(
                prompt[: -len(text)]
                + "あー"
                + REPEAT_RECOVERY_PROMPT
                + "\nThe source is one continuous open-vowel vocalization. "
                "Express it briefly as one natural interjection, preserving its tone."
            )
        # Old recovery prompts remain readable, but new recovery uses a focused
        # target-language instruction, not another suffix on the failed prompt.
        prompts.append(
            self._legacy_repeat_prompt(phase, prompt, text, neighbors, target, source)
        )
        focused = self._repeat_prompt(
            phase, prompt, text, neighbors, target, source, draft=draft
        )
        structured = (
            focused
            + "\nReturn only a JSON object matching this schema: "
            + json.dumps(STRUCTURED_TRANSLATION)
        )
        attempts = [
            (prompt, None),
            (focused, None),
            (structured, STRUCTURED_TRANSLATION),
        ]

        def stage_key(value, output_format):
            identity = [
                self.cache_key(text, neighbors, source, target),
                INFERENCE_OPTIONS,
                value,
            ]
            if output_format is not None:
                identity.append(output_format)
            version = "-v2:" if output_format is not None else "-v1:"
            return (
                phase
                + version
                + hashlib.sha256(
                    json.dumps(identity, ensure_ascii=False).encode()
                ).hexdigest()
            )

        candidates = [(value, None) for value in prompts] + attempts[1:]

        def cached_stage():
            with self.cache() as cache:
                for value, output_format in candidates:
                    result = self.cached_text(cache, stage_key(value, output_format))
                    if result is not None:
                        if cancelled():
                            raise InterruptedError("字幕翻譯已取消")
                        self.stats[phase + "_hits"] += 1
                        self.stats["repeat_recovery_hits"] += int(value != prompt)
                        return result
            return None

        result = cached_stage()
        if result is None and self.before_inference is not None:
            if cancelled():
                raise InterruptedError("字幕翻譯已取消")
            result = self.before_inference(cached_stage)
        if result is not None:
            return result
        # A pause can arrive during GPU admission. Do not start another stream
        # after a safe point, but finish a stream that has already started.
        cancel_stream = getattr(cancelled, "cancel_only", cancelled)
        history = []
        for index, (value, output_format) in enumerate(attempts):
            if (index or cancel_stream is not cancelled) and cancelled():
                raise InterruptedError("字幕翻譯已停止")
            if phase == "refine" and not index and hasattr(cancelled, "refining"):
                cancelled.refining()
            if index:
                self.stats["repeat_retries"] += 1
            key = stage_key(value, output_format)
            history.append(
                {"key": key, "structured": output_format is not None, "prompt": value}
            )
            try:
                result = checked_translation(
                    self.request(value, cancel_stream, output_format=output_format)
                    if output_format is not None
                    else self.request(value, cancel_stream)
                )
            except TranslationRepeatLimitError:
                if index < len(attempts) - 1:
                    continue
                self._record_repeat_failure(
                    phase, text, neighbors, target, prompt, value, key, attempts=history
                )
                raise
            except TranslationResponseError as exc:
                if index:
                    self._record_repeat_failure(
                        phase,
                        text,
                        neighbors,
                        target,
                        prompt,
                        value,
                        key,
                        attempts=history,
                        error=str(exc),
                    )
                raise
            self.stats[phase + "_requests"] += 1
            with self.cache() as cache:
                cache.execute(
                    "INSERT OR REPLACE INTO translations VALUES (?, ?)", (key, result)
                )
                cache.commit()
            if cancel_stream is not cancelled and cancelled():
                raise InterruptedError("字幕翻譯已停止")
            return result
        raise AssertionError("Translation recovery exhausted without a result")

    def _repeat_prompt(
        self, phase, prompt, text, neighbors, target, source="ja", *, draft=None
    ):
        # Every new attempt uses the exact source, independently of its contents.
        if phase == "refine" and draft is None:
            # Compatibility for callers predating explicit draft dependencies.
            draft = (
                prompt.partition("[Draft]\n")[2].rsplit("\n[Source Text]\n", 1)[0]
                or prompt
            )
        sources = {
            "ja": "Japanese",
            "en": "English",
            "zh": "Mandarin Chinese",
            "yue": "Cantonese",
            "und": "original",
        }
        targets = {
            "ja": "Japanese",
            "en": "English",
            "zh-TW": "Traditional Chinese (Taiwan)",
            "zh-CN": "Simplified Chinese",
        }
        if target == "zh-TW" and source == "ja":
            instruction = "將日文字幕忠實翻譯成繁體中文。只輸出一份完整譯文，不加說明，不反覆重述。"
            context = "\n背景僅供理解，不得翻譯背景或添加情節：\n"
            review = "\n檢查並修正此初稿（保留忠實內容）：\n"
            label = "\n只翻譯以下日文：\n"
        else:
            instruction = f"Translate this {sources[source]} subtitle faithfully into {targets[target]}. Output one complete translation only, without explanations or repeated restatements."
            context = (
                "\nContext for understanding only; do not translate it or add events:\n"
            )
            review = "\nCheck and correct this draft, retaining faithful content:\n"
            label = f"\nTranslate only this {sources[source]} source:\n"
        return (
            instruction
            + context
            + "\n".join(neighbors)
            + (review + (draft or "") if phase == "refine" else "")
            + label
            + text
        )

    def _legacy_repeat_prompt(self, phase, prompt, text, neighbors, target, source):
        if source == "ja" and re.fullmatch(r"[あぁアァ]{8,}", text.strip()):
            text = "あー"
        draft = prompt.partition("[Draft]\n")[2].partition("\n[Source Text]\n")[0]
        if source == "ja" and target == "zh-TW":
            instruction = "將日文字幕忠實翻譯成繁體中文。只輸出一份完整譯文，不加說明，不反覆重述。"
            context = "\n背景僅供理解，不得翻譯背景或添加情節：\n"
            review = "\n檢查並修正此初稿（保留忠實內容）：\n"
            label = "\n只翻譯以下日文：\n"
        else:
            instruction = (
                f"Translate this {SOURCES[source]} subtitle faithfully into {TARGETS[target]}. "
                "Output one complete translation only, without explanations or repeated restatements."
            )
            context = (
                "\nContext for understanding only; do not translate it or add events:\n"
            )
            review = "\nCheck and correct this draft, retaining faithful content:\n"
            label = f"\nTranslate only this {SOURCES[source]} source:\n"
        return (
            instruction
            + context
            + "\n".join(neighbors)
            + (review + (draft or prompt) if phase == "refine" else "")
            + label
            + text
        )

    def _record_repeat_failure(
        self,
        phase,
        text,
        neighbors,
        target,
        prompt,
        retry,
        key,
        *,
        attempts=None,
        error=None,
    ):
        # Private diagnostic only. Never replace the model error with an I/O error.
        try:
            folder = self.cache_path.parent / "translation-errors"
            folder.mkdir(exist_ok=True)
            (folder / (key.replace(":", "-") + ".json")).write_text(
                json.dumps(
                    {
                        "phase": phase,
                        "text": text,
                        "neighbors": neighbors,
                        "target": target,
                        "model": self.model,
                        "identity": self.identity,
                        "prompt": prompt,
                        "recovery_prompt": retry,
                        "error": error
                        or "prediction aborted, token repeat limit reached",
                        "attempts": attempts or [],
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
        except OSError:
            logging.getLogger(__name__).warning(
                "Translation failure diagnostic unavailable"
            )

    def cache_key(self, text, neighbors, source, target):
        value = [
            self.model,
            self.refine,
            self.identity,
            PROMPT_VERSION,
            self.context,
            source,
            target,
            text,
            neighbors,
        ]
        # The legacy Japanese engine has no separate ASR signature. Retain
        # those exact key bytes so interrupted translations can still resume.
        if self.asr_signature or source != "ja" or target not in ("en", "zh-TW"):
            value.extend([self.asr_signature, INFERENCE_OPTIONS, TEXT_VERSION])
        return hashlib.sha256(
            json.dumps(value, ensure_ascii=False).encode("utf-8")
        ).hexdigest()

    def translate(self, texts, source, target, progress, cancelled):
        sources = [source] * len(texts) if isinstance(source, str) else list(source)
        if len(sources) != len(texts) or target not in TARGETS:
            raise ValueError("字幕來源數量或目標語言無效")
        translate = [needs_translation(language, target) for language in sources]
        output = []
        with self.cache() as cache:
            for index, text in enumerate(texts):
                if cancelled():
                    raise InterruptedError("字幕翻譯已取消")
                if not translate[index]:
                    output.append(text)
                    progress(int((index + 1) * 100 / len(texts)))
                    continue
                language = sources[index]
                neighbors = (
                    [
                        texts[position]
                        for position in range(
                            max(0, index - 2), min(len(texts), index + 3)
                        )
                        if position != index
                    ]
                    if self.context
                    else []
                )
                key = self.cache_key(text, neighbors, language, target)
                row = self.cached_text(cache, key)
                if row is not None:
                    self.stats["final_hits"] += 1
                    translated = row
                else:
                    self.stats["final_misses"] += 1
                    translated = checked_translation(
                        self.translate_one(text, neighbors, target, cancelled)
                        if language == "ja"
                        else self.translate_one(
                            text, neighbors, target, cancelled, language
                        )
                    )
                    cache.execute(
                        "INSERT OR REPLACE INTO translations VALUES (?, ?)",
                        (key, translated),
                    )
                    cache.commit()
                output.append(translated)
                progress(int((index + 1) * 100 / len(texts)))
        return output

    def translate_one(self, text, neighbors, target, cancelled, source="ja"):
        # Hy-MT3 may echo colloquial Cantonese for a request to write in
        # Traditional Chinese. Share one written Mandarin draft and review
        # across both scripts, then apply the requested glyph conversion.
        traditional_cantonese = source == "yue" and target == "zh-TW"
        if traditional_cantonese:
            target = "zh-CN"
        language = TARGETS[target]
        # Preserve the previous prompt exactly for existing Japanese jobs.
        source_label = "" if source == "ja" else SOURCES[source] + " "
        instruction = ""
        if source != "ja":
            instruction = (
                "Preserve English proper names, product names and version numbers. "
            )
        if source == "yue" and target in ("zh-TW", "zh-CN"):
            instruction += (
                "Use standard written Chinese, preserving the Cantonese meaning. "
            )
        prompt = (
            "[Background Information]\n" + "\n".join(neighbors) + "\n"
            f"Please translate ONLY the following {source_label}Source Text into {language}, taking the background into consideration. "
            "Do not translate the background. Output only the translated result without explanation, numbering or added content.\n"
            f"{instruction}Use concise subtitle wording while preserving every meaning in the Source Text. Do not borrow dialogue from neighbouring segments.\n"
            f"[Source Text]\n{text}"
        )
        translated = self.stage_result(
            "draft", prompt, text, neighbors, target, cancelled, source
        )
        if self.refine:
            review = (
                f"Translate the {SOURCES[source]} Source Text into {language}. Check the draft only against the Source Text. "
                f"{instruction}"
                "Correct mistranslations or omissions; do not add anything absent from the source. "
                "If the draft is faithful, return it unchanged. Output ONLY the final translation.\n"
                f"[Draft]\n{translated}\n[Source Text]\n{text}"
            )
            corrected = self.stage_result(
                "refine",
                review,
                text,
                neighbors,
                target,
                cancelled,
                source,
                draft=translated,
            )
            if len(corrected) <= max(100, len(translated) * 3):
                translated = corrected
            else:
                self.stats["refine_rejected"] += 1
        if traditional_cantonese:
            return written_chinese(translated, "zh-TW", pause=False)
        return translated

    def request(self, prompt, cancelled, *, output_format=None):
        if cancelled():
            raise InterruptedError("字幕翻譯已取消")
        self.stats["http_requests"] += 1
        payload = {
            "model": self.model,
            "stream": True,
            "messages": [{"role": "user", "content": prompt}],
            "options": dict(INFERENCE_OPTIONS),
            "keep_alive": "1m",
        }
        if output_format is not None:
            payload["format"] = output_format
        chunks, size = [], 0

        def repeat_error(value):
            if isinstance(value, str) and re.search(
                r"\btoken\s+repeat\s+limit\b", value, re.IGNORECASE
            ):
                raise TranslationRepeatLimitError(
                    "本機翻譯模型重複輸出而中止，已保留完成的翻譯階段，可重試此任務"
                )

        with self.session.post(
            f"{self.endpoint}/api/chat", json=payload, stream=True, timeout=(5, 120)
        ) as response:
            if getattr(response, "status_code", 200) >= 400:
                try:
                    body = response.json()
                except ValueError:
                    body = {}
                if isinstance(body, dict):
                    repeat_error(body.get("error"))
                response.raise_for_status()
            complete = False
            for line in response.iter_lines():
                if cancelled():
                    raise InterruptedError("字幕翻譯已取消")
                if not line:
                    continue
                try:
                    event = json.loads(line)
                except (ValueError, UnicodeError) as exc:
                    raise TranslationResponseError("本機翻譯回應格式無效") from exc
                if not isinstance(event, dict):
                    raise TranslationResponseError("本機翻譯回應格式無效")
                if event.get("error"):
                    repeat_error(event["error"])
                    raise ValueError("本機模型推論失敗")
                message = event.get("message", {})
                if not isinstance(message, dict) or not isinstance(
                    message.get("content", ""), str
                ):
                    raise TranslationResponseError("本機翻譯回應格式無效")
                content = message.get("content", "")
                chunks.append(content)
                size += len(content)
                if size > (32768 if output_format is not None else 4096):
                    raise TranslationResponseError("翻譯輸出超過限制")
                if event.get("done") is True:
                    if event.get("done_reason") == "length":
                        raise TranslationResponseError("翻譯輸出遭截斷")
                    complete = True
                    break
            if cancelled():
                raise InterruptedError("字幕翻譯已取消")
            if not complete:
                raise TranslationResponseError("本機翻譯回應未完成，未採用部分輸出")
            translated = "".join(chunks).strip()
            if output_format is not None:

                def unique_object(pairs):
                    result = {}
                    for key, value in pairs:
                        if key in result:
                            raise ValueError("Duplicate translation field")
                        result[key] = value
                    return result

                try:
                    value = json.loads(translated, object_pairs_hook=unique_object)
                    if not isinstance(value, dict) or set(value) != {"translation"}:
                        raise ValueError("Expected one translation field")
                    translated = checked_translation(value["translation"])
                except (ValueError, TypeError) as exc:
                    raise TranslationResponseError(
                        "本機翻譯結構化回應無效，未採用部分輸出"
                    ) from exc
            try:
                translated = checked_translation(
                    " ".join(translated.splitlines()).strip()
                )
            except ValueError as exc:
                raise TranslationResponseError("本機模型傳回無效字幕") from exc
            if self.verify_allocation is not None:
                self.verify_allocation()
                self.verify_allocation = None
                if cancelled():
                    raise InterruptedError("字幕翻譯已取消")
            self.stats["http_completed"] += 1
            return translated


def install_translation(engine, settings, data, context, model=MODEL, refine=False):
    provider = OllamaTranslationProvider(
        data, context=context, model=model, refine=refine
    )
    engine._nassav_translation_provider = provider
    profile = settings.TranslationSettings(
        provider="openai-compatible", base_url=ENDPOINT + "/v1", model=model
    )
    setattr(settings, "get_translation_settings", lambda: profile)
    signature = getattr(engine, "_translation_signature")
    setattr(
        engine,
        "_translation_signature",
        lambda value: hashlib.sha256(
            (
                signature(value)
                + provider.identity
                + PROMPT_VERSION
                + str(context)
                + str(refine)
            ).encode()
        ).hexdigest(),
    )

    def translate(
        texts, source, target, stage, progress_callback=None, cancel_check=None
    ):
        return provider.translate(
            texts,
            source,
            target,
            lambda percent: (
                progress_callback(stage, percent) if progress_callback else None
            ),
            cancel_check or (lambda: False),
        )

    setattr(engine, "translate_cues", translate)
