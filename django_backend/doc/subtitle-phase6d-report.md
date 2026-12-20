# Phase 6D 字幕工作控制與安全暫停

## 操作與排程

播放器可提高排隊影片的優先級、暫停、恢復及取消。控制請求會帶上當前工作 UUID。
恢復沿用原設定，建立新 UUID，重送同一請求只派送一次。已過期的工作不能更新新工作。
已暫停的影片保留工作紀錄與設定，不占用 worker。批次掃描會略過它，其他影片可繼續處理。

沿用 Celery default 佇列。worker 收到仍有效的投遞後，從排隊影片中選取下一項。
等待滿 5 分鐘的影片先按等待時間排序，其次是即時工作，再來是一般工作。
同級依排隊時間及影片識別碼排序。提高優先級不會重設排隊時間。
若選中其他影片，提交交易後會為原影片補送投遞。模型準備工作獨立領取。

5 分鐘是本次採用的防止長期等候門檻。排程只在有空位時生效，
不搶占執行中工作，也不保證每部影片在 5 分鐘內啟動。

## 狀態與保存邊界

| 請求或事件     | 狀態與處理                                                                           |
| -------------- | ------------------------------------------------------------------------------------ |
| 排隊中暫停     | 直接轉 `paused`，保留原設定                                                          |
| 執行中暫停     | 先轉 `pausing`，待安全邊界、清理子程序及回復未完成寫入後轉 `paused`                  |
| 取消           | 排隊或已暫停時直接轉 `cancelled`，執行或正暫停時經 `cancelling` 收尾                 |
| 恢復           | 已暫停或中斷的工作換新 UUID，重新排隊並驗證已有結果                                  |
| 心跳中斷       | 查詢或重試時，逾 10 分鐘的執行工作標為 `failed / interrupted`，正暫停者轉為 `paused` |
| 排隊或取消逾時 | 排隊超過一天可恢復，取消超過 60 秒視為已取消                                         |

辨識沿用 Phase 4C 的視窗身分與驗證。原生辨識進行中收到暫停時，
先等有效結果落盤。翻譯與校正沿用 Phase 5 的 SQLite 快取，當前請求通過驗證後
才保存。暫停等候超過 180 秒會改走取消與清理流程，沒有完整保存的工作需重做。
不凍結 GPU 程序。Windows 透過 Job Object 管理 Runner 的生命週期。

Runner 把字幕、來源資訊、時間資料及人物資料寫入工作專屬目錄。完成所選校正後，
worker 在資料庫交易內確認當前 attempt 仍有發布權，檢查變動軌的 SRT、來源雜湊及原檔，
再逐檔替換並更新版本索引。外部修改過的儲存副本會保留。
寫入失敗時使用既有恢復日誌回復。若資料庫已提交完成而清理前中斷，
下一次排隊會先清掉已完成工作的日誌，避免回退已發布的版本。
多個檔案仍逐檔替換，跨檔案系統不保證同一瞬間切換。

## 驗證與範圍

- 後端全套測試 1,029 項通過、27 項略過。另行啟用下列 CUDA 測試，
  其他需要外部素材的測試仍依環境略過。工程測試不涵蓋人工聽辨或翻譯品質評分。
- 隔離的 300 秒固定日文 PCM，使用本機 CUDA、extreme 與日文原文輸出。
  實測暫停時保存 2 個視窗，沒有正式 SRT 或來源資訊。恢復時 14 個視窗中
  命中原有 2 個，兩檔修改時間保持不變，完成其餘 12 個後發布字幕。
  另以 60 秒固定樣本驗證 5 個視窗全數命中。保存數會隨硬體及暫停時機改變。
- 自動測試涵蓋重複投遞、過期請求、優先順序、取消與暫停競爭、心跳逾時、
  暫存區驗證、回復日誌、外部修改與翻譯校正保存邊界。中斷狀態及翻譯請求採模擬測試。
- 另用獨立 SQLite WAL 資料庫、4 條連線並行重送同一操作，模擬派送端。
  只建立一個工作、成功領取一次，並行暫停後狀態一致。模擬收尾完成後，
  4 次恢復僅派送一次，4 次舊識別碼領取皆未成功。未以 PostgreSQL 實測。
- 在記憶體 SQLite 建立 0045 的既有工作，升至 0046 再回退 0045。
  升級後預設優先級為一般，恢復識別碼為空。回退保留原工作識別碼、品質設定和完成狀態。
- Chromium 使用模擬 API，在 1280 × 840 及 390 × 840 操作提高優先級、暫停、
  恢復及暫停期間取消。實機辨識測試直接呼叫 worker 邏輯，未連正式 Celery broker，
  未以實機翻譯模型執行多語長片中斷測試。

重跑 CUDA 測試前，設定 `NYXIA_PHASE6D_SAMPLES` 為含固定 PCM 的目錄，
`NYXIA_PHASE6D_ENGINE` 為已驗證的引擎資料目錄。兩者使用絕對路徑。
需具備 Windows 字幕 Python、CUDA 執行包及模型。於 `django_backend` 執行以下命令。

```powershell
uv run python -m pytest tests/test_subtitle_job_control.py -k cuda_resume -s
```

## 主要程式入口

- 工作模型與 API 位於 `nassav/subtitle_models.py`、`nassav/subtitle_views.py`，
  排程和發布位於 `nassav/subtitles/service.py`、`staging.py`。
  批次入口為 `nassav/management/commands/subtitle_library.py`。
- 程序控制與保存邊界位於 `nassav/subtitles/` 下的 `engine.py`、`runner.py`、
  `recognition_recovery.py`、`translation.py`、`multilingual.py`。
- 正式面板位於 `vue_frontend/src/components/SubtitlePanel.vue` 和
  `components/subtitles/SubtitleTaskStatus.vue`，狀態顯示沿用 `src/lib/subtitle-progress.js`
  和 `src/lib/subtitles.js`。桌面後端增量清單在 `desktop/scripts/install-insights-backend.mjs`。

## 升級與回退

先停止派送並等現有工作結束，備份資料庫，套用至 `nassav.0046_subtitle_job_control`，
再一併更新 API、worker、Runner 及播放器。回退前先恢復並完成或取消暫停工作，
停止服務後將資料庫回退至 0045，再切回相符版本。此階段未更換模型或快取格式。
