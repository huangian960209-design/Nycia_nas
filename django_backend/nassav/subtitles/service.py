"""Durable job transitions and single-flight ownership for one media target."""

import time
import uuid
from contextlib import ExitStack
from datetime import timedelta

from django.db import connection, transaction
from django.db.models import Case, F, When
from django.utils import timezone

from nassav.subtitle_models import SubtitleJob

from .engine import SubtitleCancelled, UAVEngine
from .files import media_path
from .languages import outputs, translation_required, validate_request

ACTIVE = ("queued", "running", "pausing", "paused", "cancelling")


class JobConflict(ValueError):
    """The client no longer owns this transition."""


def _lock_sqlite_writer(target):
    # SQLite ignores SELECT FOR UPDATE. Start the write transaction before any
    # reads so a concurrent heartbeat cannot invalidate a deferred WAL snapshot.
    if connection.vendor == "sqlite":
        SubtitleJob.objects.filter(pk=target).update(state=F("state"))


def recover_stale(target):
    # Cancellation allows 30s cooperative shutdown plus 15s process-tree cleanup.
    # A worker lost during shutdown cannot publish its terminal state.
    SubtitleJob.objects.filter(
        target=target,
        state="cancelling",
        updated_at__lt=timezone.now() - timedelta(seconds=60),
    ).update(state="cancelled", stage="cancelled", error="", updated_at=timezone.now())
    SubtitleJob.objects.filter(
        target=target,
        state="pausing",
        updated_at__lt=timezone.now() - timedelta(minutes=10),
    ).update(state="paused", stage="paused", error="", updated_at=timezone.now())
    # A crashed API before enqueue or a lost worker must not block retry forever.
    SubtitleJob.objects.filter(
        target=target,
        state="running",
        updated_at__lt=timezone.now() - timedelta(minutes=10),
    ).update(
        state="failed",
        stage="interrupted",
        error="字幕工作已中斷，可重新產生",
        updated_at=timezone.now(),
    )
    SubtitleJob.objects.filter(
        target=target,
        state="queued",
        updated_at__lt=timezone.now() - timedelta(days=1),
    ).update(
        state="failed",
        stage="interrupted",
        error="字幕佇列逾時，可重新產生",
        updated_at=timezone.now(),
    )


def serialize(job):
    if not job:
        return None
    return {
        "attempt": str(job.attempt),
        "state": job.state,
        "priority": job.priority,
        "mode": job.mode,
        "source_language": job.source_language,
        "glossary": job.glossary,
        "quality": job.quality,
        "translation": job.translation,
        "context": job.context,
        "refine": job.refine,
        "rerecognize": job.rerecognize,
        "segmentation": job.segmentation,
        "operation": job.operation,
        "languages": job.languages,
        "quality_report": job.quality_report,
        "stage": job.stage,
        "progress": job.progress,
        "error": job.error,
        "no_speech": job.no_speech,
    }


