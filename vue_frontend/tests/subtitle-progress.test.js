import assert from 'node:assert/strict'
import { test } from 'node:test'
import { subtitleProgress, subtitleTimingEvidence } from '../src/lib/subtitle-progress.js'

test('auto detection and text correction reflect the actual source instead of assuming Japanese', () => {
  const job = { state: 'running', stage: 'detect_language', source_language: 'auto', mode: 'zh' }
  const detecting = subtitleProgress(job)
  assert.equal(detecting.label, '偵測語言')
  assert.equal(detecting.steps.find((s) => s.current)?.key, 'detect_language')
  const correcting = subtitleProgress({
    ...job,
    stage: 'correct_text',
    quality_report: { detected_language: 'zh' },
  })
  assert.equal(correcting.steps.find((s) => s.current)?.key, 'correct_text')
  assert.ok(!correcting.steps.some((s) => s.key === 'translation'))
  const translating = subtitleProgress({
    ...job,
    source_language: 'en',
    stage: 'translate',
    mode: 'ja',
  })
  assert.equal(translating.steps.find((s) => s.current)?.key, 'translation')
  assert.ok(!translating.steps.some((s) => s.key === 'detect_language'))
})
test('Chinese scripts and original mixed transcript omit translation, retranslation omits detection', () => {
  for (const job of [
    { source_language: 'zh', mode: 'all', languages: ['zh-TW', 'zh-CN'] },
    { source_language: 'mixed', mode: 'source' },
    { source_language: 'en', mode: 'en' },
    { source_language: 'yue', mode: 'yue' },
  ]) {
    const view = subtitleProgress({ ...job, state: 'running', stage: 'transcribe' })
    assert.equal(view.steps.find((s) => s.current)?.key, 'recognition')
    assert.ok(!view.steps.some((s) => s.key === 'translation'))
  }
  const retry = subtitleProgress({
    source_language: 'auto',
    mode: 'en',
    state: 'running',
    operation: 'retranslate',
    stage: 'translate',
  })
  assert.ok(!retry.steps.some((s) => s.key === 'detect_language'))
})

test('ASR preparation, VAD, loading and validation are factual separate stages', () => {
  const labels = {
    asr_assets: '驗證語音模型資產',
    asr_vad: '偵測語音區段',
    asr_loading: '載入語音辨識模型',
    asr_validation: '驗證辨識結果與快取',
  }
  for (const [stage, label] of Object.entries(labels)) {
    const view = subtitleProgress({ state: 'running', stage, progress: null })
    assert.equal(view.label, label)
    assert.equal(view.percent, null)
    assert.equal(view.steps.find((step) => step.current).key, 'recognition')
  }
})

test('audio extraction is mapped and Chinese writing follows translation only for rendered text', () => {
  const job = { state: 'running', source_language: 'en', mode: 'zh', stage: 'extract_audio' }
  assert.equal(subtitleProgress(job).steps.find((s) => s.current)?.key, 'audio')
  const corrected = subtitleProgress({ ...job, stage: 'correct_text' })
  assert.ok(corrected.steps.find((s) => s.key === 'translation').complete)
  for (const mode of ['en', 'source']) {
    assert.ok(!subtitleProgress({ ...job, mode }).steps.some((s) => s.key === 'correct_text'))
  }
})

test('timing evidence distinguishes usable tokens, local text updates and legacy statistics', () => {
  const lines = subtitleTimingEvidence({
    alignment_summary: {
      source_segments: 537,
      token_segments: 534,
      segment_only_segments: 3,
      fallback_reasons: { text_changed: 3 },
    },
  })
  assert.match(lines[0], /534/)
  assert.match(lines[1], /3 個區間因文字更新/)
  assert.match(subtitleTimingEvidence({ unaligned_segments: 537 })[0], /尚未區分原因/)
  assert.deepEqual(subtitleTimingEvidence(null), [])
})

test('GPU resource waiting is indeterminate within recognition', () => {
  const view = subtitleProgress({ state: 'running', stage: 'waiting_gpu', progress: null })
  assert.equal(view.label, '等待可用 GPU 記憶體')
  assert.ok(view.indeterminate)
  assert.equal(view.steps.find((step) => step.current).key, 'recognition')
})

test('pending pauses, paused work, recovery and priority are distinct from generation', () => {
  for (const [job, label] of [
    [{ state: 'queued', stage: 'queued', priority: 'immediate' }, '優先排隊中'],
    [{ state: 'pausing', stage: 'transcribe_ja' }, '正在暫停工作'],
    [{ state: 'paused', stage: 'paused' }, '字幕工作已暫停'],
    [{ state: 'failed', stage: 'interrupted' }, '字幕工作已中斷'],
  ]) {
    const view = subtitleProgress(job)
    assert.equal(view.label, label)
    assert.ok(!view.running && !view.indeterminate && !view.done)
  }
})

