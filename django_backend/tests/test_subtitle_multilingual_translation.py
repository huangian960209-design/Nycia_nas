"""Run with uv run pytest tests/test_subtitle_multilingual_translation.py -q."""

import pytest
from nassav.subtitles import translation


def cue(language, text, start=0):
    return {"start": start, "end": start + 1, "text": text, "language": language}


def render(cues, target, **options):
    return translation.render_cues(
        cues, target, lambda stage, percent: None, lambda: False, **options
    )


def test_provider_translates_only_nonmatching_segments(tmp_path):
    provider = translation.OllamaTranslationProvider(tmp_path, identity="test")
    prompts = []

    def request(prompt, cancelled):
        prompts.append(prompt)
        return "Hi"

    provider.request = request
    assert provider.translate(
        ["Hello", "你好"], ["en", "zh"], "en", lambda n: None, lambda: False
    ) == ["Hello", "Hi"]
    assert len(prompts) == 1
    assert "Hello" in prompts[0] and "你好" in prompts[0]


def test_chinese_script_and_punctuation_without_ollama():
    original = [
        cue("zh", "这个软件支持 OpenAI GPT-4.1 吗"),
        cue("zh", "我已经下载了但是还没安装", 1.1),
        cue("zh", "请访问 https://nyxia.io", 3.0),
    ]
    progress = []
    result = translation.render_cues(
        original, "zh-TW", lambda *args: progress.append(args), lambda: False
    )
    assert result == [
        cue("zh", "這個軟體支援 OpenAI GPT-4.1 嗎？"),
        cue("zh", "我已經下載了，但是還沒安裝。", 1.1),
        cue("zh", "請訪問 https://nyxia.io", 3.0),
    ]
    assert original[0]["text"] == "这个软件支持 OpenAI GPT-4.1 吗"
    assert {stage for stage, _ in progress} == {"correct_text"}
    assert progress[-1][1] == 100
    assert render([cue("zh", "臺灣的軟體。")], "zh-CN") == [cue("zh", "台湾的软件。")]


def test_no_punctuation_when_clause_continues_and_never_rewrite_proper_names():
    result = render(
        [
            cue("zh", "你打开了"),
            cue("zh", "OpenAI.com 的页面吗？", 1.05),
            cue("zh", "U盘上的版本是 1.2.3", 2.1),
        ],
        "zh-TW",
    )
    assert [item["text"] for item in result] == [
        "你開啟了",
        "OpenAI.com 的頁面嗎？",
        "U盤上的版本是 1.2.3",
    ]


def test_glossary_uses_longest_literal_match_once_excluding_partial_identifiers():
    result = render(
        [cue("zh", "你夏使用 A+B 和 AI 以及 OpenAI")],
        "zh-TW",
        glossary={"你": "我", "你夏": "Nyxia", "A+B": "AI", "AI": "人工智能"},
    )
    assert result[0]["text"] == "Nyxia使用 AI 和 人工智慧 以及 OpenAI"


@pytest.mark.parametrize(
    "value",
    [
        [],
        {"": "name"},
        {"a": ""},
        {"a": "x\n2"},
        {"a": "x\u2028y"},
        {"a": "time --> cue"},
        {"b": 1},
        {"x": "a" * 65},
        {str(i): "name" for i in range(65)},
    ],
)
def test_glossary_rejects_unsafe_or_unbounded_entries(value):
    with pytest.raises(ValueError):
        translation.validate_glossary(value)


