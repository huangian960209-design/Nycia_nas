#!/usr/bin/env python
"""
资源列表 API 测试

功能：
1. 测试资源列表查询 API（/api/resources/）
2. 测试资源过滤功能（按下载状态、来源等）
3. 测试分页和排序
4. 验证响应格式和数据结构

运行方式：
    # 使用 pytest
    uv run pytest tests/test_resources_list.py -v
"""

import pytest
from django.utils import timezone


@pytest.fixture
def setup_resources(resource_factory):
    """创建测试用的资源数据"""
    # 创建多个资源
    r1 = resource_factory(
        avid="A-1", original_title="A1", source="S1", file_exists=True
    )
    r2 = resource_factory(
        avid="A-2", original_title="A2", source="S2", file_exists=False
    )
    r3 = resource_factory(
        avid="B-1", original_title="B1", source="S1", file_exists=True
    )
    return [r1, r2, r3]


@pytest.mark.django_db
def test_resources_list_no_filter(api_client, setup_resources):
    """测试无过滤条件的资源列表"""
    resp = api_client.get("/nassav/api/resources/")
    assert resp.status_code == 200

    body = resp.json()
    assert body["code"] == 200
    assert isinstance(body["data"], list)
    assert len(body["data"]) >= 3


@pytest.mark.django_db
def test_resources_filter_file_exists(api_client, setup_resources):
    """测试按文件存在状态过滤"""
    resp = api_client.get("/nassav/api/resources/", {"file_exists": "true"})
    assert resp.status_code == 200

    body = resp.json()
    assert all(item["has_video"] for item in body["data"])


@pytest.mark.django_db
def test_resources_filter_source(api_client, setup_resources):
    """测试按来源过滤"""
    resp = api_client.get("/nassav/api/resources/", {"source": "S2"})
    assert resp.status_code == 200

    body = resp.json()
    assert all(item["source"] == "S2" for item in body["data"])


@pytest.mark.django_db
def test_resources_pagination(api_client, setup_resources):
    """测试分页功能"""
    resp = api_client.get("/nassav/api/resources/", {"page_size": 1, "page": 1})
    assert resp.status_code == 200

    body = resp.json()
    assert len(body["data"]) == 1


def _list_page(api_client, **params):
    response = api_client.get("/nassav/api/resources/", params)
    assert response.status_code == 200
    body = response.json()
    return [item["avid"] for item in body["data"]], body["pagination"]["total"]


@pytest.mark.django_db
def test_home_favorites_keep_low_rated_favorites_and_only_high_rated_others(
    api_client, resource_factory
):
    resource_factory(avid="FAV-1", rating=1, is_favorite=True)
    resource_factory(avid="BOTH-4", rating=4, is_favorite=True)
    resource_factory(avid="RATED-3", rating=3)
    resource_factory(avid="LOW-2", rating=2)
    resource_factory(avid="UNRATED", rating=0)
    params = {"sort_by": "rating", "order": "desc"}

    # The home feed merges these two independently paged requests.
    assert _list_page(api_client, **params, is_favorite="true") == (
        ["BOTH-4", "FAV-1"],
        2,
    )
    assert _list_page(api_client, **params, min_rating=3) == (
        ["BOTH-4", "RATED-3"],
        2,
    )
    assert _list_page(api_client, **params, min_rating=3, page_size=1, page=2) == (
        ["RATED-3"],
        2,
    )
    assert _list_page(api_client, min_rating=4, is_favorite="true") == (["BOTH-4"], 1)
    assert _list_page(api_client, min_rating=1, has_rating="false") == ([], 0)


@pytest.mark.django_db
def test_invalid_min_rating_keeps_existing_filters(api_client, resource_factory):
    resource_factory(avid="FAV", is_favorite=True)
    resource_factory(avid="OTHER", rating=4)
    for value in ("", "0", "5", "invalid"):
        assert _list_page(api_client, min_rating=value, is_favorite="true") == (
            ["FAV"],
            1,
        )


