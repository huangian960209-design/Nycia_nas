"""Photo storage, indexing and authenticated HTTP regression coverage."""

import hashlib
import io

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import Client
from PIL import Image

from nassav.photo_library import scan_photos, storage
from nassav.photo_models import Photo, PhotoSourceFile

pytestmark = pytest.mark.django_db


def image_bytes(color="red", size=(80, 120)):
    buffer = io.BytesIO()
    Image.new("RGB", size, color).save(buffer, "PNG")
    return buffer.getvalue()


@pytest.fixture(autouse=True)
def photo_dirs(settings, tmp_path, monkeypatch):
    settings.RESOURCE_DIR = tmp_path / "resource"
    settings.PHOTO_DIR = tmp_path / "resource" / "photos"
    settings.VIDEO_DIR = tmp_path / "downloads"
    settings.XVIDEO_DIR = tmp_path / "x"
    settings.CONFIG = {"Storage": {}}
    monkeypatch.delenv("NYXIA_PHOTO_SOURCE_DIR", raising=False)
    monkeypatch.delenv("NASSAV_PHOTO_SOURCE_DIR", raising=False)
    settings.VIDEO_DIR.mkdir()
    assert (
        storage.path(Photo(format="PNG")).resolve().is_relative_to(tmp_path.resolve())
    )
    return settings


def upload(client, raw=None, name="holiday.png"):
    return client.post(
        "/nassav/api/photos",
        {"file": SimpleUploadedFile(name, raw or image_bytes(), "image/png")},
    )


def test_upload_dedup_thumbnails_and_original(client):
    raw = image_bytes()
    first = upload(client, raw)
    assert first.status_code == 201
    data = first.json()["data"]
    assert (data["width"], data["height"]) == (80, 120)
    assert upload(client, raw, "renamed.png").json()["data"]["id"] == data["id"]
    assert Photo.objects.count() == 1
    photo = Photo.objects.get()
    assert photo.sha256 == hashlib.sha256(raw).hexdigest()
    assert storage.path(photo).read_bytes() == raw
    for size in (320, 640, 1280):
        response = client.get(data["thumbnail_url"], {"size": size})
        assert response.status_code == 200
        assert response["Content-Type"] == "image/png"
        with Image.open(io.BytesIO(b"".join(response.streaming_content))) as image:
            assert image.width <= size
    original = client.get(data["url"])
    assert b"".join(original.streaming_content) == raw
    assert original["Cache-Control"] == "private, no-store"
    assert len(list(storage.path(photo).parent.glob(f"{photo.id}.*"))) == 1


def test_large_photo_has_only_one_shared_thumbnail(client):
    data = upload(client, image_bytes(size=(1600, 2000))).json()["data"]
    photo = Photo.objects.get(pk=data["id"])
    assert len(list(storage.path(photo).parent.glob(f"{photo.id}.*"))) == 2
    assert (
        storage.path(photo, 320)
        == storage.path(photo, 640)
        == storage.path(photo, 1280)
    )
    assert storage.path(photo, 640).suffix == ".webp"


def test_invalid_upload_and_metadata_do_not_change_rows(client):
    assert upload(client, b"not an image").status_code == 400
    assert (
        upload(
            client, b"<svg xmlns='http://www.w3.org/2000/svg'/>", "x.svg"
        ).status_code
        == 400
    )
    assert Photo.objects.count() == 0
    data = upload(client).json()["data"]
    path = f"/nassav/api/photos/{data['id']}"
    for value in (
        {"tags": "bad"},
        {"albums": [""]},
        {"is_favorite": "false"},
        {"title": ""},
    ):
        assert (
            client.patch(path, data=value, content_type="application/json").status_code
            == 400
        )
    assert client.get(data["thumbnail_url"], {"size": "invalid"}).status_code == 400
    assert client.get(data["thumbnail_url"], {"size": 999}).status_code == 400
    assert client.get("/nassav/api/photos", {"page": "NaN"}).status_code == 400


def test_filtered_photo_page_reads_global_options_once(
    rf, django_assert_max_num_queries
):
    from rest_framework.request import Request

    from nassav.photo_views import PhotosView

    for name, tags, albums in (
        ("match", ["Travel", "Beach"], ["Summer"]),
        ("other", ["Art", "Travel"], ["Spring", "Summer"]),
    ):
        Photo.objects.create(
            title=name,
            filename=f"{name}.png",
            format="PNG",
            width=80,
            height=120,
            size=100,
            sha256=hashlib.sha256(name.encode()).hexdigest(),
            tags=tags,
            albums=albums,
        )
    request = Request(rf.get("/nassav/api/photos", {"search": "match"}))
    # One pass over options, a count and the filtered page.
    with django_assert_max_num_queries(3):
        response = PhotosView().get(request)
    data = response.data["data"]
    assert [item["title"] for item in data["items"]] == ["match"]
    assert data["tags"] == ["Art", "Beach", "Travel"]
    assert data["albums"] == ["Spring", "Summer"]


