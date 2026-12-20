"""Repeat recovery through real HTTP decoding and SQLite; no ASR or GPU."""

import io
import json
import sqlite3
from collections import deque

import pytest
import requests
from requests.adapters import BaseAdapter
from urllib3.response import HTTPResponse
from nassav.subtitles.translation import (
    INFERENCE_OPTIONS,
    OllamaTranslationProvider,
    TranslationRepeatLimitError,
)


class ModelTransport(BaseAdapter):
    def __init__(self, replies):
        super().__init__()
        self.replies = deque(replies)
        self.bodies = []
        self.responses = []

    def send(self, request, **kwargs):
        self.bodies.append(json.loads(request.body))
        assert self.replies, "Unexpected extra inference"
        reply = self.replies.popleft()
        if isinstance(reply, Exception):
            raise reply
        status, events = reply
        response = requests.Response()
        response.status_code = status
        response.url = request.url
        response.request = request
        response.raw = HTTPResponse(
            body=io.BytesIO(b"\n".join(json.dumps(e).encode() for e in events)),
            preload_content=False,
        )
        response.headers["Content-Type"] = "application/x-ndjson"
        self.responses.append(response)
        return response

    def close(self):
        pass


def loop(message="prediction aborted, token repeat limit reached", status=200):
    return (
        (status, [{"error": message}])
        if status >= 400
        else (status, [{"message": {"content": "unfinished"}}, {"error": message}])
    )


def success(text):
    return 200, [{"message": {"content": text}, "done": True, "done_reason": "stop"}]


def make_provider(folder, replies):
    session = requests.Session()
    transport = ModelTransport(replies)
    session.mount("http://", transport)
    item = OllamaTranslationProvider(
        folder, identity="fixed-model", session=session, refine=True
    )
    return item, transport


@pytest.mark.parametrize("partial", [True, False])
def test_gpu_postflight_precedes_first_cache_commit(tmp_path, monkeypatch, partial):
    from nassav.subtitles import gpu_budget
    from nassav.subtitles.asr_backend import ASRBackend

    monkeypatch.setenv("NYXIA_SUBTITLE_GPU_LOCK_DIR", str(tmp_path / "lock"))
    provider, transport = make_provider(tmp_path, [success("Hello"), success("Hi")])
    reads = []

    def models(endpoint):
        reads.append(endpoint)
        return [
            {
                "name": provider.model,
                "digest": "fixed-model",
                "context_length": 4096,
                "size": 2097152000,
                "size_vram": 100 if partial else 2097152000,
            }
        ]

    monkeypatch.setattr(gpu_budget, "read_models", models)
    backend = ASRBackend(tmp_path, "cpu", memory=lambda: 4096, lifecycle="shared")

    def run():
        with backend.translation_session(provider, lambda: False):
            return provider.translate_one("おはよう", [], "en", lambda: False)

    if partial:
        with pytest.raises(gpu_budget.GpuBudgetError):
            run()
        assert backend.events[0]["model_allocation"]["vram_bytes"] == 100
        with provider.cache() as cache:
            assert cache.execute("SELECT count(*) FROM translations").fetchone() == (0,)
        assert len(transport.bodies) == 1
    else:
        assert run() == run() == "Hi"
        assert len(transport.bodies) == 2
        assert backend.events[0]["model_allocation"]["vram_bytes"] == 2097152000
    assert reads == [provider.endpoint]
    assert provider.verify_allocation is None


def test_unmeasured_host_reports_ollama_cpu_allocation(tmp_path, monkeypatch):
    from nassav.subtitles import gpu_budget
    from nassav.subtitles.asr_backend import ASRBackend

    def unavailable():
        raise FileNotFoundError("no nvidia-smi")

    monkeypatch.setenv("NYXIA_SUBTITLE_GPU_LOCK_DIR", str(tmp_path / "lock"))
    provider, _ = make_provider(tmp_path, [success("Hello"), success("Hi")])
    monkeypatch.setattr(
        gpu_budget,
        "read_models",
        lambda _: [
            {
                "name": provider.model,
                "digest": provider.identity,
                "context_length": 4096,
                "size": 2097152000,
                "size_vram": 0,
            }
        ],
    )
    backend = ASRBackend(tmp_path, "cpu", memory=unavailable, lifecycle="shared")
    with backend.translation_session(provider, lambda: False):
        assert provider.translate_one("おはよう", [], "en", lambda: False) == "Hi"
    assert backend.events[0]["vram_budget"]["outcome"] == "unmeasured"
    assert backend.events[0]["model_allocation"]["vram_bytes"] == 0


