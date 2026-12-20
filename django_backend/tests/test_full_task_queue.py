"""Offline download queue snapshots. Run with uv run pytest tests/test_full_task_queue.py."""

import json
from types import SimpleNamespace
from unittest.mock import MagicMock, call

import pytest
import redis

from nassav import tasks


@pytest.fixture
def client(monkeypatch):
    client = MagicMock()
    client.pipeline.return_value.__enter__.return_value = client.pipeline.return_value
    monkeypatch.setattr(tasks, "get_redis_client", lambda: client)
    monkeypatch.setattr(
        tasks,
        "get_task_queue_status",
        lambda: pytest.fail("unexpected Celery fallback"),
    )
    return client


def test_progress_for_a_hundred_tasks_uses_one_batch_before_sorting(client):
    rows = [
        {"avid": f"dl-{i}", "state": "PENDING", "created_at": 100 - i}
        for i in range(100)
    ]
    client.hgetall.return_value = {
        row["avid"].encode(): json.dumps(row).encode() for row in rows
    }
    keys = [f"nassav:task_progress:DL-{i}" for i in range(100)]
    values = {key: json.dumps({"percent": i}).encode() for i, key in enumerate(keys)}
    client.get.side_effect = values.get
    pipeline = client.pipeline.return_value
    pipeline.execute.return_value = list(values.values())

    snapshot = tasks.get_full_task_queue()

    assert snapshot["pending_tasks"] == [
        {**rows[i], "progress": {"percent": i}} for i in reversed(range(100))
    ]
    assert snapshot["total_count"] == snapshot["pending_count"] == 100
    client.hgetall.assert_called_once_with("nassav:task_queue")
    client.get.assert_not_called()
    client.pipeline.assert_called_once_with(transaction=False)
    assert pipeline.get.call_args_list == [call(key) for key in keys]
    pipeline.execute.assert_called_once_with(raise_on_error=False)


def test_each_submission_still_notifies_with_the_current_queue(client, monkeypatch):
    rows = {}
    client.hset.side_effect = lambda key, avid, data: rows.update({avid: data})
    client.hgetall.return_value = rows
    client.pipeline.return_value.execute.side_effect = [
        [None],
        [b'{"percent":42}', None],
    ]
    monkeypatch.setattr(tasks, "is_task_existed", lambda avid: avid in rows)
    monkeypatch.setattr(
        tasks.download_video_task, "delay", lambda avid: SimpleNamespace(id=avid)
    )
    notify = MagicMock()
    monkeypatch.setattr(tasks, "notify_task_update", notify)

    tasks.submit_download_task("dl-1")
    assert tasks.submit_download_task("DL-1") == (None, True)
    tasks.submit_download_task("dl-2")

    assert client.pipeline.return_value.execute.call_count == 2
    assert [event.args[0] for event in notify.call_args_list] == ["queue_status"] * 2
    first, second = [event.args[1]["pending_tasks"] for event in notify.call_args_list]
    assert [task["avid"] for task in first] == ["DL-1"]
    assert [task["avid"] for task in second] == ["DL-1", "DL-2"]
    assert second[0]["progress"] == {"percent": 42}
    assert "progress" not in second[1]


def test_bad_entries_do_not_shift_progress_or_hide_other_tasks(client):
    client.hgetall.return_value = {
        b"later": b'{"avid":"later","state":"STARTED","created_at":3}',
        b"bad": b"{",
        b"missing": b'{"state":"PENDING"}',
        b"invalid": b'{"avid":null}',
        b"corrupt": b'{"avid":"corrupt","state":"STARTED"}',
        b"wrong": b'{"avid":"wrong","state":"PENDING"}',
        b"waiting": b'{"avid":"waiting","state":"PENDING"}',
        b"early": b'{"avid":"early","state":"STARTED","created_at":1}',
        b"done": b'{"avid":"done","state":"SUCCESS"}',
    }
    progress = {"percent": 12, "eta": "00:50", "speed": "2MiB/s", "downloaded": "4MiB"}
    client.pipeline.return_value.execute.return_value = [
        None,
        b"invalid json",
        redis.ResponseError("WRONGTYPE"),
        b"",
        json.dumps(progress).encode(),
        None,
    ]
    assert tasks.get_full_task_queue() == {
        "active_tasks": [
            {
                "avid": "early",
                "state": "STARTED",
                "created_at": 1,
                "progress": progress,
            },
            {"avid": "later", "state": "STARTED", "created_at": 3},
        ],
        "pending_tasks": [{"avid": "waiting", "state": "PENDING"}],
        "active_count": 2,
        "pending_count": 1,
        "total_count": 4,
    }
    client.get.assert_not_called()


@pytest.mark.parametrize("rows", [{}, {b"broken": b"{}"}])
def test_empty_or_unreadable_queue_does_not_read_progress(client, rows):
    client.hgetall.return_value = rows
    assert tasks.get_full_task_queue()["total_count"] == 0
    client.pipeline.assert_not_called()
    client.get.assert_not_called()


def test_batch_connection_error_falls_back_to_individual_progress_reads(client):
    client.hgetall.return_value = {
        b"a": b'{"avid":"a","state":"STARTED"}',
        b"b": b'{"avid":"b","state":"PENDING"}',
    }
    client.pipeline.return_value.execute.side_effect = redis.ConnectionError("offline")
    client.get.side_effect = [redis.ResponseError("WRONGTYPE"), b'{"percent":25}']
    result = tasks.get_full_task_queue()
    assert result["total_count"] == 1
    assert result["pending_tasks"][0]["progress"] == {"percent": 25}
    assert client.get.call_args_list == [
        call("nassav:task_progress:A"),
        call("nassav:task_progress:B"),
    ]


def test_queue_read_failure_still_uses_celery_inspector(client, monkeypatch):
    client.hgetall.side_effect = redis.ConnectionError("offline")
    expected = {"active_tasks": [], "pending_tasks": []}
    monkeypatch.setattr(tasks, "get_task_queue_status", lambda: expected)
    assert tasks.get_full_task_queue() is expected
    client.pipeline.assert_not_called()
