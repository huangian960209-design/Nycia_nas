import re
from pathlib import Path
from urllib.parse import quote

from django.db import migrations, models

_FILENAME_MEDIA = re.compile(r"^(?P<account>.+)-(?P<tweet>\d{15,})-(?P<serial>\d+)$")


def backfill_photo_post_grouping(apps, schema_editor):
    Photo = apps.get_model("nassav", "Photo")
    to_update = []
    for photo in Photo.objects.filter(source_post_key=""):
        stem = Path(photo.filename or "").stem
        matched = _FILENAME_MEDIA.fullmatch(stem)
        if not matched:
            continue
        account = matched.group("account")
        tweet_id = matched.group("tweet")
        serial = int(matched.group("serial"))
        photo.source_post_key = f"x:{tweet_id}"
        photo.media_order = serial
        if not photo.source_account:
            photo.source_account = account
        if not photo.source_url:
            photo.source_url = (
                f"https://x.com/{quote(account, safe='')}/status/{tweet_id}"
            )
        to_update.append(photo)
    if to_update:
        Photo.objects.bulk_update(
            to_update,
            ["source_post_key", "media_order", "source_account", "source_url"],
            batch_size=200,
        )


class Migration(migrations.Migration):
    dependencies = [("nassav", "0046_subtitle_job_control")]
    operations = [
        migrations.AddField(
            model_name="photo",
            name="source_post_key",
            field=models.CharField(
                blank=True, db_index=True, default="", max_length=255
            ),
        ),
        migrations.AddField(
            model_name="photo",
            name="media_order",
            field=models.PositiveIntegerField(default=0),
        ),
        migrations.AddField(
            model_name="photo",
            name="post_text",
            field=models.TextField(blank=True, default=""),
        ),
        migrations.AddField(
            model_name="photo",
            name="rating",
            field=models.PositiveSmallIntegerField(db_index=True, default=0),
        ),
        migrations.RunPython(backfill_photo_post_grouping, migrations.RunPython.noop),
    ]