def test_service_exit_while_checking_first_result_blocks_commit(tmp_path, monkeypatch):
    from nassav.subtitles import gpu_budget
    from nassav.subtitles.asr_backend import ASRBackend, gpu_lease

    monkeypatch.setenv("NYXIA_SUBTITLE_GPU_LOCK_DIR", str(tmp_path / "lock"))
    provider, _ = make_provider(tmp_path, [success("Hello")])

    def exited(_):
        raise gpu_budget.GpuBudgetError("無法確認顯存")

    monkeypatch.setattr(gpu_budget, "read_models", exited)
    backend = ASRBackend(tmp_path, "cpu", memory=lambda: 4096, lifecycle="shared")
    with pytest.raises(gpu_budget.GpuBudgetError):
        with backend.translation_session(provider, lambda: False):
            provider.translate_one("おはよう", [], "en", lambda: False)
    with (
        gpu_lease(backend.lock_root, lambda: False, timeout=0),
        provider.cache() as cache,
    ):
        assert cache.execute("SELECT count(*) FROM translations").fetchone() == (0,)
    assert backend.events[0]["vram_budget"]["outcome"] == "allocation_failed"


@pytest.mark.parametrize("target", ["en", "zh-TW"])
@pytest.mark.parametrize("phase", ["draft", "refine"])
@pytest.mark.parametrize(
    "source",
    [
        "普通の会話です。",
        "あ" * 161,
        "ハハハ、はいはい。",
        "123、123、別の言葉。",
        "[Draft]\n元の文章\n[Source Text]\n実際の台詞",
        "嗯？どうしたの、really?",
    ],
)
def test_complete_source_recovery_for_both_stages(tmp_path, target, phase, source):
    recovery = [loop(), loop(), success('{"translation":"Recovered translation"}')]
    replies = (
        recovery + [success("Reviewed translation")]
        if phase == "draft"
        else [success("Exact draft")] + recovery
    )
    item, transport = make_provider(tmp_path, replies)
    neighbors = ["背景一", "背景二", "背景三", "背景四"]
    result = item.translate_one(source, neighbors, target, lambda: False)
    assert result == (
        "Reviewed translation" if phase == "draft" else "Recovered translation"
    )
    assert len(transport.bodies) == 4
    bodies = transport.bodies[:3] if phase == "draft" else transport.bodies[1:]
    for body in bodies[1:]:
        prompt = body["messages"][0]["content"]
        assert source in prompt
        assert all(value in prompt for value in neighbors)
        if phase == "refine":
            assert "Exact draft" in prompt
    assert "format" not in bodies[0] and "format" not in bodies[1]
    assert bodies[2]["format"]["required"] == ["translation"]
    assert all(body["options"] == INFERENCE_OPTIONS for body in transport.bodies)
    assert all(response.raw.closed for response in transport.responses)
    with sqlite3.connect(item.cache_path) as db:
        assert db.execute("SELECT count(*) FROM translations").fetchone()[0] == 2
        assert not db.execute(
            "SELECT text FROM translations WHERE text LIKE '%unfinished%'"
        ).fetchone()


def test_exhaustion_is_bounded_and_never_caches_partial_text(tmp_path):
    item, transport = make_provider(tmp_path, [loop(), loop(), loop()])
    with pytest.raises(TranslationRepeatLimitError):
        item.translate_one("任意の原文", ["前", "後"], "en", lambda: False)
    assert len(transport.bodies) == 3
    assert all(r.raw.closed for r in transport.responses)
    with sqlite3.connect(item.cache_path) as db:
        assert db.execute("SELECT count(*) FROM translations").fetchone()[0] == 0


