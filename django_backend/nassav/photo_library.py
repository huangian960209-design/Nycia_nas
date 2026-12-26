"""Validated uploads and a replaceable photo storage boundary."""

import io
import hashlib
import os
import random as _random
import warnings
import re
from abc import ABC, abstractmethod
from collections import defaultdict
from pathlib import Path
from urllib.parse import quote

from django.conf import settings
from django.db import IntegrityError, transaction
from django.core.files.uploadedfile import SimpleUploadedFile
from PIL import Image, ImageOps, UnidentifiedImageError

from .photo_models import Photo, PhotoSourceFile
from .xvideo.sidecar import filename_media_identity, parse_photo_post_html

MAX_PHOTO_BYTES = 25 * 1024 * 1024
FORMATS = {"JPEG": "jpg", "PNG": "png", "WEBP": "webp", "GIF": "gif", "AVIF": "avif"}


class PhotoStorage(ABC):
    @abstractmethod
    def path(self, photo, thumbnail: int = 0):
        """Resolve a managed photo file."""

    @abstractmethod
    def save(self, photo, raw, thumbnail):
        """Store the original and thumbnail."""

    @abstractmethod
    def delete(self, photo):
        """Remove managed files."""


class LocalPhotoStorage(PhotoStorage):
    def path(self, photo, thumbnail: int = 0):
        root = Path(
            getattr(settings, "PHOTO_DIR", Path(settings.RESOURCE_DIR) / "photos")
        )
        name = (
            f"{photo.id}.640.webp"
            if thumbnail
            else f"{photo.id}.{FORMATS[photo.format]}"
        )
        path = root / name
        if thumbnail and not path.exists():
            return root / f"{photo.id}.{FORMATS[photo.format]}"
        return path

    def save(self, photo, raw, thumbnail):
        self.path(photo).parent.mkdir(parents=True, exist_ok=True)
        try:
            self.path(photo).write_bytes(raw)
            for size, data in thumbnail.items():
                (self.path(photo).parent / f"{photo.id}.{size}.webp").write_bytes(data)
        except OSError:
            self.delete(photo)
            raise

    def delete(self, photo):
        self.path(photo).unlink(missing_ok=True)
        for size in (320, 640, 1280):
            (self.path(photo).parent / f"{photo.id}.{size}.webp").unlink(
                missing_ok=True
            )


storage = LocalPhotoStorage()


def delete_source_files(photo):
    """Delete recorded, unchanged source images only inside configured roots."""
    roots = photo_source_dirs()
    candidates = set(PhotoSourceFile.objects.values_list("path", flat=True))
    if photo.source_path:
        candidates.add(photo.source_path)
    verified = []
    for name in candidates:
        path = Path(name)
        resolved = path.resolve()
        allowed = not path.is_symlink() and any(
            resolved.is_relative_to(root) and resolved != root for root in roots
        )
        if not allowed:
            if name == photo.source_path:
                raise ValueError("來源不在設定的照片來源目錄，無法刪除")
            continue
        if not resolved.exists():
            continue
        if not resolved.is_file() or resolved.stat().st_size > MAX_PHOTO_BYTES:
            continue
        digest = hashlib.sha256(resolved.read_bytes()).hexdigest()
        if digest == photo.sha256:
            verified.append((name, resolved))
        elif name == photo.source_path:
            raise ValueError("來源原檔已變更，已保留原檔與照片庫資料")
    for name, path in verified:
        path.unlink(missing_ok=True)
        PhotoSourceFile.objects.filter(path=name).delete()


def normalize_tags(value):
    if not isinstance(value, list) or len(value) > 30:
        raise ValueError("標籤必須為清單，最多 30 個")
    if any(
        not isinstance(tag, str) or not tag.strip() or len(tag.strip()) > 50
        for tag in value
    ):
        raise ValueError("每個標籤需為 1–50 字")
    return list(dict.fromkeys(tag.strip() for tag in value))


def infer_photo_grouping(filename: str) -> dict:
    account, tweet_id, serial = filename_media_identity(filename)
    if not tweet_id:
        return {
            "source_post_key": "",
            "media_order": 0,
            "source_account": "",
            "source_url": "",
        }
    return {
        "source_post_key": f"x:{tweet_id}",
        "media_order": serial,
        "source_account": account,
        "source_url": f"https://x.com/{quote(account, safe='')}/status/{tweet_id}",
    }


