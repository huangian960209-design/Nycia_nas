"""Phase 6D. Run uv run python -m pytest tests/test_subtitle_pause_boundaries.py -q."""

import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from nassav.subtitles import runner
from nassav.subtitles.recognition_recovery import install_whisper_batch_recovery
from nassav.subtitles.translation import OllamaTranslationProvider


def control(work, stages):
    return runner.RunnerControl(work, lambda stage, pct: stages.append((stage, pct)))


def translate(item, stop):
    return item.translate(["原文"], "ja", "en", lambda *_: None, stop)


@pytest.mark.parametrize("pause_at", ["draft", "refine"])
def test_pause_finishes_only_current_stream_and_keeps_verified_stages(
    tmp_path, pause_at
):
    stages = []
    stop = control(tmp_path, stages)
    requests = []

    class Response:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def raise_for_status(self):
            pass

        def iter_lines(self):
            phase = "refine" if requests else "draft"
            requests.append(phase)
            if phase == pause_at:
                (tmp_path / "pause").touch()
            yield b'{"message":{"content":"complete "}}'
            yield json.dumps({"message": {"content": phase}, "done": True}).encode()

    def provider():
        return OllamaTranslationProvider(
            tmp_path / "data",
            identity="same",
            refine=True,
            session=SimpleNamespace(post=lambda *a, **kw: Response()),
        )

    with pytest.raises(InterruptedError):
        translate(provider(), stop)
    assert requests == (["draft"] if pause_at == "draft" else ["draft", "refine"])
    assert stages == ([("refine", None)] if pause_at == "refine" else [])
    resumed = provider()
    assert translate(resumed, control(tmp_path / "other", stages)) == [
        "complete refine"
    ]
    assert resumed.report()["draft_hits"] == 1
    assert resumed.report()["refine_hits"] == int(pause_at == "refine")
    assert requests == ["draft", "refine"]
    assert stages == [("refine", None)]


def test_pause_while_waiting_avoids_inference(tmp_path):
    stop = control(tmp_path, [])
    item = OllamaTranslationProvider(tmp_path, identity="same", refine=True)
    item.request = lambda *_: pytest.fail("request after pause")

    def wait(recheck):
        (tmp_path / "pause").touch()

    item.before_inference = wait
    with pytest.raises(InterruptedError):
        translate(item, stop)


def test_native_pause_waits_for_complete_checkpoint_and_resumes_only_missing(
    tmp_path, closed_native_outputs
):
    names = ["island-00000.wav", "island-00001.wav"]
    for name in ["whisper.exe", "model.bin", *names]:
        (tmp_path / name).write_bytes(name.encode())
    data = tmp_path / "data"
    calls = []
    stop = control(tmp_path, [])

    def check(cancelled):
        if cancelled and cancelled():
            raise InterruptedError()

    def parse(payload, island, duration):
        if payload.get("invalid"):
            raise ValueError("invalid timing")
        return []

    def process(command, log, cancel, *, cwd, heartbeat_callback):
        active = [name for name in names if name in command]
        calls.append(active)
        if len(calls) == 1:
            (tmp_path / "pause").touch()
            path = tmp_path / (active[0] + ".json")
            for invalid in ('{"invalid":', '{"invalid":true}'):
                path.write_text(invalid)
                heartbeat_callback()
                assert not cancel(), "incomplete window is not a safe point"
        for name in active:
            (tmp_path / (name + ".json")).write_text('{"invalid":false}')
            heartbeat_callback()
            check(cancel)

    def batch(executable, model, work, active, index, cancel, **kwargs):
        engine._run_process(
            engine._whisper_cli_batch_args(executable, model, active),
            str(tmp_path / "batch.log"),
            cancel,
            cwd=work,
        )
        return [{"invalid": False} for _ in active]

    engine = SimpleNamespace(
        _whisper_cli_batch_args=lambda exe, model, active: [
            exe,
            "-m",
            model,
            *[arg for name in active for arg in ("-f", name)],
        ],
        _run_whisper_cli_batch=batch,
        _run_process=process,
        _validate_pcm16_wav=lambda _: (16000, 1.0),
        _check_cancel=check,
        _parse_whisper_cli_payload=parse,
        _nassav_native_receipt=lambda *_: {"device": "cpu"},
        _atomic_write_text=lambda path, text: Path(path).write_text(
            text, encoding="utf-8"
        ),
        SpeechIsland=lambda start, end: SimpleNamespace(start=start, end=end),
        SubtitleError=ValueError,
    )
    install_whisper_batch_recovery(engine, data, control=stop)

    def invoke():
        return engine._run_whisper_cli_batch(
            str(tmp_path / "whisper.exe"),
            str(tmp_path / "model.bin"),
            str(tmp_path),
            names,
            0,
            stop,
        )

    with pytest.raises(InterruptedError):
        invoke()
    assert len(list((data / "recognition-windows").glob("*.json"))) == 1
    (tmp_path / "pause").unlink()
    assert len(invoke()) == 2
    assert calls == [names, [names[1]]]


def test_cancel_remains_immediate_inside_native_window(tmp_path):
    stop = control(tmp_path, [])
    with stop.native_window():
        (tmp_path / "pause").touch()
        assert not stop()
        (tmp_path / "cancel").touch()
        assert stop()
