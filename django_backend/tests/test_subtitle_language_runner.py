"""Run the actual isolated bridge on a local fixture, without downloading models."""

import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest
from nassav.subtitles.files import parse_srt
from nassav.subtitles.postprocess import cache_path

ROOT = Path(__file__).resolve().parents[1]
RUNTIME = ROOT / ".subtitle-venv/Scripts/python.exe"


@pytest.mark.skipif(
    not os.getenv("NYXIA_TEST_SUBTITLE_DATA"),
    reason="Requires local pinned runtime and test audio",
)
@pytest.mark.parametrize("key", ["balanced", "paraformer", "sensevoice"])
def test_mandarin_runner_preserves_raw_reuses_cache_and_protects_edits(tmp_path, key):
    data = Path(os.environ["NYXIA_TEST_SUBTITLE_DATA"]).resolve()
    video = tmp_path / "example.wav"
    shutil.copyfile(data / "test-audio/zh-TW.wav", video)

    def run(mode, operation="generate", quality=key):
        work = tmp_path / f"{mode}-{operation}"
        work.mkdir()
        (work / "glossary.json").write_text(
            json.dumps({"优优卡": "悠遊卡", "悠悠卡": "悠遊卡"}), encoding="utf-8"
        )
        result = subprocess.run(
            [
                str(RUNTIME),
                str(ROOT / "nassav/subtitles/runner.py"),
                "--data",
                str(data),
                "--work",
                str(work),
                "--video",
                str(video),
                "--source-language",
                "zh",
                "--mode",
                mode,
                "--quality",
                quality,
                "--asr-backend",
                "cpu",
                "--operation",
                operation,
                "--translation",
                "hy-mt3",
            ],
            capture_output=True,
            timeout=180,
        )
        assert result.returncode == 0, result.stderr.decode(errors="replace")[-2000:]
        return json.loads((work / "result.json").read_text(encoding="utf-8"))

    initial = run("zh")
    assert initial["detected_language"] == "zh" and initial["recognizer"] == key
    assert not video.with_suffix(".ja.srt").exists()
    original = video.with_suffix(".source.srt").read_bytes()
    source = parse_srt(original.decode("utf-8-sig"))
    output = video.with_suffix(".zh-TW.srt")
    traditional = parse_srt(output.read_text(encoding="utf-8-sig"))
    assert [row[0] for row in source] == [row[0] for row in traditional]
    assert "車站" in "".join(cue for _, cue in traditional)
    assert "悠遊卡" in "".join(cue for _, cue in traditional)
    cache = json.loads(cache_path(video, data).read_text(encoding="utf-8"))
    assert all(c["language"] == "zh" for c in cache["records"])
    assert run("zh-CN", "retranslate", "extreme")["asr_cache_hit"]
    assert video.with_suffix(".source.srt").read_bytes() == original
    assert "车站" in video.with_suffix(".zh-CN.srt").read_text(encoding="utf-8-sig")
    manual = "1\n00:00:00,000 --> 00:00:01,000\n保留手改\n"
    output.write_text(manual, encoding="utf-8")
    assert run("zh", "regenerate")["skipped_manual"]
    assert output.read_text(encoding="utf-8") == manual
