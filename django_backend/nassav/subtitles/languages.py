"""One language contract for the API, batch command and isolated runner."""

SOURCES = ("auto", "ja", "zh", "yue", "en", "mixed")
WHISPER = ("fast", "balanced", "quality", "extreme")
ASR_LANGUAGES = {
    "auto": SOURCES,
    "reazon": ("ja",),
    "sensevoice": SOURCES,
    "paraformer": ("zh", "en"),
    **{key: ("ja", "zh", "en", "auto", "mixed") for key in WHISPER},
}
OUTPUTS = {
    "ja": "日本語",
    "en": "English",
    "zh-TW": "繁體中文",
    "zh-CN": "简体中文",
    "yue": "粵語原文",
    "source": "原文",
}
MODES = {
    **{key: (key,) for key in OUTPUTS},
    "zh": ("zh-TW",),
    "all": ("ja", "en", "zh-TW"),
}
LOCAL_PAIRS = (("ja", "en"), ("ja", "zh-TW"), ("en", "zh-TW"))


def outputs(mode, languages):
    if not isinstance(mode, str) or mode not in MODES:
        raise ValueError("字幕輸出語言無效")
    if languages is not None and (
        not isinstance(languages, list)
        or len(languages) > len(OUTPUTS)
        or any(not isinstance(item, str) or item not in OUTPUTS for item in languages)
    ):
        raise ValueError("請選擇有效字幕語言")
    return list(dict.fromkeys(languages or MODES[mode]))


def translation_required(source, targets):
    return any(
        target not in ("source", source)
        and not (source == "zh" and target in ("zh-TW", "zh-CN"))
        for target in targets
    )


def validate_request(source, quality, targets, translation, operation):
    if (
        source not in SOURCES
        or not isinstance(quality, str)
        or quality not in ASR_LANGUAGES
    ):
        raise ValueError("來源語言或辨識模型無效")
    if operation not in ("generate", "regenerate", "retranslate"):
        return
    if operation != "retranslate" and source not in ASR_LANGUAGES[quality]:
        raise ValueError("所選辨識模型不支援此來源語言")
    if "yue" in targets and source != "yue":
        raise ValueError("粵語原文僅適用於粵語來源")
    if translation == "local" and any(
        translation_required(source, [target]) and (source, target) not in LOCAL_PAIRS
        for target in targets
    ):
        raise ValueError("低資源翻譯不支援此語言組合，請選用本機 Hy-MT3")
