# 多語字幕本機量測

## 已觀察結果

本次在 Windows、32 GiB RAM 與 RTX 5060 Ti 環境使用 CPU 模式。
`balanced` 使用 Whisper small Q5_1，兩種 sherpa-onnx 模型使用 int8。
每格為單次結果，主機同時有其他工作，各程序啟動耗時差異很大。
表內 RAM、VRAM 為整台機器抽樣峰值（MiB），無法歸因到單一模型。
Windows 虛擬環境的 Python 啟動器本身僅約 5 MiB，不含實際推論子程序，
因此不採用該數值推估模型占用。不要據此比較速度或決定最佳預設值。

| 樣本  | 模型       | CER   | WER   | 邊界 MAE (ms) | 秒     | RTF   | RAM   | VRAM | 快取視窗 |
| ----- | ---------- | ----- | ----- | ------------- | ------ | ----- | ----- | ---- | -------- |
| zh-TW | sensevoice | 14.3% | —     | 335           | 10.67  | 1.89  | 24134 | 3148 | 0        |
| zh-TW | paraformer | 4.8%  | —     | 335           | 9.97   | 1.76  | 23827 | 3136 | 0        |
| zh-TW | balanced   | 4.8%  | —     | 20            | 8.45   | 1.49  | 23564 | 2839 | 1        |
| zh    | sensevoice | 15.4% | —     | 488           | 46.67  | 8.31  | 24910 | 2749 | 0        |
| zh    | paraformer | 0.0%  | —     | 488           | 79.92  | 14.23 | 25576 | 2930 | 0        |
| zh    | balanced   | 0.0%  | —     | 350           | 109.17 | 19.44 | 26118 | 3200 | 0        |
| en    | sensevoice | 8.3%  | 18.2% | 320           | 72.73  | 19.76 | 26659 | 3221 | 0        |
| en    | paraformer | 0.0%  | 0.0%  | 320           | 110.95 | 30.15 | 26820 | 3085 | 0        |
| en    | balanced   | 8.3%  | 9.1%  | 25            | 74.94  | 20.36 | 26701 | 3056 | 0        |
| ja    | sensevoice | 5.9%  | —     | 570           | 71.84  | 9.95  | 27700 | 3096 | 0        |
| ja    | balanced   | 11.8% | —     | 190           | 48.31  | 6.69  | 27110 | 3051 | 0        |
| yue   | sensevoice | 0.0%  | —     | 580           | 59.88  | 11.55 | 26546 | 3000 | 0        |

### 混合語言與異常條件

| 樣本    | 模型       | CER    | WER | 邊界 MAE (ms) | 秒    | RTF  | RAM   | VRAM | 快取視窗 |
| ------- | ---------- | ------ | --- | ------------- | ----- | ---- | ----- | ---- | -------- |
| mixed   | sensevoice | 7.8%   | —   | 463.33        | 86.44 | 4.66 | 26667 | 2884 | 0        |
| mixed   | balanced   | 8.7%   | —   | 243.42        | 78.00 | 4.20 | 28785 | 4536 | 0        |
| silence | sensevoice | —      | —   | —             | 38.48 | 6.41 | 28720 | 4707 | 0        |
| silence | paraformer | —      | —   | —             | 10.86 | 1.81 | 26681 | 3025 | 0        |
| silence | balanced   | —      | —   | —             | 15.92 | 2.65 | 27460 | 3132 | 0        |
| quiet   | sensevoice | 14.3%  | —   | 350           | 9.92  | 1.75 | 26190 | 2986 | 0        |
| quiet   | paraformer | 4.8%   | —   | 350           | 11.59 | 2.05 | 26950 | 2916 | 0        |
| quiet   | balanced   | 9.5%   | —   | 20            | 20.67 | 3.66 | 28169 | 3083 | 0        |
| music   | sensevoice | 14.3%  | —   | 350           | 11.25 | 1.99 | 27153 | 2944 | 0        |
| music   | paraformer | 4.8%   | —   | 350           | 9.11  | 1.61 | 26201 | 2890 | 0        |
| music   | balanced   | 9.5%   | —   | 0             | 8.00  | 1.41 | 25490 | 2979 | 0        |
| wrong   | sensevoice | 14.3%  | —   | 335           | 5.94  | 1.05 | 25191 | 2985 | 0        |
| wrong   | paraformer | 4.8%   | —   | 335           | 6.31  | 1.12 | 25466 | 2977 | 0        |
| wrong   | balanced   | 304.8% | —   | 20            | 7.09  | 1.25 | 25178 | 3065 | 0        |
| long    | sensevoice | 7.8%   | —   | 468.33        | 17.31 | 0.01 | 25195 | 3059 | 0        |
| long    | balanced   | 8.7%   | —   | 153.5         | 31.88 | 0.02 | 24875 | 3355 | 3        |

