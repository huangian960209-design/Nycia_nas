"""Phase 6C. Run uv run python -m pytest tests/test_subtitle_gpu_budget.py -q."""

import json
from types import SimpleNamespace

import pytest
import requests

from nassav.subtitles import gpu_budget as budget
from nassav.subtitles.translation import LARGE_MODEL, MODEL


@pytest.fixture
def clock(monkeypatch):
    now = [0.0]
    monkeypatch.setattr(
        budget,
        "time",
        SimpleNamespace(
            monotonic=lambda: now[0],
            sleep=lambda t: now.__setitem__(0, now[0] + t),
        ),
    )
    return now


def test_player_releases_memory_only_after_two_samples(clock):
    readings = iter([300, 650, 6700])
    progress = []
    event = {}
    budget.admit(
        event,
        budget.for_model(LARGE_MODEL),
        lambda: next(readings),
        lambda: False,
        5,
        lambda *args: progress.append(args),
    )
    assert progress and set(progress) == {("waiting_gpu", None)}
    assert event["vram_available_mib"] == 6700
    assert event["vram_probe_wait_seconds"] == 2
    plan = event["vram_budget"]
    assert plan["samples"] == 3 and plan["initial_free_mib"] == 300
    assert plan["required_mib"] == 6556
    assert plan["outcome"] == "ready"


@pytest.mark.parametrize("model,needed", [(MODEL, 3072), (LARGE_MODEL, 6556)])
def test_model_weights_alone_do_not_admit_a_cold_load(model, needed, clock):
    plan = budget.for_model(model)
    event = {}
    with pytest.raises(budget.GpuBudgetError):
        budget.admit(event, plan, lambda: needed - 1, lambda: False, 1.5)
    assert clock[0] == 1.5
    assert event["vram_budget"]["outcome"] == "timeout"
    budget.admit({}, plan, lambda: needed, lambda: False, 0)


@pytest.mark.parametrize("bad", [None, -1, True, "unavailable", 4096.5])
def test_invalid_dedicated_memory_cannot_start_inference(bad):
    event = {}
    with pytest.raises(budget.GpuBudgetError):
        budget.admit(event, budget.WHISPER, lambda: bad, lambda: False, 0)
    assert event["vram_budget"]["outcome"] == "probe_failed"


def test_no_nvidia_tool_is_explicit_only_for_compatible_ollama_path():
    def unavailable():
        raise FileNotFoundError("private/path")

    event = {}
    budget.admit(
        event,
        budget.for_model(MODEL),
        unavailable,
        lambda: False,
        0,
        allow_unmeasured=True,
    )
    assert event["vram_budget"]["outcome"] == "unmeasured"
    assert "private" not in json.dumps(event)
    with pytest.raises(budget.GpuBudgetError):
        budget.admit({}, budget.WHISPER, unavailable, lambda: False, 0)


def test_cancellation_during_probe_wins_even_if_next_reading_would_fit(clock):
    event = {}
    with pytest.raises(InterruptedError):
        budget.admit(event, budget.WHISPER, lambda: 0, lambda: clock[0] > 0, 60)
    assert clock[0] <= 1
    assert event["vram_budget"]["outcome"] == "cancelled"


@pytest.mark.parametrize("kind", ["memory", "missing_tool", "resident"])
def test_cancel_wins_if_probe_fails_at_the_same_time(kind):
    cancelled = False
    event = {}

    def probe():
        nonlocal cancelled
        cancelled = True
        if kind == "resident":
            raise budget.GpuBudgetError("服務已退出")
        if kind == "missing_tool":
            raise FileNotFoundError()
        raise OSError()

    with pytest.raises(InterruptedError):
        budget.admit(
            event,
            budget.for_model(LARGE_MODEL),
            (lambda: 2048) if kind == "resident" else probe,
            lambda: cancelled,
            0,
            resident=probe,
            allow_unmeasured=True,
        )
    assert event["vram_budget"]["outcome"] == "cancelled"


def resident(**overrides):
    return dict(
        {
            "name": LARGE_MODEL,
            "digest": "known",
            "context_length": 4096,
            "size": 5792333823,
            "size_vram": 5792333823,
        },
        **overrides,
    )


@pytest.mark.parametrize(
    "changes",
    [
        {"name": MODEL},
        {"digest": "other"},
        {"context_length": 2048},
        {"size_vram": 0},
        {"size_vram": 123},
        {"size": False},
    ],
)
def test_foreign_or_partially_offloaded_model_cannot_supply_vram(changes):
    assert (
        budget.matching_allocation([resident(**changes)], LARGE_MODEL, "known") is None
    )


def test_model_allocation_is_not_machine_free_memory():
    assert budget.matching_allocation([resident()], LARGE_MODEL, "known") == {
        "size_bytes": 5792333823,
        "vram_bytes": 5792333823,
        "context_length": 4096,
    }


def test_private_service_exit_is_bounded_and_sanitized(monkeypatch):
    def fail(self, url, timeout, allow_redirects):
        assert not self.trust_env and timeout <= 5 and not allow_redirects
        raise requests.ConnectionError("private/path")

    monkeypatch.setattr(requests.Session, "get", fail)
    with pytest.raises(budget.GpuBudgetError) as error:
        budget.read_models("http://127.0.0.1:1234")
    assert "private" not in str(error.value)