def test_original_and_cantonese_transcription_are_distinct_from_written_chinese(
    tmp_path,
):
    original = [cue("yue", "我唔知佢喺邊")]
    for target in ("source", "yue"):
        assert render(original, target, glossary={"佢": "他"}) == original
    with pytest.raises(ValueError):
        render([cue("en", "What?")], "yue")
    with pytest.raises(ValueError):
        render(original, "zh-TW")
    provider = translation.OllamaTranslationProvider(tmp_path, identity="test")
    prompts = []

    def request(prompt, cancelled):
        prompts.append(prompt)
        return "我不知道他在哪里。"

    provider.request = request
    assert render(original, "zh-TW", provider=provider) == [
        cue("yue", "我不知道他在哪裡。")
    ]
    # Keep the same written translation in both scripts. Direct requests for
    # Traditional Chinese may reproduce spoken Cantonese verbatim.
    assert render(original, "zh-CN", provider=provider) == [
        cue("yue", "我不知道他在哪里。")
    ]
    assert len(prompts) == 1
    assert "Cantonese" in prompts[0] and "Simplified Chinese" in prompts[0]


def test_mixed_translation_skips_matching_cues_but_keeps_them_as_context(tmp_path):
    original = [cue("zh", "你好。"), cue("en", "Hello!", 1), cue("ja", "元気？", 2)]
    provider = translation.OllamaTranslationProvider(tmp_path, identity="test")
    prompts = []
    replies = iter(["哈喽！", "你好吗？"])

    def request(prompt, cancelled):
        prompts.append(prompt)
        return next(replies)

    provider.request = request
    expected = [cue("zh", "你好。"), cue("en", "哈嘍！", 1), cue("ja", "你好嗎？", 2)]
    assert render(original, "zh-TW", provider=provider) == expected
    assert "你好。" in prompts[0] and "元気？" in prompts[0]
    assert "English" in prompts[0] and "Japanese" not in prompts[0]
    assert render(original, "zh-TW", provider=provider) == expected
    assert provider.report()["final_hits"] == 2
    assert len(prompts) == 2


def test_model_draft_review_recovery_and_final_keys_include_source_and_asr(tmp_path):
    requests = []

    def request(prompt, cancelled):
        requests.append(prompt)
        if len(requests) % 3 == 1:
            raise translation.TranslationRepeatLimitError()
        return "Hello"

    for signature in ("whisper-a", "whisper-b"):
        provider = translation.OllamaTranslationProvider(
            tmp_path, identity="model", refine=True, asr_signature=signature
        )
        provider.request = request
        for source, label in (("zh", "Chinese"), ("yue", "Cantonese")):
            start = len(requests)
            assert render([cue(source, "你好")], "en", provider=provider) == [
                cue(source, "Hello")
            ]
            assert len(requests) == start + 3
            for prompt in requests[start:]:
                assert label in prompt and "English" in prompt
                assert "Japanese" not in prompt and "日文" not in prompt
    assert len(requests) == 12


@pytest.mark.parametrize("source,target", [("en", "ja"), ("und", "zh-CN")])
def test_direct_target_and_no_assumed_japanese_source(tmp_path, source, target):
    provider = translation.OllamaTranslationProvider(tmp_path, identity="test")
    prompts = []

    def request(prompt, cancelled):
        prompts.append(prompt)
        return "こんにちは" if target == "ja" else "你好。"

    provider.request = request
    render([cue(source, "Hello")], target, provider=provider)
    assert len(prompts) == 1
    if target == "ja":
        assert "English" in prompts[0] and "into Japanese" in prompts[0]
    else:
        assert "Simplified Chinese" in prompts[0] and "Japanese" not in prompts[0]


def test_unsupported_pairs_and_cancelled_conversion_do_not_compute(tmp_path):
    provider = translation.OllamaTranslationProvider(tmp_path, identity="test")
    provider.request = lambda *args: pytest.fail("unexpected translation")
    with pytest.raises(ValueError):
        provider.translate(["Hi"], "en", "ko", lambda n: None, lambda: False)
    with pytest.raises(ValueError):
        provider.translate(["Hi"], "ko", "zh-TW", lambda n: None, lambda: False)
    with pytest.raises(InterruptedError):
        translation.render_cues(
            [cue("zh", "中文")], "zh-TW", lambda *args: None, lambda: True
        )
