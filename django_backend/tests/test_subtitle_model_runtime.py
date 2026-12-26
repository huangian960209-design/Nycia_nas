"""Phase 4A ownership, immutable catalog, cancellation and whole-phase release.

Run: uv run pytest tests/test_subtitle_model_runtime.py -q
No models, GPU or real shared Ollama calls.
"""

from contextlib import contextmanager
import hashlib
import json
from types import SimpleNamespace

import pytest

from nassav.subtitles import model_runtime
from nassav.subtitles.asr_backend import ASRBackend

MODEL = "nassav-hymt3:7b-q4"


@pytest.mark.parametrize("parallel", [0, 3, -1, 8])
def test_private_parallel_setting_is_bounded(tmp_path, parallel):
    with pytest.raises(ValueError, match="parallelism"):
        model_runtime.ScopedOllamaRuntime(tmp_path, [], parallel=parallel)


def test_private_flash_setting_rejects_non_boolean(tmp_path):
    with pytest.raises(ValueError, match="flash attention"):
        model_runtime.ScopedOllamaRuntime(tmp_path, [], flash_attention="true")


@pytest.fixture
def catalog(tmp_path):
    root = tmp_path / "source"
    blob = b"immutable-weights"
    sha = hashlib.sha256(blob).hexdigest()
    path = root / "blobs" / ("sha256-" + sha)
    path.parent.mkdir(parents=True)
    path.write_bytes(blob)
    payload = json.dumps(
        {"config": {"digest": "sha256:" + sha, "size": len(blob)}, "layers": []}
    ).encode()
    manifest = root / "manifests-v2/ollama.com/library/nassav-hymt3/7b-q4"
    manifest.parent.mkdir(parents=True)
    manifest.write_bytes(payload)
    return root, hashlib.sha256(payload).hexdigest(), path, manifest


def test_private_catalog_only_links_verified_blobs_and_copies_manifest(
    catalog, tmp_path
):
    source, identity, blob, manifest = catalog
    target = tmp_path / "private"
    model_runtime.prepare_catalog(source, target, MODEL, identity)
    import os

    assert os.path.samefile(blob, target / "blobs" / blob.name)
    assert (target / manifest.relative_to(source)).read_bytes() == manifest.read_bytes()
    assert not os.path.samefile(manifest, target / manifest.relative_to(source))


def test_changed_model_identity_is_rejected_before_linking(catalog, tmp_path):
    source, _, _, _ = catalog
    with pytest.raises(ValueError, match="identity differs"):
        model_runtime.prepare_catalog(source, tmp_path / "private", MODEL, "old")
    assert not (tmp_path / "private").exists()


def test_unexpected_private_blob_is_not_overwritten(catalog, tmp_path):
    source, identity, blob, _ = catalog
    target = tmp_path / "private"
    (target / "blobs").mkdir(parents=True)
    (target / "blobs" / blob.name).write_bytes(blob.read_bytes())
    with pytest.raises(ValueError, match="immutable source"):
        model_runtime.prepare_catalog(source, target, MODEL, identity)


class Response:
    def __init__(self, data):
        self.data = data

    def json(self):
        return self.data

    def raise_for_status(self):
        pass


def test_foreign_shared_models_never_receive_unload(tmp_path, monkeypatch):
    calls = []
    session = SimpleNamespace(
        trust_env=True,
        get=lambda url, **kw: (
            calls.append(url),
            Response({"models": [{"name": MODEL}]}),
        )[1],
    )
    runtime = model_runtime.ScopedOllamaRuntime(
        tmp_path, [], binary="ollama", session=session
    )
    monkeypatch.setattr(model_runtime.os, "name", "nt")
    assert (
        runtime.open(MODEL, "identity", lambda: False) == model_runtime.SHARED_ENDPOINT
    )
    runtime.close()
    assert calls == [model_runtime.SHARED_ENDPOINT + "/api/ps"]