def upload_photo(uploaded):
    if uploaded is None or not 0 < uploaded.size <= MAX_PHOTO_BYTES:
        raise ValueError("請選擇 25 MB 以內的照片")
    raw = uploaded.read(MAX_PHOTO_BYTES + 1)
    if len(raw) > MAX_PHOTO_BYTES:
        raise ValueError("照片不可超過 25 MB")
    digest = hashlib.sha256(raw).hexdigest()
    existing = Photo.objects.filter(sha256=digest).first()
    if existing:
        return existing
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(raw)) as image:
                image_format = image.format
                if image_format not in FORMATS:
                    raise ValueError(
                        "僅支援 JPEG、PNG、WebP、GIF、AVIF（需環境解碼支援）"
                    )
                if image.width * image.height > 40_000_000:
                    raise ValueError("照片不可超過 4,000 萬像素")
                image.verify()
            with Image.open(io.BytesIO(raw)) as image:
                image = ImageOps.exif_transpose(image)
                width, height = image.size
                thumbnails = {}
                for size in [640] if width > 640 or height > 1280 else []:
                    image.thumbnail((size, size * 2))
                    buffer = io.BytesIO()
                    image.convert("RGBA" if "A" in image.getbands() else "RGB").save(
                        buffer, "WEBP", quality=85
                    )
                    thumbnails[size] = buffer.getvalue()
    except (
        UnidentifiedImageError,
        OSError,
        Image.DecompressionBombError,
        Image.DecompressionBombWarning,
    ) as exc:
        raise ValueError("無法讀取照片，或圖片尺寸過大") from exc
    filename = Path(uploaded.name.replace("\\", "/")).name[:255]
    grouping = infer_photo_grouping(filename)
    photo = Photo(
        title=Path(filename).stem[:255],
        filename=filename,
        format=image_format,
        width=width,
        height=height,
        size=len(raw),
        sha256=digest,
        **grouping,
    )
    storage.save(photo, raw, thumbnails)
    try:
        with transaction.atomic():
            photo.save()
    except IntegrityError:
        storage.delete(photo)
        existing = Photo.objects.filter(sha256=digest).first()
        if existing:
            return existing
        raise
    except Exception:
        storage.delete(photo)
        raise
    return photo


def photo_data(photo):
    base = f"/nassav/api/photos/{photo.id}"
    return {
        "id": str(photo.id),
        "title": photo.title,
        "filename": photo.filename,
        "width": photo.width,
        "height": photo.height,
        "size": photo.size,
        "tags": photo.tags,
        "albums": photo.albums,
        "is_favorite": photo.is_favorite,
        "source_url": photo.source_url,
        "source_account": photo.source_account,
        "source_post_key": photo.source_post_key,
        "media_order": photo.media_order,
        "post_text": photo.post_text,
        "rating": photo.rating,
        "view_count": photo.view_count,
        "created_at": photo.created_at.isoformat(),
        "url": f"{base}/image",
        "thumbnail_url": f"{base}/thumbnail",
        "thumbnail_small_url": f"{base}/thumbnail?size=320",
        "thumbnail_large_url": f"{base}/thumbnail?size=1280",
    }


def photo_source_dirs():
    """Only configured download roots are scanned, never arbitrary request paths."""
    config = (getattr(settings, "CONFIG", {}) or {}).get("Storage", {}) or {}
    custom = (
        os.getenv("NYXIA_PHOTO_SOURCE_DIR")
        or os.getenv("NASSAV_PHOTO_SOURCE_DIR")
        or config.get("PhotoSourceDir")
    )
    values = (
        [custom]
        if custom
        else [
            getattr(settings, "VIDEO_DIR", None),
            getattr(settings, "XVIDEO_DIR", None),
        ]
    )
    values.append(storage.path(Photo(format="PNG")).parent)
    return list(
        dict.fromkeys(Path(value).expanduser().resolve() for value in values if value)
    )


def _load_photo_sidecars(roots: list[Path]) -> dict[str, dict]:
    mapping: dict[str, dict] = {}
    for root in roots:
        if not root.is_dir():
            continue
        for directory, _dirs, names in os.walk(root, followlinks=False):
            for name in names:
                if not name.lower().endswith(".html") or name.startswith("."):
                    continue
                path = Path(directory) / name
                try:
                    if path.is_symlink() or not path.resolve().is_relative_to(root):
                        continue
                    text = path.read_text(encoding="utf-8")
                except (OSError, UnicodeDecodeError):
                    continue
                sidecar = parse_photo_post_html(text)
                if sidecar is None or not sidecar.source_post_key:
                    continue
                for serial, media_type, media_name in sidecar.media_items:
                    if media_type != "image":
                        continue
                    mapping[media_name] = {
                        "source_post_key": sidecar.source_post_key,
                        "media_order": serial,
                        "source_account": sidecar.screen_name,
                        "source_url": sidecar.source_url,
                        "post_text": sidecar.content,
                    }
    return mapping