def enqueue(
    target,
    mode,
    quality,
    translation="local",
    context=True,
    refine=False,
    rerecognize=False,
    segmentation=None,
    operation="generate",
    languages=None,
    source_language="ja",
    glossary=None,
    priority="normal",
):
    from dataclasses import asdict

    from .catalog import MODELS
    from .pipeline import OPERATIONS
    from .segmentation import SegmentationSettings

    if priority not in ("normal", "immediate"):
        raise ValueError("字幕工作優先級無效")
    segmentation = asdict(SegmentationSettings.parse(segmentation))
    if operation not in OPERATIONS:
        raise ValueError("字幕重新處理操作無效")
    from .translation import validate_glossary

    glossary = validate_glossary(glossary)
    if languages is not None:
        outputs(mode, languages)
    languages = list(
        dict.fromkeys(
            languages
            or (
                ["ja"]
                if operation
                in (
                    "resegment",
                    "segment_only",
                    "entities",
                    "punctuate",
                    "reflow",
                    "realign",
                    "optimize",
                    "restore",
                )
                else []
            )
        )
    )
    if operation in (
        "resegment",
        "segment_only",
        "entities",
        "punctuate",
        "reflow",
        "realign",
        "optimize",
        "restore",
    ):
        refine, rerecognize, translation = False, False, "local"
    if operation == "segment_only":
        mode = "source" if "source" in languages else "ja"
    if operation == "retranslate" and (languages or [mode]) in (
        ["source"],
        [source_language],
    ):
        raise ValueError("重新翻譯需要選擇翻譯輸出語言")

    preparing = (
        target.startswith("model:")
        and mode == "prepare"
        and target == f"model:{quality}"
        and quality in MODELS
    )
    if translation not in ("local", "hy-mt3", "hy-mt3-7b") or not all(
        isinstance(flag, bool) for flag in (context, refine, rerecognize)
    ):
        raise ValueError("翻譯模型或上下文設定無效")
    if refine and translation == "local":
        raise ValueError("二次校正需要選擇 Hy-MT3 翻譯模型及翻譯輸出")
    if not preparing:
        targets = outputs(mode, languages)
        validate_request(source_language, quality, targets, translation, operation)
        if not translation_required(source_language, targets):
            context, refine = False, False
    recover_stale(target)
    with transaction.atomic():
        _lock_sqlite_writer(target)
        job, created = SubtitleJob.objects.get_or_create(target=target)
        job = SubtitleJob.objects.select_for_update().get(pk=target)
        if not created and job.state in ("paused", "pausing"):
            raise JobConflict("請先恢復或取消已暫停的字幕工作")
        if not created and job.state in ACTIVE:
            return job
        if job.state == "done" and not preparing:
            # A crash after the database commit can leave a rollback journal.
            # Discard it before replacing the only proof that publication won.
            from .engine import configuration
            from .versions import location

            directory = location(media_path(target)[1], configuration()["data"])
            (directory / "pending.json").unlink(missing_ok=True)
        job.attempt = uuid.uuid4()
        job.priority, job.resumed_from = priority, None
        job.state = job.stage = "queued"
        job.mode, job.quality = mode, quality
        job.source_language, job.glossary = source_language, glossary
        job.translation, job.context = translation, context
        job.refine, job.rerecognize = refine, rerecognize
        job.segmentation, job.operation = segmentation, operation
        job.languages = languages
        job.quality_report = {}
        job.progress, job.error, job.no_speech = None, "", False
        job.updated_at = timezone.now()
        job.save()
        _dispatch(job)
    job.refresh_from_db()
    return job


def _dispatch(job):
    from nassav.subtitle_tasks import generate_subtitles_task

    target, attempt = job.target, str(job.attempt)

    def send():
        try:
            generate_subtitles_task.apply_async(args=(target, attempt))
        except Exception:
            SubtitleJob.objects.filter(
                target=target, attempt=attempt, state="queued"
            ).update(
                state="failed",
                stage="interrupted",
                error="無法加入字幕佇列，請確認背景服務後重試",
                updated_at=timezone.now(),
            )

    transaction.on_commit(send)


def control(target, attempt, operation):
    """Bind UI actions to the observed attempt, including a replayed resume."""
    try:
        token = uuid.UUID(str(attempt))
    except ValueError as exc:
        raise ValueError("請提供有效的字幕工作識別碼") from exc
    recover_stale(target)
    with transaction.atomic():
        _lock_sqlite_writer(target)
        job = SubtitleJob.objects.select_for_update().filter(pk=target).first()
        if not job or target.startswith("model:"):
            raise JobConflict("找不到可操作的字幕工作")
        if operation == "resume" and token == job.resumed_from:
            return job
        if token != job.attempt:
            raise JobConflict("字幕工作已更新，請重新整理")
        previous = job.state
        if operation == "prioritize" and previous == "queued":
            job.priority = "immediate"
            job.save(update_fields=["priority"])  # Keep the original queue age.
            return job
        if operation == "pause" and previous in (
            "queued",
            "running",
            "pausing",
            "paused",
        ):
            if previous in ("paused", "pausing"):
                return job
            job.state = "paused" if previous == "queued" else "pausing"
        elif operation == "resume" and (
            previous == "paused"
            or (previous == "failed" and job.stage == "interrupted")
        ):
            job.resumed_from, job.attempt = job.attempt, uuid.uuid4()
            job.state, job.error = "queued", ""
        elif operation == "cancel" and previous in (*ACTIVE, "cancelled"):
            if previous in ("cancelling", "cancelled"):
                return job
            job.state = (
                "cancelled" if previous in ("queued", "paused") else "cancelling"
            )
        else:
            raise JobConflict("目前狀態無法執行這項字幕操作")
        job.stage = job.state
        job.updated_at = timezone.now()
        job.save(
            update_fields=[
                "attempt",
                "resumed_from",
                "state",
                "stage",
                "error",
                "updated_at",
            ]
        )
        if operation == "resume":
            _dispatch(job)
    job.refresh_from_db()
    return job


