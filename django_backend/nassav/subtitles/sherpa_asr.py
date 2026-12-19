"""Pinned, local, CPU-only sherpa-onnx ASR over bounded 16 kHz speech regions."""

import array
import importlib
import math
import os
import sys
import wave
from abc import ABC, abstractmethod
from pathlib import Path
from typing import ClassVar

RUNTIME = "1.13.4"
RATE = 16000


def available():
    """Call in the isolated subtitle interpreter, never require sherpa in Django."""
    try:
        return importlib.import_module("sherpa_onnx").__version__ == RUNTIME
    except (ImportError, OSError, AttributeError):
        return False


class SherpaProvider(ABC):
    label: str
    repository: str
    revision: str
    assets: ClassVar[dict[str, tuple[int, str]]]
    languages: tuple[str, ...]

    @abstractmethod
    def open(self, runtime, model, tokens, threads, language):
        """Create one CPU recognizer for all regions of this recording."""

    def metadata(self):
        return {
            "kind": "asr",
            "label": self.label,
            "version": f"sherpa-onnx {RUNTIME} / int8 / {self.revision[:12]}",
            "sha256": self.assets["model.int8.onnx"][1],
            "bytes": sum(size for size, _ in self.assets.values()),
        }

    def prepare(self, engine, progress, cancelled):
        engine._check_cancel(cancelled)
        if not available():
            raise ValueError(
                f"請先在字幕環境安裝 sherpa-onnx=={RUNTIME}，或選擇 Whisper"
            )
        folder = Path(engine._cache_root()) / "models" / self.repository
        base = f"https://huggingface.co/csukuangfj/{self.repository}/resolve/{self.revision}"
        with engine._interprocess_cache_lock(self.repository, cancelled):
            for name, (size, sha) in self.assets.items():
                engine._download_verified(
                    f"{base}/{name}",
                    str(folder / name),
                    size,
                    sha,
                    "model",
                    progress,
                    cancelled,
                )
        return folder


class SenseVoice(SherpaProvider):
    label = "SenseVoice Small"
    repository = "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17"
    revision = "2365baeacb507f821a0c8120fcee3d484dba7a07"
    assets: ClassVar[dict[str, tuple[int, str]]] = {
        "model.int8.onnx": (
            239233841,
            "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51",
        ),
        "tokens.txt": (
            315894,
            "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc",
        ),
    }
    languages = ("zh", "yue", "en", "ja", "ko", "mixed", "auto")

    def open(self, runtime, model, tokens, threads, language):
        return runtime.OfflineRecognizer.from_sense_voice(
            model=model,
            tokens=tokens,
            num_threads=threads,
            provider="cpu",
            language="auto" if language == "mixed" else language,
            use_itn=True,
        )


class Paraformer(SherpaProvider):
    label = "Paraformer-zh"
    repository = "sherpa-onnx-paraformer-zh-2024-03-09"
    revision = "906992d326ebf0c5171cde675aa0902be9e5bc6c"
    assets: ClassVar[dict[str, tuple[int, str]]] = {
        "model.int8.onnx": (
            227330205,
            "90bc03034ae1bef9575f8cc798cd1519c8be8aa9e8b458a033e32017ff4d584c",
        ),
        "tokens.txt": (
            75354,
            "6c0e3b35cece259829e6cb5b8d90d13db88f61ea3a2953d11898e4b2bfd7a2e2",
        ),
    }
    languages = ("zh", "en")

    def open(self, runtime, model, tokens, threads, language):
        return runtime.OfflineRecognizer.from_paraformer(
            paraformer=model,
            tokens=tokens,
            num_threads=threads,
            provider="cpu",
        )


PROVIDERS: dict[str, SherpaProvider] = {
    "sensevoice": SenseVoice(),
    "paraformer": Paraformer(),
}


def installed(data, key):
    """Cheap status only. Before use, prepare() also verifies both SHA-256s."""
    provider = PROVIDERS[key]
    folder = Path(data) / "subtitle_tools" / "models" / provider.repository
    try:
        return all(
            (folder / name).is_file() and (folder / name).stat().st_size == size
            for name, (size, _) in provider.assets.items()
        )
    except OSError:
        return False


def _regions(regions, frames):
    end = 0
    for start_seconds, end_seconds in regions:
        begin = round(start_seconds * RATE)
        if begin < end or begin >= frames or end_seconds <= start_seconds:
            raise ValueError("語音區間無效或重疊")
        end = min(frames, round(end_seconds * RATE))
        # Spread continuous speech evenly so a short tail cannot become a one-frame cue.
        span = end - begin
        count = math.ceil(span / (RATE * 20))
        for index in range(count):
            yield begin + span * index // count, begin + span * (index + 1) // count


def _decode(recognizer, audio, begin, end, language):
    audio.setpos(begin)
    samples = array.array("h", audio.readframes(end - begin))
    if sys.byteorder != "little":
        samples.byteswap()
    if len(samples) != end - begin:
        raise ValueError("字幕音訊不完整")
    if not any(samples):
        return None
    stream = recognizer.create_stream()
    stream.accept_waveform(RATE, array.array("f", (s / 32768 for s in samples)))
    recognizer.decode_stream(stream)
    result = stream.result
    text = result.text.strip()
    event = getattr(result, "event", "").strip("<|>").casefold()
    if not text or event in ("bgm", "music", "nospeech", "noise", "applause"):
        return None
    if language in ("auto", "mixed"):
        tag = getattr(result, "lang", "").strip("<|>").lower()
        language = tag if tag in ("zh", "en", "ja", "ko", "yue") else "und"
    return {
        "start": begin / RATE,
        "end": end / RATE,
        "text": text,
        "language": language,
    }


def recognize(engine, key, wav_path, regions, language, progress, cancelled):
    """Take non-overlapping VAD windows in seconds and preserve absolute timing."""
    provider = PROVIDERS[key]
    if language not in provider.languages:
        raise ValueError(f"{provider.label} 不支援此來源語言")
    with wave.open(str(wav_path), "rb") as audio:
        if (audio.getframerate(), audio.getnchannels(), audio.getsampwidth()) != (
            RATE,
            1,
            2,
        ):
            raise ValueError("字幕辨識需要 16 kHz 單聲道 PCM16 音訊")
        windows = list(_regions(regions, audio.getnframes()))
        if not windows:
            return []
        folder = provider.prepare(engine, progress, cancelled)
        engine._check_cancel(cancelled)
        recognizer = provider.open(
            importlib.import_module("sherpa_onnx"),
            str(folder / "model.int8.onnx"),
            str(folder / "tokens.txt"),
            min(4, os.cpu_count() or 1),
            language,
        )
        records = []
        for index, (begin, end) in enumerate(windows, 1):
            engine._check_cancel(cancelled)
            record = _decode(recognizer, audio, begin, end, language)
            engine._check_cancel(cancelled)
            if record:
                records.append(record)
            progress("transcribe", index * 100 // len(windows))
        return records