def _apply_photo_sidecar(photo: Photo, info: dict) -> list[str]:
    changed: list[str] = []
    for field in (
        "source_post_key",
        "media_order",
        "source_account",
        "source_url",
        "post_text",
    ):
        value = info.get(field)
        if value and getattr(photo, field) != value:
            setattr(photo, field, value)
            changed.append(field)
    return changed


def scan_photos(limit=100):
    """Bound expensive decodes per pass. Original download files are read-only."""
    roots = photo_source_dirs()
    sidecars = _load_photo_sidecars(roots)
    known = dict(PhotoSourceFile.objects.values_list("path", "signature"))
    result = {
        "imported": 0,
        "duplicates": 0,
        "failed": 0,
        "more": False,
        "directories": [str(root) for root in roots],
    }
    attempted = 0
    # Failed files are skipped for the remainder of this short pass; report them.
    for root in roots:
        if not root.is_dir():
            continue
        managed_root = storage.path(Photo(format="PNG")).parent.resolve()
        for directory, directories, names in os.walk(root, followlinks=False):
            current = Path(directory).resolve()
            # Exclude generated filenames, not user folders or user-added images.
            if current == managed_root:
                names = [
                    name
                    for name in names
                    if not re.fullmatch(
                        r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}(?:\.(?:320|640|1280))?\.(?:jpg|jpeg|png|webp|gif|avif)",
                        name,
                        re.IGNORECASE,
                    )
                ]
            for name in names:
                file = Path(directory) / name
                if file.suffix.lower() not in {
                    ".jpg",
                    ".jpeg",
                    ".jfif",
                    ".png",
                    ".webp",
                    ".gif",
                    ".avif",
                }:
                    continue
                try:
                    if file.is_symlink() or not file.resolve().is_relative_to(root):
                        continue
                    stat = file.stat()
                    signature = f"{stat.st_size}:{stat.st_mtime_ns}"
                    if (
                        known.get(str(file)) == signature
                        or stat.st_size > MAX_PHOTO_BYTES
                    ):
                        continue
                    if attempted >= limit:
                        result["more"] = True
                        return result
                    attempted += 1
                    # Keep reads bounded if a downloader is still writing the file.
                    with file.open("rb") as handle:
                        raw = handle.read(MAX_PHOTO_BYTES + 1)
                    existing = Photo.objects.filter(
                        sha256=hashlib.sha256(raw).hexdigest()
                    ).first()
                    if existing:
                        if name in sidecars:
                            changed = _apply_photo_sidecar(existing, sidecars[name])
                            if changed:
                                existing.save(update_fields=changed)
                        result["duplicates"] += 1
                        PhotoSourceFile.objects.update_or_create(
                            path=str(file),
                            defaults={"signature": signature, "status": "duplicate"},
                        )
                        continue
                    photo = upload_photo(SimpleUploadedFile(name, raw))
                    photo.source_path = str(file)
                    photo.source_signature = signature
                    update_fields = ["source_path", "source_signature"]
                    if name in sidecars:
                        update_fields.extend(
                            _apply_photo_sidecar(photo, sidecars[name])
                        )
                    photo.save(update_fields=list(dict.fromkeys(update_fields)))
                    known[str(file)] = signature
                    PhotoSourceFile.objects.update_or_create(
                        path=str(file),
                        defaults={"signature": signature, "status": "imported"},
                    )
                    result["imported"] += 1
                except ValueError:
                    PhotoSourceFile.objects.update_or_create(
                        path=str(file),
                        defaults={"signature": signature, "status": "invalid"},
                    )
                    result["failed"] += 1
                except OSError:
                    result["failed"] += 1
    return result


def _post_key_for_photo(photo: Photo) -> str:
    return photo.source_post_key or f"photo:{photo.id}"


def _serialize_photo_media_item(photo: Photo) -> dict:
    return {
        **photo_data(photo),
        "media_type": "photo",
        "order": photo.media_order,
    }


def _serialize_xvideo_media_item(video, order: int) -> dict:
    from .xvideo.serialize import video_dict

    data = video_dict(video)
    return {
        **data,
        "media_type": "video",
        "order": order,
    }