混合樣本兩個可用模型都辨識出華語、英語、日語三段，語言欄位分別為
`zh`、`en`、`ja`。30 分鐘稀疏長檔改用自動偵測，兩模型均回報 `mixed`。
混合與長檔的時間邊界均匹配 3/3，無法推論句中即時切換語言的成效。
長檔的 Whisper small 列採用重測結果，重用了三個快取視窗。
三個靜音測試在 VAD 階段結束，沒有字幕。低音量與背景旋律測試均輸出文字。

`wrong` 將國語手動指定為英語，兩個 sherpa-onnx 模型仍輸出中文，
語言欄位沿用手動指定的英語。Whisper small 輸出英文句子，與中文原文比較的
插入錯誤使 CER 超過 100%。手動指定有誤時請重新選擇來源或改用自動偵測。

### 文字結果解讀

臺灣國語句中的「悠遊卡」分別被辨識成「优优卡」、「悠悠卡」與「悠遊卡」。
把九寫成 9 也計為一次字元替換，因此 CER 包含書寫差異。
普通話範例的兩個數字在 SenseVoice 輸出為 9、5。
英語 SenseVoice 收尾將兩個詞 `at nine` 合為 `at9`，計入兩個詞級錯誤。
單一合成聲線、單句或模型作者提供的示例無法代表真實口音、多說話者或實際影片品質。

另以本機 Hy-MT3 1.8B Q4 檢查書面中文。輸入四句自撰的華語、英語、
日語與粵語字幕，保留上下文，輸出兩種中文字形。直接要求翻成繁中時，
有一次模型仍回傳粵語口語。改為共用一份書面中文譯文，再用 OpenCC 選擇字形。
重測時「我唔知佢喺邊。」分別得到「我不知道他在哪裡。」和「我不知道他在哪里。」。
無須翻譯的華語句未送模型，另外六個譯文共發出五次本機推論，初稿快取命中一次。
此項只驗證處理流程，不代表粵語翻譯整體準確度。

## 測試素材與重做方式

從 `django_backend/` 執行。素材放在 `resource/subtitle-engine/test-audio/`，
每種語言一個單聲道 PCM16 16 kHz WAV 與一份共用 UTF-8 `references.json`。
每段上限 60 秒。測試只複製音訊至暫存目錄，不修改輸入。
報告包含辨識文字，請保存在本機。執行前先在字幕面板準備所選模型，
避免首次下載時間影響速度。辨識模型缺失時正式引擎仍會按需下載。

