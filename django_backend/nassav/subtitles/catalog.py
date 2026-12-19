"""Whitelisted local model downloads; no client-provided URLs or executables."""

import tempfile
from pathlib import Path

from .advanced import LARGE_NAME, LARGE_SHA256, LARGE_SIZE
from .sherpa_asr import PROVIDERS

MODELS = {
    "reazon": {"label": "ReazonSpeech K2 v2", "kind": "asr"},
    **{key: provider.metadata() for key, provider in PROVIDERS.items()},
    "fast": {"label": "Whisper base", "kind": "asr"},
    "balanced": {"label": "Whisper small", "kind": "asr"},
    "quality": {"label": "Whisper turbo", "kind": "asr"},
    "extreme": {
        "label": "Whisper large-v3",
        "kind": "asr",
        "filename": LARGE_NAME,
        "sha256": LARGE_SHA256,
        "bytes": LARGE_SIZE,
    },
    "hy-mt3": {
        "label": "Hy-MT3 1.8B Q4",
        "kind": "translation",
        "alias": "nassav-hymt3:1.8b-q4",
        "source": "https://huggingface.co/tencent/Hy-MT3-1.8B-GGUF/resolve/02969629feae5b30a9c084179517a5de188f8862",
        "filename": "Hy-MT3-1.8B-Q4_K_M.gguf",
        "sha256": "bae6e591103654ff43ef0de7d1492f6e6df1f955505f6bb2cc52e86fc399a942",
        "bytes": 1348432160,
        "version": "Hy-MT3 / Q4_K_M / 02969629feae",
    },
    "hy-mt3-7b": {
        "label": "Hy-MT3 7B Q4",
        "kind": "translation",
        "alias": "nassav-hymt3:7b-q4",
        "source": "https://huggingface.co/tencent/Hy-MT3-7B-GGUF/resolve/4447cb3fa166b0a9b7219fe942a7fa979ac46423",
        "filename": "Hy-MT3-7B-Q4_K_M.gguf",
        "sha256": "e08a5098918c6615e1a84fbe714637237bfdc832e17761bdde4bb65878eb17c9",
        "bytes": 5145531232,
        "version": "Hy-MT3 / Q4_K_M / 4447cb3fa166",
    },
}
CHAT_TEMPLATE = '<｜hy_begin▁of▁sentence｜>{{ range .Messages }}{{ if eq .Role "system" }}{{ .Content }}<｜hy_place▁holder▁no▁3｜>{{ else if eq .Role "user" }}<｜hy_User｜>{{ .Content }}{{ else if eq .Role "assistant" }}<｜hy_Assistant｜>{{ .Content }}<｜hy_place▁holder▁no▁2｜>{{ end }}{{ end }}<｜hy_Assistant｜>'
CHAT_TEMPLATE_7B = '{{ range .Messages }}{{ if eq .Role "user" }}<|startoftext|>{{ .Content }}<|extra_0|>{{ else if eq .Role "assistant" }}{{ .Content }}<|eos|>{{ else if eq .Role "system" }}<|startoftext|>{{ .Content }}<|extra_4|>{{ end }}{{ end }}'


def _prepare_blob(engine, session, model, progress, cancelled):
    from .translation import ENDPOINT

    # Ollama keeps GGUF blobs by digest even when the upstream alias changes.
    digest = "sha256:" + model["sha256"]
    url = ENDPOINT + "/api/blobs/" + digest
    engine._check_cancel(cancelled)
    response = session.head(url, timeout=5, allow_redirects=False)
    if response.status_code == 404:
        name = model["filename"]
        with tempfile.TemporaryDirectory(dir=engine._cache_root()) as folder:
            path = Path(folder) / name
            engine._download_verified(
                model["source"] + "/" + name,
                str(path),
                model["bytes"],
                model["sha256"],
                "translation_model",
                progress,
                cancelled,
            )

            def chunks():
                with path.open("rb") as stream:
                    while data := stream.read(1024 * 1024):
                        engine._check_cancel(cancelled)
                        yield data

            # Ollama independently checks the content against the requested digest.
            response = session.post(
                url, data=chunks(), timeout=(5, 120), allow_redirects=False
            )
            response.raise_for_status()
    elif response.status_code != 200:
        raise RuntimeError("本機 Ollama 模型查詢失敗")
    return digest


def prepare_model(engine, key, progress, cancelled):
    if key in PROVIDERS:
        PROVIDERS[key].prepare(engine, progress, cancelled)
        return
    model = MODELS[key]
    if model["kind"] == "asr":
        profile = engine.RECOGNITION_PROFILES["auto" if key == "reazon" else key]
        with engine._recognition_profile_scope(profile):
            engine._prepare_runtime(progress, cancelled)
        return
    import requests

    from .translation import ENDPOINT

    with requests.Session() as session:
        session.trust_env = False
        with engine._interprocess_cache_lock(key, cancelled):
            digest = _prepare_blob(engine, session, model, progress, cancelled)
        engine._check_cancel(cancelled)
        response = session.post(
            ENDPOINT + "/api/create",
            json={
                "model": model["alias"],
                "files": {model["filename"]: digest},
                "template": CHAT_TEMPLATE_7B if key == "hy-mt3-7b" else CHAT_TEMPLATE,
                "parameters": {
                    "stop": ["<|eos|>"]
                    if key == "hy-mt3-7b"
                    else ["<｜hy_place▁holder▁no▁2｜>", "<｜hy_place▁holder▁no▁8｜>"]
                },
                "stream": False,
            },
            allow_redirects=False,
            timeout=(5, 120),
        )
        response.raise_for_status()
        if response.json().get("status") != "success":
            raise RuntimeError("模型模板設定失敗")
    progress("translation_model", 100)