def test_active_request_prevents_model_release(tmp_path):
    runtime = model_runtime.ScopedOllamaRuntime(tmp_path, [])
    with runtime.request_scope():
        with pytest.raises(RuntimeError, match="requests are active"):
            runtime.close()
    runtime.close()


def test_replaced_listener_never_receives_unload(tmp_path, monkeypatch):
    calls = []
    events = []
    runtime = model_runtime.ScopedOllamaRuntime(
        tmp_path,
        events,
        session=SimpleNamespace(trust_env=False, post=lambda *a, **kw: calls.append(a)),
    )
    runtime.endpoint = "http://127.0.0.1:12345"
    runtime.process = SimpleNamespace(pid=12, poll=lambda: None)
    monkeypatch.setattr(model_runtime, "listener_pid", lambda port: 99)

    def stop():
        calls.append("stop-own-process")
        runtime.process = None

    monkeypatch.setattr(runtime, "_stop", stop)
    with pytest.raises(RuntimeError, match="ownership lost"):
        with runtime.request_scope():
            pass
    runtime.close()
    assert calls == ["stop-own-process"]
    assert events[-1]["unload_confirmed"] is False


def test_identity_failure_cannot_fall_back_to_different_shared_model(
    tmp_path, monkeypatch
):
    runtime = model_runtime.ScopedOllamaRuntime(
        tmp_path,
        [],
        binary="ollama",
        session=SimpleNamespace(
            trust_env=False, get=lambda *a, **kw: Response({"models": []})
        ),
    )

    def reject(*args):
        raise model_runtime.ModelIdentityError("changed identity")

    # Exercise the owned-runtime path without changing pathlib's platform.
    monkeypatch.setattr(model_runtime, "os", SimpleNamespace(name="nt"))
    monkeypatch.setattr(model_runtime, "prepare_catalog", reject)
    with pytest.raises(model_runtime.ModelIdentityError, match="changed identity"):
        runtime.open(MODEL, "identity", lambda: False)


@pytest.fixture
def phase(tmp_path, monkeypatch):
    monkeypatch.setenv("NASSAV_SUBTITLE_GPU_LOCK_DIR", str(tmp_path / "lock"))
    monkeypatch.setattr("nassav.subtitles.asr_backend.free_vram", lambda: 8192)
    events = []

    class Runtime:
        def __init__(self, root, receipt):
            self.receipt = receipt

        def open(self, model, identity, cancelled):
            if cancelled():
                raise InterruptedError()
            events.append("open")
            return "http://127.0.0.1:12345"

        @contextmanager
        def request_scope(self):
            events.append("request")
            yield

        def close(self):
            events.append("close")

    monkeypatch.setattr(model_runtime, "ScopedOllamaRuntime", Runtime)
    provider = SimpleNamespace(
        model=MODEL, identity="same-weights", endpoint=model_runtime.SHARED_ENDPOINT
    )
    engine = SimpleNamespace(
        _nassav_translation_provider=provider, translate_cues=lambda: provider.endpoint
    )
    return engine, events


def test_dynamic_reuses_model_for_two_whole_tracks_then_releases(tmp_path, phase):
    engine, events = phase
    backend = ASRBackend(tmp_path, "cpu", lifecycle="dynamic")
    backend.guard_translation(engine, lambda: False, expected_calls=2)
    assert engine.translate_cues().endswith(":12345")
    assert events == ["open", "request"]
    engine.translate_cues()
    assert events == ["open", "request", "request", "close"]
    assert engine._nassav_translation_provider.endpoint == model_runtime.SHARED_ENDPOINT


def test_release_strategy_restarts_only_between_complete_tracks(tmp_path, phase):
    engine, events = phase
    backend = ASRBackend(tmp_path, "cpu", lifecycle="release")
    backend.guard_translation(engine, lambda: False, expected_calls=2)
    engine.translate_cues()
    engine.translate_cues()
    assert events == ["open", "request", "close", "open", "request", "close"]


def test_unused_cached_track_is_closed_at_phase_finish(tmp_path, phase):
    engine, events = phase
    backend = ASRBackend(tmp_path, "cpu")
    backend.guard_translation(engine, lambda: False, expected_calls=2)
    engine.translate_cues()
    backend.finish_translation()
    backend.finish_translation()
    assert events.count("close") == 1