def xvideo_post_keys(
    videos=None,
) -> tuple[dict[str, list[tuple[int, object]]], set[int]]:
    """Map x:<tweet_id> -> [(serial, XVideo)] and return the set of mapped video IDs."""
    from .models import XVideo

    qs = (
        videos
        if videos is not None
        else XVideo.objects.prefetch_related("creators", "tags")
    )
    grouped: dict[str, list[tuple[int, object]]] = defaultdict(list)
    ids: set[int] = set()
    for video in qs:
        _account, tweet_id, serial = filename_media_identity(video.relative_path)
        if not tweet_id:
            continue
        grouped[f"x:{tweet_id}"].append((serial, video))
        ids.add(video.id)
    return grouped, ids


def build_photo_posts(photos=None, *, include_xvideos: bool = True) -> list[dict]:
    """Group Photo rows by source_post_key and merge matching XVideo clips in order."""
    photo_list = list(photos if photos is not None else Photo.objects.all())
    if not photo_list:
        return []
    groups: dict[str, list[Photo]] = defaultdict(list)
    for photo in photo_list:
        groups[_post_key_for_photo(photo)].append(photo)

    x_by_key: dict[str, list[tuple[int, object]]] = {}
    if include_xvideos:
        photo_post_keys = {k for k in groups if k.startswith("x:")}
        if photo_post_keys:
            all_x, _ = xvideo_post_keys()
            x_by_key = {k: v for k, v in all_x.items() if k in photo_post_keys}

    posts: list[dict] = []
    for post_key, items in groups.items():
        items.sort(key=lambda p: (p.media_order, p.created_at, p.filename))
        media_items = [_serialize_photo_media_item(p) for p in items]
        video_entries = x_by_key.get(post_key, [])
        for serial, video in video_entries:
            media_items.append(_serialize_xvideo_media_item(video, serial))
        media_items.sort(
            key=lambda m: (
                m.get("order") or 0,
                0 if m.get("media_type") == "photo" else 1,
                str(m.get("id", "")),
            )
        )

        photo_count = len(items)
        video_count = len(video_entries)
        primary = items[0]
        latest_created = max(
            [p.created_at for p in items]
            + [
                created_at
                for _s, v in video_entries
                if (created_at := getattr(v, "created_at", None))
            ]
        )
        post_text = next((p.post_text for p in items if p.post_text), "")
        source_account = next((p.source_account for p in items if p.source_account), "")
        source_url = next((p.source_url for p in items if p.source_url), "")
        tags = sorted(
            {tag for p in items for tag in (p.tags or [])}
            | {tag.name for _s, v in video_entries for tag in getattr(v, "tags").all()}
        )
        albums = sorted({album for p in items for album in (p.albums or [])})
        is_favorite = any(p.is_favorite for p in items) or any(
            getattr(v, "is_favorite", False) for _s, v in video_entries
        )
        rating = max(
            [p.rating for p in items]
            + [getattr(v, "rating", 0) for _s, v in video_entries]
        )
        title = post_text or primary.title
        posts.append(
            {
                "id": f"post:{post_key}",
                "media_kind": "post",
                "post_key": post_key,
                "title": title,
                "source_account": source_account,
                "source_url": source_url,
                "created_at": latest_created.isoformat(),
                "sort_time": latest_created,
                "is_favorite": is_favorite,
                "rating": rating,
                "tags": tags,
                "albums": albums,
                "photo_count": photo_count,
                "video_count": video_count,
                "media_items": media_items,
            }
        )
    posts.sort(key=lambda post: (post["sort_time"], post["id"]), reverse=True)
    for post in posts:
        post.pop("sort_time", None)
    return posts


def list_photo_posts(
    *,
    page: int = 1,
    page_size: int = 10,
    favorite: bool = False,
    min_rating: int = 0,
    sort: str = "newest",
    seed: str = "posts",
) -> tuple[list[dict], dict]:
    posts = build_photo_posts(include_xvideos=True)
    if favorite or min_rating > 0:
        posts = [
            post
            for post in posts
            if (favorite and post["is_favorite"])
            or (min_rating > 0 and post["rating"] >= min_rating)
        ]
    if sort == "random":
        rng = _random.Random(seed)
        rng.shuffle(posts)
    total = len(posts)
    offset = (max(1, page) - 1) * page_size
    items = posts[offset : offset + page_size]
    return items, {
        "total": total,
        "page": max(1, page),
        "page_size": page_size,
        "pages": max(1, (total + page_size - 1) // page_size) if page_size else 1,
    }
