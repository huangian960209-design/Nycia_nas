"""Runner isolation and publication checks. Run pytest tests/test_subtitle_staging.py."""

import hashlib
import json
import os
import stat
from pathlib import Path
from types import SimpleNamespace

import pytest

SRT = b"1\n00:00:00,000 --> 00:00:01,000\nHello\n"


def manifest(**tracks):
    return json.dumps(
        {
            "schema": 1,
            "kind": "uav_subtitle_provenance",
            "tracks": {
                lang: {
                    "generator": "uav",
                    "srt_sha256": hashlib.sha256(data).hexdigest(),
                }
                for lang, data in tracks.items()
            },
        }
    ).encode()


@pytest.fixture
def movie(tmp_path):
    video = tmp_path / "影片.part.mp4"
    video.write_bytes(b"movie")
    return video, tmp_path / "staged"


def test_redirects_only_main_movie_with_legacy_and_extended_paths(movie):
    from nassav.subtitles.multilingual import install_tracks
    from nassav.subtitles.staging import prepare_outputs, redirect_outputs

    video, stage = movie
    prepare_outputs(video, stage)
    engine = SimpleNamespace(
        subtitle_paths=lambda v: {"ja": str(Path(v).with_suffix(".ja.srt"))},
        _subtitle_provenance_path=lambda v: str(
            Path(v).with_suffix(".uav-subtitles.json")
        ),
        _load_subtitle_provenance=lambda p: {},
    )
    install_tracks(engine)
    clip = stage / "repair" / "clip.wav"
    original = engine.subtitle_paths(clip)
    redirect_outputs(engine, str(video), stage)
    alias = video.parent / "staged" / ".." / video.name
    for language in ("ja", "zh-TW", "source", "yue", "zh-CN", "en"):
        assert (
            Path(engine.subtitle_paths(str(alias))[language])
            == stage / f"影片.part.{language}.srt"
        )
    assert (
        Path(engine._subtitle_provenance_path(str(alias)))
        == stage / "影片.part.uav-subtitles.json"
    )
    assert engine.subtitle_paths(clip) == original
    assert Path(engine._subtitle_provenance_path(clip)) == clip.with_suffix(
        ".uav-subtitles.json"
    )
    assert video.read_bytes() == b"movie"


def test_publish_keeps_untouched_manual_and_legacy_files_and_waits_for_success(movie):
    from nassav.subtitles.staging import prepare_outputs

    video, stage = movie
    manual = video.with_suffix(".ja.srt")
    manual.write_bytes(SRT)
    previous = manual.stat()
    old = video.with_suffix(".jable-subtitles.json")
    old.write_bytes(manifest())
    target = video.with_suffix(".zh-TW.srt")
    meta = video.with_suffix(".uav-subtitles.json")
    publish = prepare_outputs(video, stage)
    assert (stage / manual.name).read_bytes() == SRT
    assert (stage / old.name).read_bytes() == old.read_bytes()
    (stage / target.name).write_bytes(SRT)
    (stage / meta.name).write_bytes(manifest(**{"zh-TW": SRT}))
    assert not target.exists() and not meta.exists()
    publish()
    assert target.read_bytes() == SRT
    assert meta.read_bytes() == manifest(**{"zh-TW": SRT})
    assert manual.stat().st_ino == previous.st_ino
    assert manual.stat().st_mtime_ns == previous.st_mtime_ns


@pytest.mark.parametrize("change", ["edit", "delete", "create", "metadata"])
def test_external_edits_block_the_entire_publication(movie, change):
    from nassav.subtitles.staging import prepare_outputs

    video, stage = movie
    source = video.with_suffix(".ja.srt")
    source.write_bytes(SRT)
    target = video.with_suffix(".en.srt")
    meta = video.with_suffix(".uav-subtitles.json")
    meta.write_bytes(manifest(ja=SRT))
    publish = prepare_outputs(video, stage)
    assert (stage / meta.name).read_bytes() == meta.read_bytes()
    (stage / target.name).write_bytes(SRT)
    (stage / meta.name).write_bytes(manifest(ja=SRT, en=SRT))
    if change == "delete":
        source.unlink()
    else:
        {"edit": source, "create": target, "metadata": meta}[change].write_bytes(
            b"manual"
        )
    before = {
        path.name: path.read_bytes()
        for path in video.parent.iterdir()
        if path.is_file()
    }
    with pytest.raises(ValueError):
        publish()
    assert before == {
        path.name: path.read_bytes()
        for path in video.parent.iterdir()
        if path.is_file()
    }


def make_link(path, target, monkeypatch, *, symbolic):
    try:
        if symbolic:
            path.symlink_to(target)
        else:
            path.hardlink_to(target)
    except OSError as exc:
        if getattr(exc, "winerror", None) not in (5, 1314):
            raise
        # A restricted Windows account cannot create links. Supply only the
        # missing filesystem metadata, leaving valid contents and I/O real.
        path.write_bytes(target.read_bytes())
        original = Path.lstat

        def lstat(candidate):
            info = original(candidate)
            if candidate != path:
                return info
            fields = list(info)
            if symbolic:
                fields[stat.ST_MODE] = stat.S_IFLNK | 0o600
            else:
                fields[stat.ST_NLINK] = 2
            return os.stat_result(fields)

        monkeypatch.setattr(Path, "lstat", lstat)


@pytest.mark.parametrize(
    "problem",
    ["invalid SRT", "wrong hash", "invalid manifest", "unrelated", "hard link"],
)
def test_invalid_staged_set_never_partially_publishes(movie, problem, monkeypatch):
    from nassav.subtitles.staging import prepare_outputs

    video, stage = movie
    publish = prepare_outputs(video, stage)
    japanese = video.with_suffix(".ja.srt")
    english = video.with_suffix(".en.srt")
    meta = video.with_suffix(".uav-subtitles.json")
    (stage / japanese.name).write_bytes(SRT)
    content = b"bad" if problem == "invalid SRT" else SRT
    if problem == "hard link":
        make_link(
            stage / english.name, stage / japanese.name, monkeypatch, symbolic=False
        )
    else:
        (stage / english.name).write_bytes(content)
    (stage / meta.name).write_bytes(
        b"{}"
        if problem == "invalid manifest"
        else manifest(ja=SRT, en=b"wrong" if problem == "wrong hash" else content)
    )
    if problem == "unrelated":
        (stage / "different.ja.srt").write_bytes(SRT)
    with pytest.raises(ValueError):
        publish()
    assert not japanese.exists() and not english.exists() and not meta.exists()


@pytest.mark.parametrize("where", ["source", "staged"])
def test_symlink_never_used_as_a_sidecar(movie, where, monkeypatch):
    from nassav.subtitles.staging import prepare_outputs

    video, stage = movie
    if where == "staged":
        publish = prepare_outputs(video, stage)
    path = (
        video.parent if where == "source" else stage
    ) / "影片.part.uav-subtitles.json"
    other = video.parent / "unrelated.json"
    other.write_bytes(manifest())
    make_link(path, other, monkeypatch, symbolic=True)
    with pytest.raises(ValueError):
        if where == "source":
            prepare_outputs(video, stage)
        else:
            publish()
    assert other.read_bytes() == manifest()
