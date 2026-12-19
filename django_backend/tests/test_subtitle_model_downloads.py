"""The alias must refer to a pinned local blob even when upstream tags change."""

import contextlib
from pathlib import Path
from types import SimpleNamespace

import pytest
import requests
from nassav.subtitles.catalog import prepare_model


@pytest.mark.parametrize(
    "key,expected,filename,size",
    [
        (
            "hy-mt3",
            "bae6e591103654ff43ef0de7d1492f6e6df1f955505f6bb2cc52e86fc399a942",
            "Hy-MT3-1.8B-Q4_K_M.gguf",
            1348432160,
        ),
        (
            "hy-mt3-7b",
            "e08a5098918c6615e1a84fbe714637237bfdc832e17761bdde4bb65878eb17c9",
            "Hy-MT3-7B-Q4_K_M.gguf",
            5145531232,
        ),
    ],
)
@pytest.mark.parametrize("cache", ["hit", "miss", "invalid"])
def test_pinned_weights_only(
    tmp_path, monkeypatch, key, expected, filename, size, cache
):
    blob = f"http://127.0.0.1:11434/api/blobs/sha256:{expected}"
    installed = cache == "hit"
    published = []

    def head(session, url, **kwargs):
        assert url == blob
        return SimpleNamespace(
            status_code=200 if installed else 404, raise_for_status=lambda: None
        )

    def post(session, url, **kwargs):
        nonlocal installed
        if url == blob:
            assert not installed and b"".join(kwargs["data"]) == b"verified"
            installed = True
        else:
            assert installed and url == "http://127.0.0.1:11434/api/create"
            published.append(kwargs["json"])
        return SimpleNamespace(
            raise_for_status=lambda: None, json=lambda: {"status": "success"}
        )

    def verified(url, dest, total, sha, stage, progress, cancelled):
        assert not installed
        assert (total, sha) == (size, expected)
        assert url.startswith("https://huggingface.co/tencent/")
        assert url.endswith("/" + filename)
        assert len(url.split("/")[-2]) == 40
        if cache == "invalid":
            raise ValueError("mismatch")
        Path(dest).write_bytes(b"verified")
        return dest

    monkeypatch.setattr(requests.Session, "head", head)
    monkeypatch.setattr(requests.Session, "post", post)
    engine = SimpleNamespace(
        _cache_root=lambda: str(tmp_path),
        _check_cancel=lambda check: None,
        _interprocess_cache_lock=lambda *args: contextlib.nullcontext(),
        _download_verified=verified,
    )
    if cache == "invalid":
        with pytest.raises(ValueError, match="mismatch"):
            prepare_model(engine, key, lambda *_: None, lambda: False)
        assert not published
    else:
        prepare_model(engine, key, lambda *_: None, lambda: False)
        assert len(published) == 1
        assert published[0]["files"] == {filename: f"sha256:{expected}"}
        assert "from" not in published[0]
    assert not list(tmp_path.rglob("*.gguf"))