def test_cancellation_releases_phase_and_does_not_retry_shared(tmp_path, phase):
    engine, events = phase
    backend = ASRBackend(tmp_path, "cpu")
    backend.guard_translation(engine, lambda: True)
    with pytest.raises(InterruptedError):
        engine.translate_cues()
    assert not events


def cached_engine(tmp_path, *, source="ja"):
    from nassav.subtitles.translation import OllamaTranslationProvider

    provider = OllamaTranslationProvider(
        tmp_path, model=MODEL, identity="same-weights", refine=True
    )
    provider.request = lambda prompt, cancelled: "Good morning"

    def translate(target="en", text="おはよう"):
        return provider.translate([text], source, target, lambda _: None, lambda: False)

    return SimpleNamespace(
        _nassav_translation_provider=provider, translate_cues=translate
    )


@pytest.mark.parametrize("lifecycle", ["shared", "release", "dynamic"])
@pytest.mark.parametrize("keep_final", [True, False])
def test_cache_only_work_skips_gpu_and_ollama(tmp_path, phase, lifecycle, keep_final):
    _, events = phase
    engine = cached_engine(tmp_path)
    assert engine.translate_cues() == ["Good morning"]
    provider = engine._nassav_translation_provider
    if not keep_final:
        with provider.cache() as cache:
            cache.execute("DELETE FROM translations WHERE length(key)=64")
    backend = ASRBackend(tmp_path, "cpu", lifecycle=lifecycle)
    backend.guard_translation(engine, lambda: False)
    assert engine.translate_cues() == ["Good morning"]
    assert provider.report()["final_hits"] == int(keep_final)
    assert provider.report()["refine_hits"] == int(not keep_final)
    assert not events
    assert not backend.report()["events"]


def test_first_real_miss_is_review_on_second_language(tmp_path, phase):
    _, events = phase
    engine = cached_engine(tmp_path)
    engine.translate_cues()
    engine.translate_cues("zh-TW")
    provider = engine._nassav_translation_provider
    with provider.cache() as cache:
        cache.execute(
            "DELETE FROM translations WHERE rowid IN (SELECT rowid FROM translations ORDER BY rowid DESC LIMIT 2)"
        )
    calls = []

    def request(prompt, cancelled):
        calls.append((provider.endpoint, prompt.startswith("Translate the Japanese")))
        return "早安"

    provider.request = request
    backend = ASRBackend(tmp_path, "cpu")
    backend.guard_translation(engine, lambda: False, expected_calls=2)
    assert engine.translate_cues() == ["Good morning"]
    assert not backend.events and not events
    assert engine.translate_cues("zh-TW") == ["早安"]
    assert calls == [("http://127.0.0.1:12345", True)]
    assert events == ["open", "request", "close"]
    assert provider.endpoint == model_runtime.SHARED_ENDPOINT


def test_waiting_for_gpu_rechecks_newly_published_stages(tmp_path, phase, monkeypatch):
    # The competing worker publishes while this translation waits for its lease.
    from nassav.subtitles import asr_backend

    _, events = phase
    engine = cached_engine(tmp_path)
    other = cached_engine(tmp_path)

    @contextmanager
    def wait(*args, **kwargs):
        other.translate_cues()
        yield 0.01

    monkeypatch.setattr(asr_backend, "gpu_lease", wait)
    provider = engine._nassav_translation_provider
    provider.request = lambda *_: pytest.fail("committed stage recomputed after wait")
    backend = ASRBackend(tmp_path, "cpu")
    backend.guard_translation(engine, lambda: False)
    assert engine.translate_cues() == ["Good morning"]
    assert not events
    assert provider.report()["draft_requests"] == 0