@pytest.mark.django_db
def test_continue_watching_sorts_history_before_pagination(
    api_client, resource_factory
):
    now = timezone.now()
    recent = now - timezone.timedelta(hours=1)
    older = now - timezone.timedelta(days=1)
    # Insert out of order, with a tie across the page boundary.
    for avid, viewed in (("RECENT-B", recent), ("RECENT-A", recent), ("OLD", older)):
        resource_factory(
            avid=avid, last_watched_at=viewed, playback_position_seconds=10
        )
    resource_factory(avid="DONE", watched=True, last_watched_at=now)
    resource_factory(avid="NEVER", file_exists=True)

    params = {"sort_by": "last_watched_time", "watched": "false", "order": "desc"}
    assert _list_page(api_client, **params, page_size=1) == (["RECENT-A"], 3)
    assert _list_page(api_client, **params, page_size=1, page=2) == (["RECENT-B"], 3)
    assert _list_page(api_client, **params) == (["RECENT-A", "RECENT-B", "OLD"], 3)
    assert _list_page(api_client, sort_by="last_watched_time", order="asc") == (
        ["OLD", "RECENT-A", "RECENT-B", "DONE"],
        4,
    )
    assert _list_page(api_client, **params, downloaded_feed="true") == (["NEVER"], 1)
    assert _list_page(api_client, sort_by="avid", watched="false") == (
        ["RECENT-B", "RECENT-A", "OLD", "NEVER"],
        4,
    )


def _continue_page(api_client, page=1, page_size=10):
    result = api_client.get(
        "/nassav/api/resources/",
        {
            "feed": "continue",
            "sort_by": "last_watched_time",
            "watched": "false",
            "order": "desc",
            "page": page,
            "page_size": page_size,
        },
    )
    assert result.status_code == 200
    return result.json()


@pytest.mark.django_db
def test_mixed_history_orders_both_sources_before_paging(api_client, resource_factory):
    from nassav.models import XVideo

    now = timezone.now().replace(microsecond=0)
    # Add the newest X video first so it would be buried on page two by creation time.
    x_ids = []
    for i in range(12):
        video = XVideo.objects.create(
            relative_path=f"{i}.mp4",
            last_watched_at=now - timezone.timedelta(seconds=i),
            playback_position_seconds=3,
        )
        x_ids.append(video.pk)
    for i in (0, 9, 11):
        resource_factory(
            avid=f"AV-{i}",
            last_watched_at=now - timezone.timedelta(seconds=i, microseconds=1),
            playback_position_seconds=2,
        )
    first = _continue_page(api_client)
    second = _continue_page(api_client, page=2)
    assert first["pagination"] == {
        "feed": "continue",
        "total": 15,
        "page": 1,
        "page_size": 10,
        "pages": 2,
    }
    assert len(first["data"]) == 10
    assert len(second["data"]) == 5
    assert [
        row["id"] if row.get("media_kind") == "x" else row["avid"]
        for row in first["data"] + second["data"]
    ] == [x_ids[0], "AV-0", *x_ids[1:10], "AV-9", *x_ids[10:], "AV-11"]
    assert first["data"][0]["file_exists"] is True
    assert first["data"][1]["original_title"]
    assert _list_page(api_client, sort_by="last_watched_time")[1] == 3
    assert api_client.get("/nassav/api/xvideos").json()["data"][0]["id"] == x_ids[-1]


@pytest.mark.django_db
def test_mixed_history_filters_and_breaks_ties(api_client, resource_factory):
    from nassav.models import XVideo

    now = timezone.now()
    for n, overrides in enumerate(
        [
            {"watched": True},
            {"playback_position_seconds": 0},
            {"duration": 5},
            {"duration": 4},
            {"last_watched_at": None},
        ]
    ):
        fields = {"last_watched_at": now, "playback_position_seconds": 5, **overrides}
        resource_factory(avid=f"SKIP-{n}", **fields)
        XVideo.objects.create(relative_path=f"skip-{n}.mp4", **fields)
    assert _continue_page(api_client)["data"] == []
    both = {"last_watched_at": now, "playback_position_seconds": 5}
    first_x = XVideo.objects.create(relative_path="one.mp4", duration=None, **both)
    second_x = XVideo.objects.create(relative_path="two.mp4", duration=0, **both)
    assert [r["id"] for r in _continue_page(api_client)["data"]] == [
        first_x.pk,
        second_x.pk,
    ]
    resource_factory(avid="B", duration=0, **both)
    resource_factory(avid="A", duration=6, **both)
    rows = [_continue_page(api_client, i, 1)["data"][0] for i in range(1, 5)]
    assert [r["avid"] for r in rows[:2]] == ["A", "B"]
    assert [r["id"] for r in rows[2:]] == [first_x.pk, second_x.pk]


