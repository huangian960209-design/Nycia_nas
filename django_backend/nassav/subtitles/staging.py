"""Keep Runner writes private until the parent accepts a complete set of tracks."""

import hashlib
import json
import stat
from pathlib import Path


def _check_directory(directory):
    if not directory.is_dir() or directory.is_symlink() or directory.is_junction():
        raise ValueError("字幕暫存目錄無效")


def redirect_outputs(engine, video, directory):
    """Install after multilingual.install_tracks, without importing Django in UAV."""
    directory = Path(directory)
    _check_directory(directory)
    primary = Path(video).resolve()
    paths = engine.subtitle_paths
    provenance = engine._subtitle_provenance_path
    staged = {
        lang: str(directory / Path(path).name) for lang, path in paths(video).items()
    }
    manifest = str(directory / Path(provenance(video)).name)

    # The Runner may pass the Windows short name of the video's parent. Repair
    # clips are independent media with their own short-lived output directory.
    def subtitle_paths(video_path):
        return (
            staged.copy()
            if Path(video_path).resolve() == primary
            else paths(video_path)
        )

    def provenance_path(video_path):
        return (
            manifest
            if Path(video_path).resolve() == primary
            else provenance(video_path)
        )

    engine.subtitle_paths = subtitle_paths
    engine._subtitle_provenance_path = provenance_path


def _read(path, *, private=False, limit=None):
    from .files import MAX_BYTES

    try:
        info = path.lstat()
    except FileNotFoundError:
        return None
    if not stat.S_ISREG(info.st_mode) or (private and info.st_nlink != 1):
        raise ValueError("字幕檔案路徑無效")
    if limit is None:
        limit = MAX_BYTES if path.suffix == ".srt" else 64 * 1024
    with path.open("rb") as stream:
        content = stream.read(limit + 1)
    if len(content) > limit:
        raise ValueError("字幕或來源資訊過大")
    return content


def _digest(content):
    return hashlib.sha256(content).hexdigest() if content is not None else None


def _validate(manifest, tracks):
    from .files import parse_srt

    if not manifest:
        raise ValueError("缺少字幕來源資訊")
    payload = json.loads(manifest.decode("utf-8"))
    if (
        not isinstance(payload, dict)
        or payload.get("schema") != 1
        or payload.get("kind") != "uav_subtitle_provenance"
        or not isinstance(payload.get("tracks"), dict)
    ):
        raise ValueError("字幕來源資訊無效")
    for lang, content in tracks.items():
        parse_srt(content.decode("utf-8-sig"))
        entry = payload["tracks"].get(lang)
        if not isinstance(entry, dict) or entry.get("srt_sha256") != _digest(content):
            raise ValueError("待發布字幕與來源資訊不符")


def prepare_outputs(video, directory):
    """Snapshot legacy sidecars. The caller holds the publication lock and journal."""
    from .files import LANGUAGES, sidecar
    from .versions import atomic

    video, directory = Path(video), Path(directory)
    directory.mkdir(parents=True, exist_ok=False)
    _check_directory(directory)
    manifest = video.with_suffix(".uav-subtitles.json")
    legacy = video.with_suffix(".jable-subtitles.json")
    languages = {sidecar(video, lang, legacy=True): lang for lang in LANGUAGES}
    originals = {}
    for path in (*languages, legacy, manifest):
        content = _read(path)
        originals[path] = _digest(content)
        if content is not None:
            (directory / path.name).write_bytes(content)

    def publish():
        _check_directory(directory)
        allowed = {directory / path.name for path in originals}
        if any(path not in allowed for path in directory.iterdir()):
            raise ValueError("字幕暫存目錄包含無關檔案")
        changes = {}
        metadata = None
        for path, before in originals.items():
            content = _read(directory / path.name, private=True)
            if path == manifest:
                metadata = content
            if _digest(content) == before:
                continue
            if content is None or path == legacy or languages.get(path) == "und":
                raise ValueError("無法刪除或變更原有字幕檔案")
            changes[path] = content
        if changes:
            _validate(
                metadata,
                {languages[p]: data for p, data in changes.items() if p in languages},
            )
        for path, before in originals.items():
            if _digest(_read(path)) != before:
                raise ValueError("影片旁的字幕已在外部變更，已停止發布")
        for path, data in changes.items():
            atomic(path, data)

    return publish


def artifacts(video, data):
    """Only published derivatives move with the tracks, never inference caches."""
    from .entities import entity_path
    from .postprocess import cache_path

    timing = cache_path(video, data)
    return timing, timing.with_suffix(".history.json"), entity_path(video, data)


def prepare_publication(video, data, work):
    from .versions import atomic

    publish_tracks = prepare_outputs(video, work / "staged")
    destinations = artifacts(video, data)
    copies = artifacts(video, work / "artifacts")
    limit = 64 * 1024 * 1024
    originals = {}
    for path, copy in zip(destinations, copies, strict=True):
        content = _read(path, limit=limit)
        originals[path] = _digest(content)
        if content is not None:
            atomic(copy, content)
    (work / "stage-output").touch()

    def publish():
        changed = {}
        for path, copy in zip(destinations, copies, strict=True):
            if _digest(_read(path, limit=limit)) != originals[path]:
                raise ValueError("字幕資料已變更，請重新確認後再試")
            if copy.parent.exists():
                _check_directory(copy.parent)
            content = _read(copy, limit=limit, private=True)
            if content is not None and _digest(content) != originals[path]:
                expected = list if path.name.endswith(".history.json") else dict
                if not isinstance(json.loads(content), expected):
                    raise ValueError("暫存字幕資料格式無效")
                changed[path] = content
        publish_tracks()
        for path, content in changed.items():
            atomic(path, content)

    return publish
