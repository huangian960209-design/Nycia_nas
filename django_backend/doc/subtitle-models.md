# 本機字幕模型、版本與授權

## 安裝與更新

在 `django_backend/` 下操作。新環境執行 [setup-subtitles.ps1](../scripts/setup-subtitles.ps1)。
若已有可用的 UAV，僅須在字幕專用環境加入推論套件，保留既有 Whisper 權重。
自訂字幕 Python 路徑時，將下列命令的路徑替換為該解譯器。

```powershell
uv pip install --python .subtitle-venv/Scripts/python.exe sherpa-onnx==1.13.4
```

安裝套件不會下載辨識模型。首次選用或在模型管理中指定準備時，
才從固定版本下載該模型的 `model.int8.onnx` 和 `tokens.txt`，
存入 `DataDir/subtitle_tools/models/<模型倉庫名稱>/`。狀態頁以檔案大小檢查是否已安裝。
使用前透過 UAV 的跨程序鎖、長度檢查和 SHA-256 驗證兩個檔案。
固定摘要見 [sherpa_asr.py](../nassav/subtitles/sherpa_asr.py)。
不執行模型倉庫內的程式。音訊與文字處理留在本機。

## 語音模型

| 選項             | 固定權重與詞表                                                                                                                                 |            下載量 | 行為                                                                 |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------------: | -------------------------------------------------------------------- |
| SenseVoice Small | [2365baea](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/tree/2365baeacb507f821a0c8120fcee3d484dba7a07) | 239,549,735 bytes | 可手動指定中文、粵語、日語、英語。自動或混合模式逐區段讀取語言標記。 |
| Paraformer-zh    | [906992d3](https://huggingface.co/csukuangfj/sherpa-onnx-paraformer-zh-2024-03-09/tree/906992d326ebf0c5171cde675aa0902be9e5bc6c)               | 227,405,559 bytes | 中文或英文。模型本身不判斷語言。                                     |

兩個模型均使用 CPU，讀取單聲道 16 kHz PCM16，最多使用四個推論執行緒。
字幕起訖時間來自語音活動偵測（VAD）切出的區間。單次解碼上限為 20 秒。
[這個 Paraformer ONNX 版本](https://k2-fsa.github.io/sherpa/onnx/pretrained_models/offline-paraformer/paraformer-models.html)
沒有逐字時間戳。不要把區間邊界或後續拆句的估算時間當作原生字級對齊。
SenseVoice 的同一區段也只回傳一個主要語言，區段內同時出現兩種語言的標記可能不完整。

## 翻譯模型

Hy-MT3 的 [1.8B](https://huggingface.co/tencent/Hy-MT3-1.8B-GGUF/tree/02969629feae5b30a9c084179517a5de188f8862)
和 [7B](https://huggingface.co/tencent/Hy-MT3-7B-GGUF/tree/4447cb3fa166b0a9b7219fe942a7fa979ac46423)
均選用官方 Q4_K_M，模型卡標示 Apache-2.0。
[catalog.py](../nassav/subtitles/catalog.py) 指定下載版本、大小與 SHA-256。
先查詢本機 Ollama 已有的內容摘要，找不到才下載並校驗 GGUF。
首次安裝需預留暫存與 Ollama 儲存兩份權重的空間。匯入後暫存自動清除。
使用 [Ollama 的檔案摘要介面](https://github.com/ollama/ollama/blob/main/docs/api.md#create-a-model-from-gguf)
指定權重建立本機別名，不隨遠端標籤變動。

## 來源與再散布

- 語音模型由 Alibaba Group 的 FunASR / FunAudioLLM 團隊提供，
  ONNX 轉換版本由 csukuangfj 發布。
  [SenseVoiceSmall](https://huggingface.co/FunAudioLLM/SenseVoiceSmall)
  採 [FunASR Model Open Source License Agreement 1.1](https://github.com/modelscope/FunASR/blob/main/MODEL_LICENSE)。
  使用或再散布時保留來源、作者、原模型名稱及適用的授權資訊。
- [Paraformer-zh](https://huggingface.co/funasr/paraformer-zh) 與
  [Fun-ASR-Nano-2512](https://huggingface.co/FunAudioLLM/Fun-ASR-Nano-2512)
  的模型卡標示 Apache-2.0。[維護者對模型權重的說明](https://github.com/QwenAudio/SenseVoice/issues/287)
  同時要求保留 FunASR 來源與名稱。轉換倉庫未另列明確授權，發行前應再核對實際檔案條款。
  Nyxia 不在安裝包中重新散布這些權重。
- [sherpa-onnx 1.13.4](https://pypi.org/project/sherpa-onnx/1.13.4/)
  採 Apache-2.0，[ONNX Runtime](https://github.com/microsoft/onnxruntime/blob/main/LICENSE)
  採 MIT。若打包執行環境，保留對應的授權、著作權與第三方聲明。

## 待評估模型

Fun-ASR-Nano-2512 的官方 Python 範例使用額外模型程式、PyTorch 與 torchaudio，
可回傳 token 級時間。這次未載入其程式或權重，模型清單仍不提供選項。
納入前需固定推論程式與權重、比較臺灣國語及方言的 CER、英文 WER、
混合語音與長片時間偏差、速度和 RAM／VRAM，並驗證 CPU、GPU 相容性與取消流程。
