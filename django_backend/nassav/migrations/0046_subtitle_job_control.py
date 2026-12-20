from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("nassav", "0045_subtitle_source")]
    operations = [
        migrations.AddField(
            model_name="subtitlejob",
            name="resumed_from",
            field=models.UUIDField(editable=False, null=True),
        ),
        migrations.AddField(
            model_name="subtitlejob",
            name="priority",
            field=models.CharField(default="normal", max_length=12),
        ),
    ]