def cancel(target):
    # Compatibility for DELETE and model preparation, scoped to a single delivery.
    job = SubtitleJob.objects.filter(pk=target, state__in=ACTIVE).first()
    if not job:
        return
    if target.startswith("model:"):
        SubtitleJob.objects.filter(
            pk=target, attempt=job.attempt, state="queued"
        ).update(state="cancelled", stage="cancelled", updated_at=timezone.now())
        SubtitleJob.objects.filter(
            pk=target, attempt=job.attempt, state="running"
        ).update(state="cancelling", updated_at=timezone.now())
        return
    try:
        control(target, job.attempt, "cancel")
    except JobConflict:
        return


def claim(target, attempt):
    """A live Celery delivery may yield its slot to an older or urgent video."""
    now = timezone.now()
    with transaction.atomic():
        _lock_sqlite_writer(target)
        queued = SubtitleJob.objects.filter(state="queued")
        delivered = queued.filter(pk=target, attempt=attempt).first()
        if delivered is None:
            return None
        if target.startswith("model:"):
            job = delivered
        else:
            job = (
                queued.select_for_update()
                .exclude(target__startswith="model:")
                .order_by(
                    Case(
                        When(updated_at__lte=now - timedelta(minutes=5), then=0),
                        When(priority="immediate", then=1),
                        default=2,
                    ),
                    "updated_at",
                    "target",
                )
                .first()
            )
        if job is None:
            return None
        claimed = queued.filter(target=job.target, attempt=job.attempt).update(
            state="running", stage="starting", updated_at=now
        )
        if job.pk != target:
            # The preferred task's own delivery will be stale. Replace this slot.
            _dispatch(delivered)
        if not claimed:
            return None
        job.state, job.stage = "running", "starting"
        return job