def _added_page(api_client, page=1, page_size=10):
    response = api_client.get(
        "/nassav/api/resources/",
        {
            "feed": "added",
            "sort_by": "metadata_create_time",
            "order": "desc",
            "page": page,
            "page_size": page_size,
        },
    )
    assert response.status_code == 200
    return response.json()


@pytest.mark.django_db
def test_mixed_added_orders_both_sources_before_paging(api_client, resource_factory):
    from nassav.models import XVideo

    now = timezone.now()
    x_ids = []
    for i in range(12):
        video = XVideo.objects.create(
            relative_path=f"clip-{i}.mp4",
            created_at=now - timezone.timedelta(minutes=i),
            watched=True,
            file_exists=False,
        )
        x_ids.append(video.pk)
    resource_factory(
        avid="NEW",
        metadata_created_at=now - timezone.timedelta(microseconds=1),
        created_at=now - timezone.timedelta(days=1),
    )
    legacy = resource_factory(
        avid="LEGACY",
        metadata_created_at=None,
        created_at=now - timezone.timedelta(minutes=8, seconds=30),
    )
    old = resource_factory(
        avid="OLD",
        metadata_created_at=now - timezone.timedelta(days=2),
        created_at=now,
    )
    # Neither a later metadata update, playback nor a fresh scan is an addition.
    old.last_watched_at = now
    old.save()
    XVideo.objects.filter(pk=x_ids[-1]).update(scanned_at=now, updated_at=now)
    first = _added_page(api_client)
    second = _added_page(api_client, page=2)
    assert first["pagination"] == {
        "feed": "added",
        "total": 15,
        "page": 1,
        "page_size": 10,
        "pages": 2,
    }
    assert len(first["data"]) == 10
    assert len(second["data"]) == 5
    assert [
        row["id"] if row.get("media_kind") == "x" else row["avid"]
        for row in first["data"] + second["data"]
    ] == [x_ids[0], "NEW", *x_ids[1:9], legacy.avid, *x_ids[9:], "OLD"]
    assert _list_page(api_client, sort_by="metadata_create_time")[1] == 3
    assert _continue_page(api_client)["data"] == []


@pytest.mark.django_db
def test_mixed_added_stable_ties_and_single_source(api_client, resource_factory):
    from nassav.models import XVideo

    assert _added_page(api_client)["data"] == []
    now = timezone.now()
    older_id = XVideo.objects.create(relative_path="one.mp4", created_at=now).pk
    newer_id = XVideo.objects.create(relative_path="two.mp4", created_at=now).pk
    assert [r["id"] for r in _added_page(api_client)["data"]] == [newer_id, older_id]
    for avid in ("B", "A"):
        resource_factory(avid=avid, metadata_created_at=now)
    rows = [_added_page(api_client, page, 1)["data"][0] for page in range(1, 5)]
    assert [r["avid"] for r in rows[:2]] == ["A", "B"]
    assert [r["id"] for r in rows[2:]] == [newer_id, older_id]


@pytest.mark.django_db
@pytest.mark.parametrize("feed", ["continue", "added"])
def test_mixed_feed_batches_card_queries(
    resource_factory, django_assert_max_num_queries, feed
):
    from nassav.models import XVideo
    from nassav.views import ResourcesListView
    from rest_framework.request import Request
    from rest_framework.test import APIRequestFactory

    now = timezone.now()
    for i in range(6):
        fields = {
            "last_watched_at": now - timezone.timedelta(minutes=i),
            "playback_position_seconds": 3,
        }
        resource_factory(avid=f"AV-{i}", **fields)
        XVideo.objects.create(relative_path=f"{i}.mp4", **fields)
    request = Request(APIRequestFactory().get("/nassav/api/resources/", {"feed": feed}))
    # Continue: count + ordered keys + 2 card + 3 prefetch = 7.
    # Added: 3 source key queries (av, x, photo) + 2 card + 3 prefetch = 8.
    max_queries = 8 if feed == "added" else 7
    with django_assert_max_num_queries(max_queries):
        result = ResourcesListView().get(request).data
    assert len(result["data"]) == 10
    assert result["pagination"]["total"] == 12