def test_photo_metadata_filters_and_history(client):
    data = upload(client).json()["data"]
    path = f"/nassav/api/photos/{data['id']}"
    result = client.patch(
        path,
        data={
            "title": "海邊",
            "tags": ["旅遊", "旅遊"],
            "albums": ["夏天"],
            "is_favorite": True,
        },
        content_type="application/json",
    )
    assert result.status_code == 200
    assert result.json()["data"]["tags"] == ["旅遊"]
    for params in (
        {"favorite": "true"},
        {"tag": "旅遊"},
        {"album": "夏天"},
        {"search": "海"},
    ):
        assert (
            client.get("/nassav/api/photos", params).json()["pagination"]["total"] == 1
        )
    assert (
        client.get("/nassav/api/photos", {"tag": "不存在"}).json()["data"]["items"]
        == []
    )
    assert (
        client.get("/nassav/api/photos", {"recent": "true"}).json()["pagination"][
            "total"
        ]
        == 0
    )
    assert client.post(path + "/viewed").status_code == 200
    assert (
        client.get("/nassav/api/photos", {"recent": "true"}).json()["data"]["items"][0][
            "view_count"
        ]
        == 1
    )


def test_scan_is_incremental_deduplicated_and_keeps_sources(client, photo_dirs):
    source = photo_dirs.VIDEO_DIR / "original.png"
    source.write_bytes(image_bytes())
    (photo_dirs.VIDEO_DIR / "duplicate.png").write_bytes(source.read_bytes())
    (photo_dirs.VIDEO_DIR / "invalid.png").write_bytes(b"invalid")
    (photo_dirs.VIDEO_DIR / "second.png").write_bytes(image_bytes("blue"))
    for _ in range(6):
        scan_photos(limit=1)
    assert Photo.objects.count() == 2
    assert PhotoSourceFile.objects.count() == 4
    assert scan_photos()["imported"] == 0
    photo = Photo.objects.get(sha256=hashlib.sha256(source.read_bytes()).hexdigest())
    managed = storage.path(photo)
    assert client.delete(f"/nassav/api/photos/{photo.id}").status_code == 200
    assert source.read_bytes() == image_bytes()
    assert not managed.exists()
    assert scan_photos()["imported"] == 0
    assert client.get(f"/nassav/api/photos/{photo.id}/image").status_code == 404


def test_pagination_and_authentication(client):
    for color in ("red", "blue", "green"):
        upload(client, image_bytes(color))
    one = client.get("/nassav/api/photos", {"page_size": 2}).json()
    two = client.get("/nassav/api/photos", {"page_size": 2, "page": 2}).json()
    assert one["pagination"]["total"] == 3
    assert len(one["data"]["items"]) == 2
    assert len(two["data"]["items"]) == 1
    assert not {item["id"] for item in one["data"]["items"]} & {
        item["id"] for item in two["data"]["items"]
    }
    anonymous = Client()
    for path in (
        "/nassav/api/photos",
        one["data"]["items"][0]["url"],
        one["data"]["items"][0]["thumbnail_url"],
    ):
        assert anonymous.get(path).status_code in (401, 403)
    assert anonymous.post("/nassav/api/photos/scan").status_code in (401, 403)


def test_random_pages_share_a_stable_seed(client):
    for color in ("red", "blue", "green", "yellow"):
        upload(client, image_bytes(color))

    def page(number):
        return client.get(
            "/nassav/api/photos",
            {"sort": "random", "seed": "stable", "page_size": 2, "page": number},
        ).json()["data"]["items"]

    first, second = page(1), page(2)
    assert len({item["id"] for item in first + second}) == 4
    assert first == page(1)


def test_full_delete_removes_recorded_matching_sources_only(client, photo_dirs):
    source = photo_dirs.VIDEO_DIR / "original.png"
    duplicate = photo_dirs.VIDEO_DIR / "duplicate.png"
    other = photo_dirs.VIDEO_DIR / "other.png"
    source.write_bytes(image_bytes())
    duplicate.write_bytes(image_bytes())
    other.write_bytes(image_bytes("blue"))
    scan_photos()
    photo = Photo.objects.get(sha256=hashlib.sha256(image_bytes()).hexdigest())
    managed = storage.path(photo)
    assert (
        client.delete(f"/nassav/api/photos/{photo.id}?delete_source=true").status_code
        == 200
    )
    assert not source.exists() and not duplicate.exists() and not managed.exists()
    assert other.exists()


def test_full_delete_preserves_changed_original(client, photo_dirs):
    source = photo_dirs.VIDEO_DIR / "original.png"
    source.write_bytes(image_bytes())
    scan_photos()
    photo = Photo.objects.get()
    source.write_bytes(image_bytes("blue"))
    assert (
        client.delete(f"/nassav/api/photos/{photo.id}?delete_source=true").status_code
        == 409
    )
    assert source.exists() and storage.path(photo).exists()
    assert Photo.objects.filter(pk=photo.pk).exists()


