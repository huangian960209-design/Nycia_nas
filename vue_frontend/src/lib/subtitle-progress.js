import { modeLanguages, requiresTranslation } from './subtitle-presets.js'

// Engine percentages describe the current callback stage, not the whole movie.
export function subtitleTimingEvidence(timing) {
  if (!timing) return []
  const summary = timing.alignment_summary
  if (summary) {
    const lines = [
      `來源時間戳：${summary.token_segments} 個區間有可用細部時間戳，${summary.segment_only_segments} 個區間保留段落時間。`,
    ]
    const changed = summary.fallback_reasons?.text_changed || 0
    const other = Math.max(0, summary.segment_only_segments - changed)
    if (changed)
      lines.push(
        `${changed} 個區間因文字更新而未沿用原 token；${other} 個區間的原生時間證據不足或無法安全匹配，均保留原起止時間。`
      )
    return lines
  }
  return timing.unaligned_segments
    ? [
        `${timing.unaligned_segments} 個來源區間使用段落時間；這筆紀錄尚未區分原因，不能據此判定原生 token 全部缺失。`,
      ]
    : []
}

export function subtitleProgress(job) {
  if (!job || job.state === 'idle') return null
  const stage = job.stage === 'extract_audio' ? 'audio' : job.stage || ''
  const download = /model|runtime|download/.test(stage)
  const labels = {
    starting: '啟動引擎',
    entities: '辨識人名候選',
    queued: '等待背景處理',
    audio: '擷取音訊',
    detect_language: '偵測語言',
    transcribe: '語音辨識',
    correct_text: '文字校正',
    translate: '字幕翻譯',
    refine: '二次校正',
    validating: '驗證字幕',
    transcribe_ja: '辨識日語',
    asr_assets: '驗證語音模型資產',
    asr_vad: '偵測語音區段',
    asr_loading: '載入語音辨識模型',
    asr_validation: '驗證辨識結果與快取',
    rerecognize: '局部重新辨識',
    retry_timing: '局部重試異常時間戳',
    waiting_gpu: '等待可用 GPU 記憶體',
    alignment: '檢查時間軸與辨識快取',
    timing_cache: '讀取辨識時間軸快取',
    saving: '儲存字幕與版本',
    segmentation: '智慧字幕分段',
    timing_validation: '時間軸品質檢查',
    translate_en: '翻譯英文',
    translate_ja: '翻譯日文',
    translate_zh_cn: '翻譯簡中',
    translate_zh: '翻譯繁中',
    translate_zh_tw: '翻譯繁中',
    done: '字幕處理完成',
  }
  const stateLabels = {
    queued: job.priority === 'immediate' ? '優先排隊中' : labels.queued,
    pausing: '正在暫停工作',
    paused: '字幕工作已暫停',
    failed: stage === 'interrupted' ? '字幕工作已中斷' : '字幕處理失敗',
    cancelled: '工作已取消',
    cancelling: '正在取消工作',
  }
  const done = job.state === 'done'
  const running = job.state === 'running'
  const source = job.quality_report?.detected_language || job.source_language || 'ja'
  const languages = job.languages?.length ? job.languages : modeLanguages(job.mode)
  // Review alternates with drafting for each cue, not after the entire track.
  const translating = stage === 'translate' || stage.startsWith('translate_') || stage === 'refine'
  const detection = ['auto', 'mixed'].includes(job.source_language) || stage === 'detect_language'
  const multilingual =
    (job.source_language && job.source_language !== 'ja') ||
    ['sensevoice', 'paraformer'].includes(job.quality) ||
    languages.some((language) => ['source', 'zh-CN', 'yue'].includes(language)) ||
    Object.keys(job.glossary || {}).length > 0 ||
    job.quality_report?.asr_cache_hit != null
  const correction =
    stage === 'correct_text' ||
    (multilingual &&
      languages.some(
        (language) =>
          language.startsWith('zh-') ||
          (!['source', 'yue'].includes(language) && Object.keys(job.glossary || {}).length > 0)
      ))
  const conversionSteps = [
    ...(stage === 'translation_model' ? [{ key: 'download', label: '翻譯模型' }] : []),
    ...(translating || requiresTranslation(source, languages)
      ? [{ key: 'translation', label: job.operation === 'retranslate' ? '重新翻譯' : '字幕翻譯' }]
      : []),
    ...(correction ? [{ key: 'correct_text', label: '文字校正' }] : []),
  ]
  const percent = done
    ? 100
    : Number.isFinite(job.progress)
      ? Math.max(0, Math.min(100, job.progress))
      : null
  const current = done
    ? 'done'
    : download
      ? 'download'
      : ['audio', 'detect_language', 'correct_text', 'validating'].includes(stage)
        ? stage
        : [
              'transcribe',
              'transcribe_ja',
              'rerecognize',
              'retry_timing',
              'waiting_gpu',
              'asr_assets',
              'asr_vad',
              'asr_loading',
              'asr_validation',
            ].includes(stage)
          ? 'recognition'
          : [
                'entities',
                'timing_cache',
                'alignment',
                'segmentation',
                'timing_validation',
                'saving',
              ].includes(stage)
            ? stage
            : translating
              ? 'translation'
              : ''
  const operation = job.operation || 'generate'
  const cacheStep = { key: 'timing_cache', label: '讀取快取' }
  const validation = { key: 'timing_validation', label: '驗證' }
  const save = { key: 'saving', label: '儲存版本' }
  const doneStep = { key: 'done', label: '完成' }
  const recordingSteps = [
    ...(download && stage !== 'translation_model' ? [{ key: 'download', label: '模型準備' }] : []),
    { key: 'audio', label: '擷取音訊' },
    ...(detection ? [{ key: 'detect_language', label: '偵測語言' }] : []),
    { key: 'recognition', label: '語音辨識' },
  ]
  let steps = [
    ...(multilingual || stage === 'timing_cache' ? [cacheStep] : []),
    ...(job.quality_report?.asr_cache_hit ? [] : recordingSteps),
    ...(multilingual ? [] : [{ key: 'alignment', label: '時間軸對齊' }]),
    ...(job.segmentation?.enabled === false ? [] : [{ key: 'segmentation', label: '智慧分段' }]),
    ...conversionSteps,
    { key: 'timing_validation', label: '時間軸檢查' },
    ...(multilingual || stage === 'saving' ? [save] : []),
    doneStep,
  ]
  if (operation === 'entities') steps = [{ key: 'entities', label: '人名候選' }, save, doneStep]
  else if (['punctuate', 'reflow'].includes(operation))
    steps = [cacheStep, validation, save, doneStep]
  else if (['resegment', 'segment_only'].includes(operation))
    steps = [cacheStep, { key: 'segmentation', label: '智慧分段' }, validation, save, doneStep]
  else if (operation === 'restore') steps = [cacheStep, save, doneStep]
  else if (['realign', 'optimize'].includes(operation))
    steps = [
      cacheStep,
      { key: 'alignment', label: '時間軸對齊' },
      ...(operation === 'optimize' ? [{ key: 'segmentation', label: '智慧分段' }] : []),
      validation,
      save,
      doneStep,
    ]
  else if (operation === 'retranslate')
    steps = [cacheStep, ...conversionSteps, validation, ...(multilingual ? [save] : []), doneStep]
  else if (job.no_speech) steps = steps.filter((step) => ['audio', 'done'].includes(step.key))
  if (stage === 'validating') steps.splice(-1, 0, { key: 'validating', label: labels.validating })
  const index = steps.findIndex((step) => step.key === current)
  return {
    label:
      stateLabels[job.state] ||
      (download
        ? '下載／準備模型'
        : job.refine && translating && stage !== 'refine'
          ? '字幕翻譯與二次校正'
          : labels[stage]) ||
      (job.state === 'queued' ? '等待背景處理' : '正在處理字幕'),
    percent,
    indeterminate: running && (percent === null || percent === 0),
    running,
    done,
    steps: steps.map((step, position) => ({
      ...step,
      current: position === index && !done,
      complete: done || (index >= 0 && position < index),
    })),
  }
}