臺灣國語與英語採用 Windows 合成語音。日語、普通話和粵語取自
[SenseVoiceSmall 的範例目錄](https://huggingface.co/FunAudioLLM/SenseVoiceSmall/tree/4fc3c8672be577c524b60dc91b119a70f164ded1/example)
中同名的 `ja.mp3`、`zh.mp3`、`yue.mp3`。手工聽打可能有歧義。
未另行確認個別錄音授權，儲存庫不散布錄音。下列命令僅使用本機副本。
使用已安裝兩個相應桌面語音的 PowerShell 7，在新的素材目錄建立參考檔與 WAV。

```powershell
$dir = (Resolve-Path resource/subtitle-engine/test-audio).Path
$ref = [ordered]@{
    'zh-TW' = '我們明天早上九點在臺北車站見面，記得帶悠遊卡。'
    'en' = 'We will meet at the train station tomorrow morning at nine.'
    'ja' = 'うちの中学は弁当制で、持っていけない場合は五十円の学校販売のパンを買う。'
    'zh' = '开放时间早上九点至下午五点。'
    'yue' = '呢幾個字都表達唔到我想講嘅意思。'
}
$ref | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $dir 'references.json')
Add-Type -AssemblyName System.Speech
$audio = [System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(
    16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,
    [System.Speech.AudioFormat.AudioChannel]::Mono)
foreach ($lang in @('zh-TW','en')) {
    $voice = if ($lang -eq 'en') {'Microsoft Zira Desktop'} else {'Microsoft Hanhan Desktop'}
    $synth = [System.Speech.Synthesis.SpeechSynthesizer]::new()
    try {
        $synth.SelectVoice($voice)
        $synth.SetOutputToWaveFile((Join-Path $dir "$lang.wav"), $audio)
        $synth.Speak($ref[$lang])
    } finally {
        $synth.Dispose()
    }
}
foreach ($lang in @('ja','zh','yue')) {
    ffmpeg -v error -nostdin -n -i (Join-Path $dir "$lang.mp3") -ar 16000 -ac 1 -c:a pcm_s16le (Join-Path $dir "$lang.wav")
}
uv run python scripts/benchmark_subtitle_languages.py --models sensevoice paraformer balanced --cases zh-TW zh en ja yue mixed silence quiet music wrong long --output local-asr-report.json
```

可另外指定 `--auto` 測試自動偵測，`--cases` 控制子集，`--samples`
與 `--data` 分別指定素材與模型目錄，`--runtime` 指向字幕 Python，
`--timeout` 為每次測試的逾時秒數。每次請使用新的 `--output` 檔名。
測試使用正式 runner 的 `--mode source --operation regenerate --asr-backend cpu`，
不呼叫翻譯模型。手動來源只測該語言的辨識，無法用來評估自動語言判斷。

## 指標和限制

- CER 以參考字元為分母計算編輯距離。先做 NFKC 與大小寫正規化，
  移除空白與標點。中文與粵語再以 OpenCC t2s 統一字形，日語保留原字形。
  混合樣本整段套用 t2s，可能折疊少量日文異體字。數字格式與數詞不做互換。
- WER 僅列有明確詞界的英語樣本，保留單字中的撇號。
  靜音段不計 CER 或 WER，檢查是否誤產生字幕。
- 時間邊界 MAE 以每段乾淨 WAV 的 20 ms 取樣窗峰值達全段峰值 3% 的
  首末時段作為參考。每個 cue 指派給正重疊時間最長的參考語段，
  合併同段的首尾後，取起訖誤差絕對值平均，以毫秒表示。
  報告另列參考語段命中數與未匹配 cue 數。沒有人工逐詞對齊，不能推論逐詞精度。
- RTF 為啟動至結束耗時除以音訊秒數，含 VAD、模型載入及預處理。
  `window_hits` 或 `cache_hit` 表示曾重用辨識資料，速度不可與全新推論直接比較。
  Windows 約每 250 ms 加上查詢耗時抽樣。主程序工作集峰值未計入
  Whisper 原生子程序。系統 RAM 與 nvidia-smi 回報的 GPU 記憶體是全機占用，
  可能混有其他工作。無法取得的值留空，CPU 測試不代表 CUDA 推論所需顯存。
- 混合檔依序串接臺灣國語、英語與日語，段間留白 1 秒。
  長檔改為 900 秒間隔，檢查相隔約 30 分鐘的片段能否保留絕對時間。
  這無法模擬持續半小時的密集對話。低音量為原幅度的 1/32，
  背景旋律為合成音階，另測 6 秒純靜音與刻意把臺灣國語指定為英語。
