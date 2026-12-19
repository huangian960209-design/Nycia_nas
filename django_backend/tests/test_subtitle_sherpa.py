"""Offline ASR contract tests, without a model or network in Django."""

import contextlib
import re
import sys
import wave
from pathlib import Path
from types import SimpleNamespace

import pytest
from nassav.subtitles import catalog, sherpa_asr


def _engine(tmp_path):
    def download(url, dest, size, sha, stage, progress, cancelled):
        assert re.fullmatch(
            r"https://huggingface.co/csukuangfj/[a-z0-9-]+/resolve/[a-f0-9]{40}/"
            + re.escape(Path(dest).name),
            url,
        )
        assert re.fullmatch(r"[a-f0-9]{64}", sha)
        assert size > 0
        path = Path(dest)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"x" * min(10, size))
        return dest

    def check(cancelled):
        if cancelled():
            raise InterruptedError()

    return SimpleNamespace(
        _cache_root=lambda: str(tmp_path / "subtitle_tools"),
        _check_cancel=check,
        _interprocess_cache_lock=lambda *args: contextlib.nullcontext(),
        _download_verified=download,
    )


@pytest.mark.parametrize("key", ["sensevoice", "paraformer"])
def test_selected_model_requires_both_pinned_assets(tmp_path, monkeypatch, key):
    monkeypatch.setattr(sherpa_asr, "available", lambda: True)
    assert catalog.MODELS[key]["bytes"] == (
        239549735 if key == "sensevoice" else 227405559
    )
    provider = sherpa_asr.PROVIDERS[key]
    monkeypatch.setattr(
        provider,
        "assets",
        {name: (10, sha) for name, (_, sha) in provider.assets.items()},
    )
    assert not sherpa_asr.installed(tmp_path, key)
    catalog.prepare_model(_engine(tmp_path), key, lambda *_: None, lambda: False)
    assert sherpa_asr.installed(tmp_path, key)
    assert sorted(p.name for p in tmp_path.rglob("*") if p.is_file()) == [
        "model.int8.onnx",
        "tokens.txt",
    ]
    next(tmp_path.rglob("tokens.txt")).write_bytes(b"bad")
    assert not sherpa_asr.installed(tmp_path, key)


def _pcm(tmp_path):
    path = tmp_path / "speech.wav"
    with wave.open(str(path), "wb") as audio:
        audio.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
        audio.writeframes(b"\x00\x40" * 32000 + b"\x00\x00" * 16000)
    return path


def _runtime(monkeypatch, outputs):
    results = iter(outputs)

    class Stream:
        def accept_waveform(self, rate, samples):
            assert rate == 16000 and samples[0] == 0.5

    class Recognizer:
        def create_stream(self):
            return Stream()

        def decode_stream(self, stream):
            stream.result = next(results)

        @classmethod
        def from_sense_voice(cls, model, tokens, language, use_itn, **kwargs):
            assert language in ("auto", "yue")
            return cls()

        @classmethod
        def from_paraformer(cls, paraformer, tokens, **kwargs):
            return cls()

    monkeypatch.setitem(
        sys.modules,
        "sherpa_onnx",
        SimpleNamespace(__version__="1.13.4", OfflineRecognizer=Recognizer),
    )


def test_voice_labels_are_per_region_and_silence_is_not_transcribed(
    tmp_path, monkeypatch
):
    _runtime(
        monkeypatch,
        [
            SimpleNamespace(text="你好", lang="<|yue|>", event="<|Speech|>"),
            SimpleNamespace(text=" Hi! ", lang="en", event="Speech"),
            SimpleNamespace(text="noise", lang="<|en|>", event="<|BGM|>"),
        ],
    )
    records = sherpa_asr.recognize(
        _engine(tmp_path),
        "sensevoice",
        _pcm(tmp_path),
        [(0, 0.5), (0.75, 1.5), (1.5, 2), (2, 3)],
        "mixed",
        lambda *_: None,
        lambda: False,
    )
    assert records == [
        {"text": "你好", "language": "yue", "start": 0, "end": 0.5},
        {"text": "Hi!", "language": "en", "start": 0.75, "end": 1.5},
    ]


def test_paraformer_respects_language_and_cancellation(tmp_path, monkeypatch):
    _runtime(monkeypatch, [SimpleNamespace(text=" 去 Microsoft 公司 ")])
    opts = (_engine(tmp_path), "paraformer", _pcm(tmp_path), [(0.125, 1)])
    with pytest.raises(ValueError, match="語言"):
        sherpa_asr.recognize(*opts, "ja", lambda *_: None, lambda: False)
    with pytest.raises(InterruptedError):
        sherpa_asr.recognize(*opts, "zh", lambda *_: None, lambda: True)
    assert not (tmp_path / "subtitle_tools").exists()
    assert sherpa_asr.recognize(*opts, "zh", lambda *_: None, lambda: False) == [
        {"text": "去 Microsoft 公司", "language": "zh", "start": 0.125, "end": 1.0}
    ]


def test_missing_optional_runtime_does_not_download_weights(tmp_path, monkeypatch):
    monkeypatch.setitem(sys.modules, "sherpa_onnx", None)
    with pytest.raises(ValueError, match="sherpa-onnx"):
        catalog.prepare_model(
            _engine(tmp_path), "sensevoice", lambda *_: None, lambda: False
        )
    assert not (tmp_path / "subtitle_tools").exists()


def test_continuous_speech_does_not_leave_an_undecodable_last_sample(
    tmp_path, monkeypatch
):
    path = tmp_path / "continuous.wav"
    with wave.open(str(path), "wb") as audio:
        audio.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
        audio.writeframes(b"\x00\x40" * 320001)
    _runtime(monkeypatch, [SimpleNamespace(text="first"), SimpleNamespace(text="last")])
    records = sherpa_asr.recognize(
        _engine(tmp_path),
        "paraformer",
        path,
        [(0, 20.01)],
        "en",
        lambda *_: None,
        lambda: False,
    )
    assert records[0]["start"] == 0
    assert records[-1]["end"] == 320001 / 16000
    assert records[0]["end"] == records[1]["start"]
    assert all(0.1 < item["end"] - item["start"] <= 20 for item in records)


def test_invalid_or_empty_vad_does_not_start_a_model_download(tmp_path):
    args = (_engine(tmp_path), "sensevoice", _pcm(tmp_path))
    opts = ("auto", lambda *_: None, lambda: False)
    assert sherpa_asr.recognize(*args, [], *opts) == []
    with pytest.raises(ValueError, match="重疊"):
        sherpa_asr.recognize(*args, [(0, 1), (0.5, 1.5)], *opts)
    assert not (tmp_path / "subtitle_tools").exists()