def run(target, attempt, engine=None):
    job = claim(target, attempt)
    if job is None:
        return
    target, attempt = job.target, job.attempt
    owned = SubtitleJob.objects.filter(target=target, attempt=attempt)
    resources = ExitStack()
    journal = None
    failure = None
    progress_metrics = {"updates": 0, "rows": 0, "seconds": 0.0}

    def cancelled():
        return not owned.filter(state="running").exists()

    def progress(stage, percent):
        began = time.perf_counter()
        if percent is not None:
            percent = max(0, min(100, int(percent)))
        report = getattr(selected_engine, "live_report", None)
        rows = owned.filter(state="running").update(
            stage=str(stage)[:64],
            progress=percent,
            updated_at=timezone.now(),
            **(
                {"quality_report": report}
                if isinstance(report, dict) and report
                else {}
            ),
        )
        if not rows:
            owned.filter(state="pausing").update(updated_at=timezone.now())
        progress_metrics["updates"] += 1
        progress_metrics["rows"] += rows
        progress_metrics["seconds"] += time.perf_counter() - began

    try:
        from pathlib import Path

        from .engine import configuration

        preparing = target.startswith("model:")
        video = (
            Path(configuration()["data"]) / ".model"
            if preparing
            else media_path(target)[1]
        )
        from .files import LANGUAGES, sidecar
        from .pipeline import digest

        # Only replace a stored mirror when it still matches the previous source.
        mirrors = {}
        if not preparing:
            from .files import existing_sidecar
            from .versions import begin, location, record

            from .staging import artifacts
            from .versions import recover

            data = configuration()["data"]
            recover(video, data)
            paths = [
                *[
                    sidecar(video, lang, legacy=legacy)
                    for lang in LANGUAGES
                    for legacy in (True, False)
                ],
                video.with_suffix(".uav-subtitles.json"),
                *artifacts(video, data),
                location(video, data) / "index.json",
            ]
            # Legacy in-process engines write directly. Managed Runners publish
            # only inside the final transaction after checking the attempt.
            if engine is not None:
                journal = begin(video, data, paths)

            record(
                video,
                configuration()["data"],
                {
                    language: existing_sidecar(video, language)
                    for language in LANGUAGES
                    if existing_sidecar(video, language).is_file()
                },
                "before-" + job.operation,
                "existing",
            )
            for language in LANGUAGES:
                source = sidecar(video, language, legacy=True)
                destination = sidecar(video, language)
                if source != destination and source.is_file() and destination.is_file():
                    previous = digest(source)
                    if previous == digest(destination):
                        mirrors[language] = previous
        selected_engine = engine or UAVEngine(
            translation=job.translation,
            context=job.context,
            refine=job.refine,
            rerecognize=job.rerecognize,
            prepare_model=job.quality if preparing else None,
            segmentation=job.segmentation,
            operation=job.operation,
            languages=job.languages,
            source_language=job.source_language,
            glossary=job.glossary,
            workspace=resources,
            pause_requested=lambda: owned.filter(state="pausing").exists(),
        )
        result = selected_engine.generate(
            video, job.mode, job.quality, progress, cancelled
        )
        performance = result.get("asr", {}).get("performance")
        if isinstance(performance, dict):
            performance["worker_progress"] = progress_metrics
        if cancelled():
            raise SubtitleCancelled()
        if result.get("error"):
            failure = {
                "error": str(result["error"])[:500],
                "quality_report": {"asr": result["asr"]} if "asr" in result else {},
            }
            return
        with transaction.atomic():
            # This conditional UPDATE is also the SQLite write lock. A pause
            # before it wins. Later control requests observe the committed state.
            if not owned.filter(state="running").update(stage="validating"):
                raise SubtitleCancelled()
            if not preparing and engine is None:
                journal = begin(video, data, paths)
                if selected_engine.publish:
                    selected_engine.publish()
            from django.conf import settings

            if not preparing and getattr(settings, "SUBTITLE_DIR", None):
                import shutil

                from .files import LANGUAGES, parse_srt, read_srt, sidecar

                for language in LANGUAGES:
                    source = sidecar(video, language, legacy=True)
                    destination = sidecar(video, language)
                    if source.is_file() and (
                        not destination.exists()
                        or (
                            language in mirrors
                            and digest(destination) == mirrors[language]
                        )
                    ):
                        parse_srt(read_srt(source))
                        destination.parent.mkdir(parents=True, exist_ok=True)
                        import os
                        import tempfile

                        with tempfile.NamedTemporaryFile(
                            dir=destination.parent, delete=False
                        ) as handle:
                            temporary = Path(handle.name)
                        try:
                            shutil.copy2(source, temporary)
                            os.replace(temporary, destination)
                        finally:
                            temporary.unlink(missing_ok=True)
            if not preparing:
                record(
                    video,
                    configuration()["data"],
                    {
                        language: existing_sidecar(video, language)
                        for language in LANGUAGES
                        if existing_sidecar(video, language).is_file()
                    },
                    job.operation,
                    "system",
                )
            owned.filter(state="running").update(
                state="done",
                stage="done",
                progress=100,
                no_speech=bool(result.get("no_speech")),
                quality_report={
                    key: result[key]
                    for key in (
                        "repaired",
                        "examined",
                        "skipped_manual",
                        "timing",
                        "tracks",
                        "postprocessed",
                        "entity_candidates",
                        "entity_method",
                        "restored",
                        "asr",
                        "translation_cache",
                        "detected_language",
                        "recognizer",
                        "language_counts",
                        "asr_cache_hit",
                        "suspicious",
                    )
                    if key in result
                },
                updated_at=timezone.now(),
            )
        if journal is not None:
            with transaction.atomic():
                # A new enqueue may have already cleared this journal and
                # replaced it with its own. Never unlink a later attempt's file.
                _lock_sqlite_writer(target)
                if owned.select_for_update().filter(state="done").exists():
                    journal.unlink(missing_ok=True)
                journal = None
    except SubtitleCancelled:
        pass
    except Exception:
        import logging

        logging.getLogger(__name__).exception("Subtitle job failed: %s", target)
        failure = dict(
            error="模型準備失敗，請確認本機引擎、Ollama、網路與磁碟空間"
            if target.startswith("model:")
            else "只做智慧斷句失敗，請確認有效來源時間戳快取；可先執行智慧重新斷句或重新校準"
            if job.operation == "segment_only"
            else "字幕處理失敗，請確認本機引擎、模型與磁碟空間後重試",
        )
    finally:
        try:
            if (
                journal is not None
                and journal.exists()
                and owned.filter(
                    state__in=("running", "pausing", "cancelling")
                ).exists()
            ):
                recover(video, data)
        finally:
            resources.close()
        # No new attempt can start until rollback and child cleanup have finished.
        with transaction.atomic():
            now = timezone.now()
            terminal = "failed" if failure else "cancelled"
            owned.filter(state="running").update(
                state=terminal, stage=terminal, updated_at=now, **(failure or {})
            )
            owned.filter(state="pausing").update(
                state="paused", stage="paused", error="", updated_at=now
            )
            owned.filter(state="cancelling").update(
                state="cancelled", stage="cancelled", error="", updated_at=now
            )