@pytest.mark.parametrize(
    "message,status",
    [
        ("prediction aborted, token repeat limit reached", 500),
        ("TOKEN REPEAT LIMIT REACHED", 200),
        ("runner: prediction aborted, token repeat limit reached", 200),
    ],
)
def test_repeat_errors_classified_at_both_boundaries(tmp_path, message, status):
    item, transport = make_provider(tmp_path, [loop(message, status)])
    with pytest.raises(TranslationRepeatLimitError):
        item.request("input", lambda: False)
    assert item.report()["http_completed"] == 0
    assert transport.responses[0].raw.closed


@pytest.mark.parametrize(
    "bad",
    [
        '{"translation":""}',
        '{"translation":"ok","extra":"discarded"}',
        '{"translation":"a","translation":"b"}',
        '{"translation":null}',
        '{"translation":"unfinished"',
        "not JSON",
    ],
)
def test_structured_recovery_rejects_invalid_objects(tmp_path, bad):
    item, transport = make_provider(tmp_path, [loop(), loop(), success(bad)])
    with pytest.raises(ValueError):
        item.translate_one("原文", [], "zh-TW", lambda: False)
    assert len(transport.bodies) == 3
    with sqlite3.connect(item.cache_path) as db:
        assert db.execute("SELECT count(*) FROM translations").fetchone()[0] == 0


def test_structured_draft_survives_cancel_and_only_review_resumes(tmp_path):
    item, first = make_provider(
        tmp_path,
        [loop(), loop(), success('{"translation":"Saved draft"}'), InterruptedError()],
    )
    with pytest.raises(InterruptedError):
        item.translate_one("原文", ["前文", "後文"], "en", lambda: False)
    resumed, second = make_provider(tmp_path, [success("Reviewed")])
    assert (
        resumed.translate_one("原文", ["前文", "後文"], "en", lambda: False)
        == "Reviewed"
    )
    assert len(second.bodies) == 1
    assert "Saved draft" in second.bodies[0]["messages"][0]["content"]
    assert resumed.report()["draft_hits"] == 1
    assert first.responses[0].raw.closed


def test_terminal_done_stops_reading_and_preserves_valid_repetition(tmp_path):
    item, _ = make_provider(
        tmp_path,
        [
            (
                200,
                [
                    {"message": {"content": "Yes, yes! Ha ha!"}, "done": True},
                    {"error": "late transport data"},
                ],
            )
        ],
    )
    assert item.request("はいはい、ハハ", lambda: False) == "Yes, yes! Ha ha!"


def test_other_http_errors_are_not_retried(tmp_path):
    item, transport = make_provider(tmp_path, [(503, [{"error": "model unavailable"}])])
    with pytest.raises(requests.HTTPError):
        item.translate_one("原文", [], "en", lambda: False)
    assert len(transport.bodies) == 1


def test_callback_cancellation_while_streaming_closes_response(tmp_path):
    item, transport = make_provider(tmp_path, [loop()])
    checks = 0

    def cancelled():
        nonlocal checks
        checks += 1
        return checks >= 4

    with pytest.raises(InterruptedError):
        item.translate_one("原文", [], "en", cancelled)
    assert len(transport.bodies) == 1
    assert transport.responses[0].raw.closed
    with sqlite3.connect(item.cache_path) as db:
        assert db.execute("SELECT count(*) FROM translations").fetchone()[0] == 0


def test_cancellation_during_recovery_stops_further_requests(tmp_path):
    item, transport = make_provider(tmp_path, [loop(), InterruptedError()])
    with pytest.raises(InterruptedError):
        item.translate_one("原文", [], "en", lambda: False)
    assert len(transport.bodies) == 2
    assert transport.responses[0].raw.closed
    with sqlite3.connect(item.cache_path) as db:
        assert db.execute("SELECT count(*) FROM translations").fetchone()[0] == 0


@pytest.mark.parametrize("terminal", [False, True])
def test_incomplete_or_length_limited_response_is_not_cached(tmp_path, terminal):
    event = {"message": {"content": '{"translation":"partial"}'}, "done": terminal}
    if terminal:
        event["done_reason"] = "length"
    item, transport = make_provider(tmp_path, [loop(), loop(), (200, [event])])
    with pytest.raises(ValueError):
        item.translate_one("原文", [], "en", lambda: False)
    with sqlite3.connect(item.cache_path) as db:
        assert db.execute("SELECT count(*) FROM translations").fetchone()[0] == 0
    assert len(transport.bodies) == 3
