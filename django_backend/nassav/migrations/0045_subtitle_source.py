from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("nassav", "0044_operator_profile")]
    operations = [
        migrations.AddField(
            model_name="subtitlejob",
            name="source_language",
            field=models.CharField(default="ja", max_length=8),
        ),
        migrations.AddField(
            model_name="subtitlejob",
            name="glossary",
            field=models.JSONField(default=dict),
        ),
    ]