def test_multilingual_session_starts_only_for_uncached_inference(tmp_path, phase):
    _, events = phase
    engine = cached_engine(tmp_path, source="zh")
    provider = engine._nassav_translation_provider
    engine.translate_cues(text="早安")
    backend = ASRBackend(tmp_path, "cpu")
    with backend.translation_session(provider, lambda: False):
        assert engine.translate_cues(text="早安") == ["Good morning"]
        assert not backend.events and not events
        engine.translate_cues(text="您好")
        assert provider.endpoint.endswith(":12345")
    assert events == ["open", "request", "close"]
    assert provider.endpoint == model_runtime.SHARED_ENDPOINT


@pytest.fixture
def owned_server(tmp_path, monkeypatch):
    session = SimpleNamespace(trust_env=False, post=lambda *a, **kw: Response({}))
    runtime = model_runtime.ScopedOllamaRuntime(tmp_path, [], session=session)
    runtime.endpoint = "http://127.0.0.1:12345"
    runtime.process = SimpleNamespace(pid=42, poll=lambda: None)
    monkeypatch.setattr(model_runtime, "listener_pid", lambda port: 42)
    monkeypatch.setattr(runtime, "_stop", lambda: setattr(runtime, "process", None))
    return runtime


def test_unload_waits_for_explicit_empty_list_after_transient_timeout(owned_server):
    replies = iter([model_runtime.requests.ReadTimeout(), {}, {"models": []}])

    def status(*args, **kwargs):
        reply = next(replies)
        if isinstance(reply, Exception):
            raise reply
        return Response(reply)

    owned_server.session.get = status
    owned_server.close()
    assert owned_server.events[-1]["unload_confirmed"]
    assert owned_server.process is None
    assert next(replies, None) is None


def test_unload_rejects_missing_model_list_if_owner_disappears(owned_server):
    def status(*args, **kwargs):
        owned_server.process = None
        return Response({})

    owned_server.session.get = status
    owned_server.close()
    assert not owned_server.events[-1]["unload_confirmed"]


def test_slow_private_startup_can_finish_without_shared_fallback(
    owned_server, monkeypatch
):
    clock = [0.0]
    monkeypatch.setattr(
        model_runtime,
        "time",
        SimpleNamespace(
            monotonic=lambda: clock[0],
            sleep=lambda s: clock.__setitem__(0, clock[0] + s),
        ),
    )

    def tags(url, timeout):
        clock[0] += timeout
        if clock[0] < 22:
            raise model_runtime.requests.ReadTimeout()
        return Response({"models": [{"name": MODEL, "digest": "expected"}]})

    owned_server.session.get = tags
    owned_server._wait_for_model(12345, MODEL, "expected", lambda: False)
    assert 22 <= clock[0] <= 30
    with pytest.raises(model_runtime.ModelIdentityError):
        owned_server._wait_for_model(12345, MODEL, "different", lambda: False)


def test_startup_timeout_and_cancellation_are_bounded(owned_server, monkeypatch):
    clock = [0.0]
    monkeypatch.setattr(
        model_runtime,
        "time",
        SimpleNamespace(
            monotonic=lambda: clock[0],
            sleep=lambda s: clock.__setitem__(0, clock[0] + s),
        ),
    )

    def tags(url, timeout):
        clock[0] += timeout
        raise model_runtime.requests.ReadTimeout()

    owned_server.session.get = tags
    with pytest.raises(InterruptedError):
        owned_server._wait_for_model(12345, MODEL, "same", lambda: clock[0] > 2)
    assert clock[0] <= 5
    clock[0] = 0
    with pytest.raises(TimeoutError):
        owned_server._wait_for_model(12345, MODEL, "same", lambda: False)
    assert 25 <= clock[0] <= 30