def test_scan_never_reimports_own_generated_images(client, photo_dirs):
    photo = Photo.objects.get(pk=upload(client).json()["data"]["id"])
    source_dir = storage.path(photo).parent / "sources"
    source_dir.mkdir()
    (source_dir / "legitimate.png").write_bytes(image_bytes("blue"))
    photo_dirs.CONFIG = {"Storage": {"PhotoSourceDir": str(photo_dirs.RESOURCE_DIR)}}
    result = scan_photos()
    assert result["imported"] == 1
    assert Photo.objects.count() == 2
    assert scan_photos()["imported"] == 0
    assert not Photo.objects.filter(filename__contains=".webp").exists()


def test_scan_includes_user_images_in_photo_root_and_subfolders(client, photo_dirs):
    root = photo_dirs.PHOTO_DIR
    root.mkdir(parents=True)
    (root / "added.png").write_bytes(image_bytes("red"))
    album = root / "my-album"
    album.mkdir()
    (album / "added.png").write_bytes(image_bytes("blue"))
    assert scan_photos()["imported"] == 2
    assert Photo.objects.count() == 2
    assert scan_photos()["imported"] == 0


def test_upload_infers_tweet_grouping_and_rating_patch(client):
    resp1 = upload(
        client, image_bytes("red"), name="alice-2129268786889146451-02.png"
    ).json()["data"]
    resp2 = upload(
        client, image_bytes("blue"), name="alice-2129268786889146451-01.png"
    ).json()["data"]
    assert resp1["source_post_key"] == "x:2129268786889146451"
    assert resp1["media_order"] == 2
    assert resp2["media_order"] == 1
    assert resp1["source_account"] == "alice"
    assert resp1["rating"] == 0

    patch_resp = client.patch(
        f"/nassav/api/photos/{resp2['id']}",
        data={"rating": 4, "is_favorite": True},
        content_type="application/json",
    )
    assert patch_resp.status_code == 200
    assert patch_resp.json()["data"]["rating"] == 4
    assert patch_resp.json()["data"]["is_favorite"] is True

    bad_patch = client.patch(
        f"/nassav/api/photos/{resp2['id']}",
        data={"rating": 5},
        content_type="application/json",
    )
    assert bad_patch.status_code == 400


def test_scan_reads_photo_post_html_sidecar(client, photo_dirs):
    source_dir = photo_dirs.PHOTO_DIR
    source_dir.mkdir(parents=True)
    (source_dir / "custom_a.png").write_bytes(image_bytes("red"))
    (source_dir / "custom_b.png").write_bytes(image_bytes("blue"))
    (source_dir / "bob-9999999999999999999.html").write_text(
        """<!doctype html>
<html lang="zh-TW"><head><meta charset="utf-8"></head><body>
<h1>Bob Display</h1><p>發文者：@bob</p>
<dl><dt>推文 ID</dt><dd>9999999999999999999</dd></dl>
<article>Sidecar post text</article>
<ol data-nyxia-media>
  <li data-serial="1" data-type="image">custom_b.png</li>
  <li data-serial="2" data-type="image">custom_a.png</li>
</ol>
</body></html>""",
        encoding="utf-8",
    )
    result = scan_photos()
    assert result["imported"] == 2
    p_a = Photo.objects.get(filename="custom_a.png")
    p_b = Photo.objects.get(filename="custom_b.png")
    assert p_a.source_post_key == "x:9999999999999999999"
    assert p_b.source_post_key == "x:9999999999999999999"
    assert p_b.media_order == 1
    assert p_a.media_order == 2
    assert p_a.source_account == "bob"
    assert p_a.post_text == "Sidecar post text"


def test_photo_posts_groups_and_merges_mixed_xvideo_without_duplicating_feed(client):
    from nassav.models import XVideo

    upload(client, image_bytes("red"), name="carol-3111111111111111111-01.png")
    upload(client, image_bytes("blue"), name="carol-3111111111111111111-03.png")
    XVideo.objects.create(
        relative_path="carol/carol-3111111111111111111-02.mp4",
        title="Mixed clip",
        file_exists=True,
    )
    XVideo.objects.create(
        relative_path="dave/dave-4222222222222222222-01.mp4",
        title="Standalone clip",
        file_exists=True,
    )

    posts_resp = client.get("/nassav/api/photos/posts").json()
    assert posts_resp["pagination"]["total"] == 1
    post = posts_resp["data"][0]
    assert post["media_kind"] == "post"
    assert post["photo_count"] == 2
    assert post["video_count"] == 1
    assert [m["media_type"] for m in post["media_items"]] == ["photo", "video", "photo"]
    assert [m["order"] for m in post["media_items"]] == [1, 2, 3]

    feed_resp = client.get(
        "/nassav/api/resources/", {"feed": "added", "page": 1, "page_size": 10}
    ).json()
    assert feed_resp["pagination"]["feed"] == "added"
    kinds = [item.get("media_kind") for item in feed_resp["data"]]
    assert kinds.count("post") == 1
    # Standalone XVideo stays; mixed XVideo is merged inside the post.
    assert kinds.count("x") == 1
    assert feed_resp["data"][0] is not None
    x_items = [item for item in feed_resp["data"] if item.get("media_kind") == "x"]
    assert x_items[0]["title"] == "Standalone clip"