test('per-cue review remains part of translation until final validation', () => {
  const job = { state: 'running', mode: 'zh', refine: true }
  const review = subtitleProgress({ ...job, stage: 'refine' })
  assert.equal(review.label, '二次校正')
  assert.equal(review.steps.find((s) => s.current)?.key, 'translation')
  const validating = subtitleProgress({ ...job, stage: 'validating' })
  assert.equal(validating.label, '驗證字幕')
  assert.equal(validating.steps.find((s) => s.current)?.key, 'validating')
  assert.equal(validating.steps.find((s) => s.key === 'done').complete, false)
})

test('cached multilingual output omits detection, audio extraction and ASR', () => {
  const job = {
    state: 'done',
    source_language: 'auto',
    mode: 'zh',
    quality_report: { detected_language: 'zh', asr_cache_hit: true },
  }
  assert.deepEqual(
    subtitleProgress(job).steps.map((step) => step.key),
    ['timing_cache', 'segmentation', 'correct_text', 'timing_validation', 'saving', 'done']
  )
  const silent = subtitleProgress({
    ...job,
    no_speech: true,
    quality_report: { detected_language: 'und' },
  })
  assert.ok(
    !silent.steps.some((step) =>
      ['translation', 'detect_language', 'recognition', 'correct_text'].includes(step.key)
    )
  )
})

test('displays callback stage percent without manufacturing overall progress', () => {
  const view = subtitleProgress({
    state: 'running',
    stage: 'transcribe_ja',
    progress: 30,
    mode: 'all',
  })
  assert.equal(view.percent, 30)
  assert.equal(view.label, '辨識日語')
  assert.ok(view.steps.find((step) => step.key === 'recognition').current)
  assert.ok(!view.steps.find((step) => step.key === 'done').complete)
})
test('unknown or initial zero progress is indeterminate, with no invented timer', () => {
  for (const progress of [null, undefined, 0]) {
    assert.ok(subtitleProgress({ state: 'running', stage: 'audio', progress }).indeterminate)
  }
  assert.equal(
    subtitleProgress({ state: 'queued', stage: 'queued', progress: null }).indeterminate,
    false
  )
})
test('Japanese jobs omit translation and downloads appear at their actual position', () => {
  assert.ok(
    !subtitleProgress({ state: 'running', mode: 'ja', stage: 'transcribe_ja' }).steps.some(
      (step) => step.key === 'translation'
    )
  )
  const view = subtitleProgress({
    state: 'running',
    mode: 'all',
    stage: 'translation_model',
    progress: 40,
  })
  assert.ok(view.steps.find((step) => step.key === 'recognition').complete)
  assert.ok(view.steps.find((step) => step.key === 'download').current)
  assert.ok(!view.steps.find((step) => step.key === 'translation').complete)
})
test('completion, failure and cancellation preserve true job state', () => {
  const done = subtitleProgress({ state: 'done', progress: 3, mode: 'all' })
  assert.equal(done.percent, 100)
  assert.ok(done.steps.every((step) => step.complete))
  for (const state of ['failed', 'cancelled', 'cancelling']) {
    const view = subtitleProgress({ state, progress: null })
    assert.ok(!view.done && !view.running && !view.indeterminate)
    assert.notEqual(view.percent, 100)
  }
  assert.equal(subtitleProgress(null), null)
  assert.equal(subtitleProgress({ state: 'idle' }), null)
})

test('alignment, segmentation and timing validation expose their real callback stages', () => {
  for (const stage of ['alignment', 'segmentation', 'timing_validation']) {
    const view = subtitleProgress({ state: 'running', stage, progress: 50, mode: 'all' })
    assert.equal(view.percent, 50)
    assert.ok(view.steps.find((step) => step.key === stage).current)
    assert.ok(!view.steps.find((step) => step.key === 'done').complete)
  }
})

test('postproduction only shows the stages needed by the task', () => {
  const edit = subtitleProgress({
    state: 'running',
    operation: 'resegment',
    stage: 'segmentation',
    mode: 'all',
  })
  assert.deepEqual(
    edit.steps.map((s) => s.key),
    ['timing_cache', 'segmentation', 'timing_validation', 'saving', 'done']
  )
  const translated = subtitleProgress({
    state: 'running',
    operation: 'retranslate',
    stage: 'translate_zh',
    mode: 'zh',
  })
  assert.ok(!translated.steps.some((s) => ['audio', 'recognition', 'segmentation'].includes(s.key)))
  const restored = subtitleProgress({ state: 'running', operation: 'restore', stage: 'saving' })
  assert.deepEqual(
    restored.steps.map((s) => s.key),
    ['timing_cache', 'saving', 'done']
  )
})

test('bounded timestamp retries remain in recognition with indeterminate progress', () => {
  const view = subtitleProgress({
    state: 'running',
    stage: 'retry_timing',
    progress: null,
    operation: 'generate',
  })
  assert.equal(view.label, '局部重試異常時間戳')
  assert.ok(view.indeterminate)
  assert.ok(view.steps.find((s) => s.key === 'recognition').current)
})