@pytest.mark.parametrize(
    "failure", [InterruptedError, model_runtime.requests.ConnectionError]
)
def test_first_stream_failure_restores_endpoint_and_releases_lease(
    tmp_path, phase, failure
):
    from nassav.subtitles.asr_backend import gpu_lease

    _, events = phase
    engine = cached_engine(tmp_path)
    provider = engine._nassav_translation_provider
    backend = ASRBackend(tmp_path, "cpu")
    backend.guard_translation(engine, lambda: False, expected_calls=2)

    def interrupted(prompt, cancelled):
        assert provider.endpoint.endswith(":12345")
        raise failure("stream failed")

    provider.request = interrupted
    with pytest.raises(failure, match="stream failed"):
        engine.translate_cues()
    backend.finish_translation()
    assert provider.endpoint == model_runtime.SHARED_ENDPOINT
    assert provider.before_inference is None
    assert events == ["open", "request", "close"]
    with gpu_lease(backend.lock_root, lambda: False, timeout=0):
        with provider.cache() as db:
            assert db.execute("SELECT count(*) FROM translations").fetchone() == (0,)


@pytest.mark.parametrize("lifecycle", ["dynamic", "release", "shared"])
def test_vram_shortage_stops_before_open_even_for_cpu_asr(tmp_path, phase, lifecycle):
    engine, calls = phase
    backend = ASRBackend(
        tmp_path, "cpu", lifecycle=lifecycle, memory=lambda: 300, timeout=0
    )
    backend.guard_translation(engine, lambda: False)
    with pytest.raises(ValueError, match="顯存"):
        engine.translate_cues()
    assert calls == []
    assert backend.events[0]["vram_budget"]["outcome"] == "timeout"
    from nassav.subtitles.asr_backend import gpu_lease

    with gpu_lease(backend.lock_root, lambda: False, timeout=0):
        pass


def test_entities_do_not_open_a_second_model_when_gpu_busy(tmp_path, phase):
    _, calls = phase
    backend = ASRBackend(tmp_path, "cpu", memory=lambda: 100, timeout=0)
    with pytest.raises(ValueError, match="顯存"):
        with backend.ollama_session(MODEL, "same-weights", lambda: False):
            pytest.fail("entities started under GPU pressure")
    assert calls == []


def test_waiting_for_player_is_cancellable_without_starting_a_service(tmp_path, phase):
    engine, calls = phase
    notifications = []
    backend = ASRBackend(
        tmp_path,
        "cpu",
        memory=lambda: 0,
        progress=lambda *args: notifications.append(args),
    )
    backend.guard_translation(engine, lambda: bool(notifications))
    with pytest.raises(InterruptedError):
        engine.translate_cues()
    assert notifications == [("waiting_gpu", None)]
    assert not calls
    assert backend.events[0]["vram_budget"]["outcome"] == "cancelled"


def test_exact_gpu_resident_is_not_counted_twice_or_unloaded(
    tmp_path, phase, monkeypatch
):
    from nassav.subtitles import gpu_budget

    engine, calls = phase

    def models(endpoint):
        assert endpoint == model_runtime.SHARED_ENDPOINT
        return [
            {
                "name": MODEL,
                "digest": "same-weights",
                "size": 5792333823,
                "size_vram": 5792333823,
                "context_length": 4096,
            }
        ]

    monkeypatch.setattr(gpu_budget, "read_models", models)
    backend = ASRBackend(tmp_path, "cpu", memory=lambda: 1250, timeout=0)
    backend.guard_translation(engine, lambda: False)
    assert engine.translate_cues() == model_runtime.SHARED_ENDPOINT
    assert not calls
    assert backend.events[0]["vram_budget"]["outcome"] == "resident"
    assert backend.events[0]["vram_available_mib"] == 1250


def test_other_service_cannot_lend_its_vram(tmp_path, phase, monkeypatch):
    from nassav.subtitles import gpu_budget

    engine, calls = phase
    monkeypatch.setattr(
        gpu_budget,
        "read_models",
        lambda endpoint: [
            {
                "name": "other",
                "size": 5792333823,
                "size_vram": 5792333823,
                "context_length": 4096,
                "digest": "foreign",
            }
        ],
    )
    backend = ASRBackend(tmp_path, "cpu", memory=lambda: 5524, timeout=0)
    backend.guard_translation(engine, lambda: False)
    with pytest.raises(gpu_budget.GpuBudgetError):
        engine.translate_cues()
    assert not calls and "foreign" not in json.dumps(backend.report())
