<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import CustomSelect from './CustomSelect.vue'
import { setSubtitleEntities } from '../lib/subtitle-entities.js'
import { subtitleEntityRequest } from '../lib/subtitles.js'
import ConfirmDialog from './ConfirmDialog.vue'
import SubtitleCarouselSelector from './SubtitleCarouselSelector.vue'
import SubtitleTaskStatus from './subtitles/SubtitleTaskStatus.vue'
import SubtitleDialog from './subtitles/SubtitleDialog.vue'
import SubtitleIcon from './subtitles/SubtitleIcon.vue'
import SubtitleCharacterDictionary from './subtitles/SubtitleCharacterDictionary.vue'
import {
  languagePreset,
  modeLanguages,
  outputMode,
  parseSubtitleGlossary,
  recognizers,
  requiresTranslation,
  sourceOptions,
  subtitlePresets,
  supportsLegacyTranslation,
  supportsRepair,
} from '../lib/subtitle-presets.js'
import { clearSubtitleControl, publishSubtitleControl } from '../lib/subtitle-controls-bridge.js'
import {
  activeSubtitleJob,
  installSubtitleTracks,
  releaseSubtitleRendering,
  selectSubtitle,
  subtitleLanguages,
  subtitleRequest,
  subtitleModelRequest,
} from '../lib/subtitles.js'

const props = defineProps({
  target: { type: String, required: true },
  video: { type: Object, required: true },
  controlsOnly: { type: Boolean, default: false },
  headless: { type: Boolean, default: false },
  horizontalTracks: { type: Boolean, default: false },
})
const entityBook = ref({ revision: 0, characters: [], excluded: [] })
const savedEntityBook = ref({ revision: 0, characters: [], excluded: [] })
const confirmDiscardEntities = ref(false)
const pendingVersionDelete = ref(null)
async function deleteVersion() {
  const payload = pendingVersionDelete.value
  pendingVersionDelete.value = null
  if (payload) await act('POST', payload)
}
const entityMode = ref('off')
const entityError = ref('')
const entityDirty = ref(false)
const entityBusy = ref(false)
function updateEntityBook(book) {
  entityBook.value = book
  entityDirty.value = true
}
async function refreshEntities() {
  const epoch = generation
  try {
    const data = await subtitleEntityRequest(props.target, 'GET', undefined, controller?.signal)
    if (epoch !== generation || stopped || entityDirty.value || entityBusy.value) return
    entityBook.value = data
    savedEntityBook.value = JSON.parse(JSON.stringify(data))
    syncEntities()
  } catch (failure) {
    if (failure.name !== 'AbortError') entityError.value = failure.message
  }
}
function syncEntities() {
  setSubtitleEntities(props.video, {
    mode: entityMode.value,
    characters: savedEntityBook.value.characters,
  })
  try {
    localStorage.setItem('nassav-subtitle-entity-mode', entityMode.value)
  } catch {
    /* preference storage may be disabled */
  }
}
function changeEntityMode(value) {
  entityMode.value = value
  syncEntities()
}
function requestDictionaryClose(show) {
  if (show) {
    dictionaryOpen.value = true
    return
  }
  if (entityBusy.value) return
  if (entityDirty.value) confirmDiscardEntities.value = true
  else dictionaryOpen.value = false
}
function discardEntityDraft() {
  entityBook.value = JSON.parse(JSON.stringify(savedEntityBook.value))
  entityDirty.value = false
  entityError.value = ''
  confirmDiscardEntities.value = false
  dictionaryOpen.value = false
}
async function saveEntities() {
  if (entityBusy.value || busy.value || active.value) return
  const epoch = generation
  const snapshot = JSON.parse(JSON.stringify(entityBook.value))
  entityBusy.value = true
  try {
    const data = await subtitleEntityRequest(props.target, 'PUT', snapshot, controller?.signal)
    if (stopped || epoch !== generation) return
    entityBook.value = data
    savedEntityBook.value = JSON.parse(JSON.stringify(data))
    entityDirty.value = false
    entityError.value = ''
    syncEntities()
  } catch (failure) {
    if (!stopped && epoch === generation && failure.name !== 'AbortError')
      entityError.value = failure.message
  } finally {
    if (epoch === generation) entityBusy.value = false
  }
}
const tracks = ref([])
const job = ref(null)
const engineReady = ref(false)
const selected = ref('')
const sourceLanguage = ref('auto')
const outputLanguages = ref(['zh-TW'])
const multipleOutputs = ref(false)
const outputChoice = computed({
  get: () => (multipleOutputs.value ? 'multiple' : outputLanguages.value[0]),
  set: (value) => {
    multipleOutputs.value = value === 'multiple'
    if (!multipleOutputs.value) outputLanguages.value = [value]
  },
})
const quality = ref('auto')
const translation = ref('hy-mt3')
const contextEnabled = ref(true)
const hyReady = ref(false)
const hyLargeReady = ref(false)
const refine = ref(false)
const rerecognize = ref(false)
const glossaryText = ref('')
const glossary = computed(() => parseSubtitleGlossary(glossaryText.value))
const tab = ref('generate')
const initialTab = ref(false)
const chosenLanguages = ref([])
const management = ref({})
const confirmRegenerate = ref(false)
const panelTabs = [
  { key: 'manage', label: '字幕管理' },
  { key: 'generate', label: 'AI 生成' },
  { key: 'advanced', label: '進階設定' },
]

const importOpen = ref(false)
const dictionaryOpen = ref(false)
const formattingOpen = ref(false)
const formatting = ref('punctuate')
const pendingFormatting = ref(null)
const advancedOpen = ref('')
const importCandidate = ref(null)
const confirmedCount = computed(() => entityBook.value.characters.filter((c) => c.confirmed).length)
const recognitionOptions = computed(() =>
  recognizers.filter((item) => !item.sources || item.sources.includes(sourceLanguage.value))
)
const needsTranslation = computed(() =>
  requiresTranslation(sourceLanguage.value, outputLanguages.value)
)
const canRepair = computed(() => supportsRepair(sourceLanguage.value, quality.value))
const canReview = computed(() => needsTranslation.value && translation.value !== 'local')
const retranslateDisabled = computed(() => {
  const source = management.value.source_language || 'ja'
  const original = management.value.source_track || 'ja'
  return (
    chosenLanguages.value.includes(original) ||
    chosenLanguages.value.includes('source') ||
    (chosenLanguages.value.length === 1 && chosenLanguages.value[0] === source)
  )
})
const localAllowed = computed(() =>
  supportsLegacyTranslation(sourceLanguage.value, outputLanguages.value)
)
function installed(model) {
  return model === 'local' || (model === 'hy-mt3' ? hyReady.value : hyLargeReady.value)
}
const translationOptions = computed(() => {
  if (!needsTranslation.value) return [{ value: translation.value, label: '免翻譯 · 保留原文' }]
  const local = sourceLanguage.value === 'en' ? 'OPUS-MT' : 'FuguMT + OPUS-MT'
  return [
    ...(localAllowed.value ? [{ value: 'local', label: '低資源 · ' + local }] : []),
    { value: 'hy-mt3', label: '本機直譯 · Hy-MT3 1.8B' },
    { value: 'hy-mt3-7b', label: '本機直譯 · Hy-MT3 7B' },
  ].map((item) => ({
    ...item,
    label: item.label + (installed(item.value) ? '' : '（待準備）'),
    disabled: !installed(item.value),
  }))
})
const translationUnavailable = computed(
  () => needsTranslation.value && sourceLanguage.value !== 'auto' && !installed(translation.value)
)
const qualityOptions = computed(() =>
  Object.entries({ fast: '快速', balanced: '平衡', high: '高品質', extreme: '極致品質' }).map(
    ([value, label]) => {
      const choice = languagePreset(value, sourceLanguage.value, outputLanguages.value)
      return {
        value,
        label,
        disabled:
          needsTranslation.value &&
          sourceLanguage.value !== 'auto' &&
          !installed(choice.translation),
      }
    }
  )
)
const workflowHint = computed(() => {
  if (sourceLanguage.value === 'auto')
    return '系統會偵測多個語音區段，依語言選擇處理方式。同語言的字幕會略過翻譯。'
  if (sourceLanguage.value === 'mixed') return '逐段辨識語言，保留各段原文與時間軸。'
  if (sourceLanguage.value === 'yue')
    return '選擇「粵語原文」保留口語用法，選擇繁體或簡體中文則譯成書面中文。'
  if (!needsTranslation.value)
    return sourceLanguage.value === 'zh' &&
      outputLanguages.value.some((lang) => lang.startsWith('zh-'))
      ? '只校正文字、標點及繁簡字形，略過 AI 翻譯。'
      : '只辨識原文並保留時間軸，略過 AI 翻譯。'
  if (
    translation.value === 'local' &&
    sourceLanguage.value === 'ja' &&
    outputLanguages.value.includes('zh-TW')
  )
    return '低資源模型會經英文轉譯為繁中。選用 Hy-MT3 可直接翻譯。'
  return '在本機直接翻譯不同語言的字幕，保留原始時間軸。'
})
const tools = [
  {
    operation: 'resegment',
    title: '智慧重新斷句',
    help: '依語音切點改善字幕分段',
    action: '重新斷句',
    icon: 'segment',
  },
  {
    operation: 'realign',
    title: '時間軸校準',
    help: '依既有時間戳修復對齊',
    action: '校準時間軸',
    icon: 'clock',
  },
  {
    operation: 'format',
    title: '標點與排版',
    help: '清理標點或最佳化換行',
    action: '選擇最佳化',
    icon: 'format',
  },
  {
    operation: 'entities',
    title: '人名辨識',
    help: '建立待確認的人物候選',
    action: '辨識人名',
    icon: 'people',
  },
]
function toolReason(operation) {
  if (operation === 'realign' && !management.value.realign_ready)
    return management.value.alignment_notice || '目前引擎不支援獨立對齊'
  if (operation === 'resegment' && !management.value.cache_ready)
    return management.value.cache_notice || '缺少辨識時間戳快取'
  return ''
}
function runTool(operation) {
  if (operation === 'format') formattingOpen.value = true
  else if (operation === 'entities') void act('POST', { operation: 'entities', mode: 'ja' })
  else void postprocess(operation)
}
function toggleAllTracks() {
  chosenLanguages.value = tracks.value.every((t) => chosenLanguages.value.includes(t.language))
    ? []
    : tracks.value.map((t) => t.language)
}
function chooseImport(file) {
  importCandidate.value = file || null
}
async function submitImport() {
  if (!importCandidate.value || active.value || busy.value) return
  const ok = await importFile({ target: { files: [importCandidate.value], value: '' } })
  if (ok) {
    importOpen.value = false
    importCandidate.value = null
  }
}
function openAdvanced(key) {
  tab.value = 'advanced'
  advancedOpen.value = key
}
async function runFormatting() {
  if (postDisabled.value || pendingFormatting.value) return
  formattingOpen.value = false
  const languages = [...chosenLanguages.value]
  const epoch = generation
  const both = formatting.value === 'both'
  const ok = await postprocess(both ? 'punctuate' : formatting.value)
  if (
    both &&
    ok &&
    generation === epoch &&
    job.value?.operation === 'punctuate' &&
    job.value.attempt
  ) {
    pendingFormatting.value = { attempt: job.value.attempt, languages, epoch }
  }
}

const outputOptions = computed(() =>
  subtitleLanguages.filter(
    ({ value }) => value !== 'und' && (value !== 'yue' || sourceLanguage.value === 'yue')
  )
)
const outputChoices = computed(() => [
  ...outputOptions.value,
  {
    value: 'multiple',
    label: multipleOutputs.value
      ? '多選 · ' + outputLanguages.value.length + ' 種語言'
      : '多選輸出語言',
  },
])
const postDisabled = computed(
  () =>
    !engineReady.value ||
    active.value ||
    busy.value ||
    !chosenLanguages.value.length ||
    tracks.value.some((t) => chosenLanguages.value.includes(t.language) && t.protected)
)
function changeTab(event, key) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const current = panelTabs.findIndex((t) => t.key === key)
  const index =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? 2
        : (current + (event.key === 'ArrowRight' ? 1 : 2)) % 3
  tab.value = panelTabs[index].key
  event.currentTarget.parentElement.querySelectorAll('[role=tab]')[index]?.focus()
}
function generationBody(operation = 'generate', languages = outputLanguages.value) {
  const translating = requiresTranslation(sourceLanguage.value, languages)
  const model =
    translation.value === 'local' &&
    translating &&
    !supportsLegacyTranslation(sourceLanguage.value, languages)
      ? 'hy-mt3'
      : translation.value
  return {
    operation,
    mode: outputMode(languages),
    languages: [...languages],
    source_language: sourceLanguage.value,
    glossary: glossary.value.terms,
    quality: quality.value,
    translation: translating ? model : 'local',
    context: translating && model !== 'local' && contextEnabled.value,
    refine: translating && model !== 'local' && refine.value,
    rerecognize: canRepair.value && rerecognize.value,
    segmentation: segmentation.value,
  }
}
function generateSubtitles() {
  if (!outputLanguages.value.length || glossary.value.error || translationUnavailable.value)
    return false
  return act('POST', generationBody())
}
function postprocess(operation) {
  confirmRegenerate.value = false
  const languages = [...chosenLanguages.value]
  const mode = outputMode(languages)
  const body =
    operation === 'regenerate' || operation === 'retranslate'
      ? generationBody(operation, languages)
      : { operation, mode, languages, segmentation: segmentation.value }
  if (operation === 'retranslate') {
    const settings = management.value.translation_settings || {}
    body.source_language = settings.source_language || management.value.source_language || 'ja'
    body.rerecognize = false
    body.quality = settings.quality || 'auto'
    body.glossary = settings.glossary || body.glossary
    const translating = requiresTranslation(body.source_language, languages)
    body.translation = translating ? settings.translation || body.translation : 'local'
    if (
      translating &&
      body.translation === 'local' &&
      !supportsLegacyTranslation(body.source_language, languages)
    )
      body.translation = hyLargeReady.value && !hyReady.value ? 'hy-mt3-7b' : 'hy-mt3'
    body.context = body.translation !== 'local' && (settings.context ?? contextEnabled.value)
    body.refine = body.translation !== 'local' && (settings.refine ?? refine.value)
  }
  return act('POST', body)
}
function restoreLast() {
  return act('POST', {
    operation: 'restore',
    languages: management.value.restore_languages,
    mode: outputMode(management.value.restore_languages),
  })
}
function retryJob() {
  return act('POST', { ...job.value })
}
function controlJob(operation) {
  if (!job.value?.attempt) return false
  return act('POST', { operation, attempt: job.value.attempt })
}

const segmentation = ref({
  enabled: true,
  line_chars: 18,
  max_lines: 2,
  max_seconds: 4.5,
  min_seconds: 0.8,
  chars_per_second: 9,
  pause_ms: 300,
  target_chars: 16,
  max_chars: 32,
})
const segmentationFields = [
  { key: 'target_chars', label: '單段目標字數', min: 8, max: 32, step: 1 },
  { key: 'max_chars', label: '單段字數上限目標', min: 16, max: 120, step: 1 },
  { key: 'line_chars', label: '每行目標字數', min: 8, max: 60, step: 1 },
  { key: 'max_lines', label: '最大行數目標', min: 1, max: 3, step: 1 },
  { key: 'max_seconds', label: '最長顯示秒數', min: 1, max: 20, step: 0.1 },
  { key: 'min_seconds', label: '最短顯示秒數', min: 0.1, max: 3, step: 0.1 },
  { key: 'chars_per_second', label: '目標字數／秒', min: 3, max: 30, step: 0.5 },
  { key: 'pause_ms', label: '停頓門檻（毫秒）', min: 100, max: 2000, step: 50 },
]
const preset = ref('custom')
const models = ref([])
const modelResources = ref(null)
const modelPanelOpen = ref(false)
const modelBusy = ref(false)
let modelTimer
const importLanguage = ref('zh-TW')
const busy = ref(false)
const error = ref('')
const input = ref(null)
let timer
let generation = 0
let latestRefresh = 0
let controller
let stopped = false
// Paused jobs stop advancing but keep their settings and the right to resume.
const active = computed(() => activeSubtitleJob(job.value) || job.value?.state === 'paused')

const options = computed(() => [
  { value: '', label: '關閉字幕' },
  ...tracks.value.map((track) => ({ value: track.language, label: track.label })),
])
const buttonClass =
  'rounded-lg border border-white/10 bg-bg-primary px-3 py-2 text-sm text-text-primary transition-colors duration-200 hover:bg-accent-primary/15 disabled:opacity-50'

watch(
  [pendingFormatting, job, busy],
  () => {
    const pending = pendingFormatting.value
    if (!pending || busy.value) return
    if (
      pending.epoch !== generation ||
      job.value?.attempt !== pending.attempt ||
      ['failed', 'cancelled', 'cancelling'].includes(job.value?.state)
    ) {
      pendingFormatting.value = null
      return
    }
    if (job.value?.state === 'done') {
      pendingFormatting.value = null
      void act('POST', {
        operation: 'reflow',
        mode: outputMode(pending.languages),
        languages: pending.languages,
        segmentation: segmentation.value,
      })
    }
  },
  { flush: 'post' }
)

function showTrack() {
  selectSubtitle(props.video, selected.value)
}

function publishControl() {
  publishSubtitleControl(props.video, {
    options: options.value,
    selected: selected.value,
    select(value) {
      selected.value = value
      showTrack()
    },
  })
}

watch(
  () => [props.video, options.value, selected.value],
  ([video], previous) => {
    const prevVideo = previous?.[0]
    if (prevVideo && prevVideo !== video) {
      clearSubtitleControl(prevVideo)
    }
    publishControl()
  },
  { immediate: true }
)

function applyPreset() {
  if (!subtitlePresets[preset.value]) return
  const value = languagePreset(preset.value, sourceLanguage.value, outputLanguages.value)
  quality.value = value.quality
  translation.value = value.translation
  contextEnabled.value = value.context
  refine.value = value.refine
  rerecognize.value = value.rerecognize
}

watch([sourceLanguage, outputLanguages, quality, translation, hyReady, hyLargeReady], () => {
  if (sourceLanguage.value !== 'yue' && outputLanguages.value.includes('yue')) {
    outputLanguages.value = outputLanguages.value.filter((lang) => lang !== 'yue')
    if (!outputLanguages.value.length) outputLanguages.value = ['zh-TW']
  }
  if (!recognitionOptions.value.some((item) => item.value === quality.value)) quality.value = 'auto'
  if (!canRepair.value) rerecognize.value = false
  if (!needsTranslation.value) return
  if (
    !translationOptions.value.some((item) => item.value === translation.value && !item.disabled)
  ) {
    translation.value = translationOptions.value.find((item) => !item.disabled)?.value || 'hy-mt3'
  }
})

function customModel() {
  preset.value = 'custom'
  if (translation.value === 'local') refine.value = false
}

function setContext(event) {
  contextEnabled.value = event.target.checked
  customModel()
}

function setRefine(event) {
  refine.value = event.target.checked
  customModel()
}

async function refreshModels() {
  clearTimeout(modelTimer)
  try {
    const data = await subtitleModelRequest('GET', undefined, controller?.signal)
    if (stopped) return
    models.value = data.models
    modelResources.value = data
    hyReady.value = data.models.some((item) => item.id === 'hy-mt3' && item.installed)
    hyLargeReady.value = data.models.some((item) => item.id === 'hy-mt3-7b' && item.installed)
  } catch (failure) {
    if (failure.name !== 'AbortError' && !stopped) error.value = failure.message
  }
  if (!stopped && modelPanelOpen.value) modelTimer = setTimeout(refreshModels, 3000)
}

async function prepareModel(item, cancel = false) {
  modelBusy.value = true
  try {
    await subtitleModelRequest(cancel ? 'DELETE' : 'POST', { model: item.id }, controller?.signal)
    await refreshModels()
  } catch (failure) {
    if (failure.name !== 'AbortError' && !stopped) error.value = failure.message
  } finally {
    modelBusy.value = false
  }
}

function toggleModels(event) {
  modelPanelOpen.value = event.target.open
  if (event.target.open) void refreshModels()
  else clearTimeout(modelTimer)
}

function gib(bytes) {
  return Number.isFinite(bytes) ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : '—'
}
const modelStateLabels = {
  queued: '等待準備',
  running: '準備中',
  cancelling: '取消中',
  cancelled: '已取消',
  done: '準備完成',
  failed: '準備失敗',
}

async function refresh(epoch = generation) {
  clearTimeout(timer)
  const request = ++latestRefresh
  try {
    const data = await subtitleRequest(
      props.target,
      'GET',
      undefined,
      controller?.signal,
      props.controlsOnly
    )
    if (stopped || epoch !== generation || request !== latestRefresh) return
    job.value = data.job
    void refreshEntities()
    management.value = data.management || {}
    if (!initialTab.value) {
      const config =
        data.job &&
        ['generate', 'regenerate', 'retranslate'].includes(data.job.operation || 'generate')
          ? data.job
          : management.value.translation_settings
      if (config) {
        sourceLanguage.value = config.source_language || management.value.source_language || 'ja'
        quality.value = config.quality || 'auto'
        translation.value = config.translation || 'local'
        contextEnabled.value = Boolean(config.context)
        refine.value = Boolean(config.refine)
        rerecognize.value = Boolean(config.rerecognize)
        glossaryText.value = Object.entries(config.glossary || {})
          .map(([key, value]) => key + '=' + value)
          .join('\n')
        if (config.segmentation)
          segmentation.value = { ...segmentation.value, ...config.segmentation }
        outputLanguages.value = config.languages?.length
          ? [...config.languages]
          : modeLanguages(config.mode)
        multipleOutputs.value = outputLanguages.value.length > 1
        preset.value =
          Object.keys(subtitlePresets).find((key) => {
            const value = languagePreset(key, sourceLanguage.value, outputLanguages.value)
            return (
              value.quality === quality.value &&
              value.translation === translation.value &&
              value.refine === refine.value &&
              value.rerecognize === rerecognize.value &&
              value.context === contextEnabled.value
            )
          }) || 'custom'
      }
      tab.value = data.tracks.length ? 'manage' : 'generate'
      chosenLanguages.value = data.tracks.filter((t) => !t.protected).map((t) => t.language)
      initialTab.value = true
    } else
      chosenLanguages.value = chosenLanguages.value.filter((lang) =>
        data.tracks.some((t) => t.language === lang)
      )
    engineReady.value = data.engine_ready
    hyReady.value = data.hy_mt3_ready === true
    hyLargeReady.value = data.hy_mt3_7b_ready === true
    if (JSON.stringify(tracks.value) !== JSON.stringify(data.tracks)) {
      tracks.value = data.tracks
      if (!tracks.value.some((track) => track.language === selected.value)) selected.value = ''
      installSubtitleTracks(props.video, props.target, tracks.value, selected.value)
    }
    error.value = ''
  } catch (failure) {
    if (
      stopped ||
      epoch !== generation ||
      request !== latestRefresh ||
      failure.name === 'AbortError'
    )
      return
    error.value = failure.message
  }
  if (!stopped && epoch === generation) timer = setTimeout(() => void refresh(epoch), 3000)
}

async function act(method, body) {
  const control =
    method === 'POST' && ['pause', 'resume', 'cancel', 'prioritize'].includes(body.operation)
  if (busy.value || (active.value && !control)) return false
  if (control && (!body.attempt || body.attempt !== job.value?.attempt)) return false
  busy.value = true
  const epoch = generation
  try {
    const accepted = await subtitleRequest(props.target, method, body, controller?.signal)
    if (stopped || epoch !== generation) return
    if (method === 'POST' && accepted?.attempt && accepted.state) {
      const pending = pendingFormatting.value
      if (control && body.operation === 'cancel') pendingFormatting.value = null
      if (
        control &&
        body.operation === 'resume' &&
        pending?.attempt === body.attempt &&
        accepted.operation === 'punctuate'
      )
        pending.attempt = accepted.attempt
      job.value = accepted
    }
    await refresh(epoch)
    return true
  } catch (failure) {
    if (control && !stopped && epoch === generation && failure.name !== 'AbortError')
      await refresh(epoch)
    if (!stopped && epoch === generation && failure.name !== 'AbortError')
      error.value = failure.message
    return false
  } finally {
    if (epoch === generation) busy.value = false
  }
}

async function importFile(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file) return
  if (file.size > 32 * 1024 * 1024) {
    error.value = '字幕檔不可超過 32 MB'
    return
  }
  const body = new FormData()
  body.set('language', importLanguage.value)
  body.set('file', file)
  return act('PUT', body)
}

watch(
  () => [props.target, props.video],
  () => {
    controller?.abort()
    controller = new AbortController()
    generation += 1
    tracks.value = []
    sourceLanguage.value = 'auto'
    outputChoice.value = 'zh-TW'
    quality.value = 'auto'
    translation.value = 'hy-mt3'
    contextEnabled.value = true
    refine.value = false
    rerecognize.value = false
    glossaryText.value = ''
    preset.value = 'custom'
    initialTab.value = false
    importOpen.value = false
    dictionaryOpen.value = false
    formattingOpen.value = false
    importCandidate.value = null
    advancedOpen.value = ''
    pendingFormatting.value = null
    entityBook.value = { revision: 0, characters: [], excluded: [] }
    savedEntityBook.value = { revision: 0, characters: [], excluded: [] }
    confirmDiscardEntities.value = false
    entityDirty.value = false
    entityBusy.value = false
    entityError.value = ''
    try {
      entityMode.value = localStorage.getItem('nassav-subtitle-entity-mode') || 'off'
    } catch {
      entityMode.value = 'off'
    }
    syncEntities()
    chosenLanguages.value = []
    management.value = {}
    job.value = null
    selected.value = ''
    busy.value = false
    engineReady.value = false
    installSubtitleTracks(props.video, props.target, [])
    void refresh()
  },
  { immediate: true }
)
onBeforeUnmount(() => {
  clearSubtitleControl(props.video)
  releaseSubtitleRendering(props.video)
  stopped = true
  controller?.abort()
  clearTimeout(timer)
  clearTimeout(modelTimer)
  for (const node of props.video.querySelectorAll('track[data-nassav-subtitle]')) node.remove()
})
</script>

<template>
  <template v-if="headless" />
  <div v-else-if="controlsOnly" class="flex flex-col gap-2" aria-label="劇院字幕">
    <div class="flex min-w-0 flex-col gap-2 text-sm">
      <span>字幕</span>
      <SubtitleCarouselSelector v-model="selected" :options="options" @change="showTrack" />
    </div>
  </div>
  <details v-else class="subtitle-panel">
    <summary class="subtitle-summary">
      字幕 <span>{{ tracks.length }} 種語言</span>
    </summary>
    <div class="subtitle-body">
      <div class="subtitle-navigation" role="tablist" aria-label="字幕功能">
        <button
          v-for="item in panelTabs"
          :id="`subtitle-tab-${item.key}`"
          :key="item.key"
          type="button"
          role="tab"
          :aria-selected="tab === item.key"
          :aria-controls="`subtitle-view-${item.key}`"
          :tabindex="tab === item.key ? 0 : -1"
          @click="tab = item.key"
          @keydown="changeTab($event, item.key)"
        >
          <SubtitleIcon :name="item.key" />{{ item.label }}
        </button>
      </div>
      <div class="subtitle-workspace">
        <main class="subtitle-main">
          <section
            v-show="tab === 'manage'"
            id="subtitle-view-manage"
            role="tabpanel"
            aria-labelledby="subtitle-tab-manage"
            class="subtitle-section"
          >
            <div class="subtitle-display">
              <div>
                <h3>字幕顯示</h3>
                <p>播放器目前使用的字幕</p>
              </div>
              <CustomSelect
                v-model="selected"
                size="sm"
                :options="options"
                aria-label="顯示語言"
                @change="showTrack"
              />
            </div>
            <div class="subtitle-section-heading">
              <h3>已有字幕</h3>
              <span>{{ tracks.length }} 種語言</span>
              <button
                v-if="tracks.length"
                type="button"
                :class="buttonClass"
                :disabled="active || busy"
                @click="toggleAllTracks"
              >
                {{
                  tracks.every((t) => chosenLanguages.includes(t.language)) ? '取消全選' : '全選'
                }}
              </button>
            </div>
            <div v-if="!tracks.length" class="subtitle-empty">
              <p>尚無字幕</p>
              <p class="subtitle-help">生成本機字幕，或匯入已有的 UTF-8 SRT。</p>
              <div class="subtitle-actions">
                <button type="button" :class="buttonClass" @click="tab = 'generate'">
                  生成字幕</button
                ><button
                  type="button"
                  :class="buttonClass"
                  :disabled="active || busy"
                  @click="importOpen = true"
                >
                  匯入 SRT
                </button>
              </div>
            </div>
            <div v-else class="subtitle-track-list">
              <label
                v-for="track in tracks"
                :key="track.language"
                class="subtitle-track"
                :class="{ 'is-playing': selected === track.language }"
              >
                <input
                  v-model="chosenLanguages"
                  type="checkbox"
                  :value="track.language"
                  :disabled="active || busy"
                />
                <strong>{{ track.label }}</strong
                ><span class="subtitle-help"
                  >{{ track.source || '來源待確認' }} · {{ track.file_status || '可讀取'
                  }}<span v-if="track.protected"> · 版本不一致，請修復版本紀錄</span></span
                >
                <span v-if="selected === track.language" class="subtitle-playing">播放中</span>
              </label>
            </div>
            <template v-if="tracks.length">
              <details class="subtitle-help">
                <summary>字幕版本紀錄</summary>
                <div v-for="(revisions, language) in management.versions || {}" :key="language">
                  <strong>{{ language }}</strong>
                  <div
                    v-for="revision in revisions"
                    :key="revision.revision"
                    class="flex items-center gap-3 py-2"
                  >
                    <span
                      >V{{ revision.revision }} · {{ revision.operation }} ·
                      {{ revision.origin }}</span
                    >
                    <span v-if="revision.revision === revisions.at(-1).revision">目前版本</span>
                    <button
                      v-else
                      class="subtitle-version-action subtitle-version-restore"
                      title="恢復此版本"
                      aria-label="恢復此版本"
                      :disabled="active || busy"
                      @click="
                        act('POST', {
                          operation: 'restore_revision',
                          language,
                          revision: revision.revision,
                          expected_revision: revisions.at(-1).revision,
                        })
                      "
                    >
                      <SubtitleIcon name="restore" />
                    </button>
                    <button
                      v-if="revision.revision !== revisions.at(-1).revision"
                      class="subtitle-version-action subtitle-version-delete"
                      title="刪除此版本"
                      aria-label="刪除此版本"
                      :disabled="active || busy"
                      @click="
                        pendingVersionDelete = {
                          operation: 'delete_revision',
                          language,
                          revision: revision.revision,
                          expected_revision: revisions.at(-1).revision,
                        }
                      "
                    >
                      <SubtitleIcon name="trash" />
                    </button>
                  </div>
                </div>
              </details>
              <button
                type="button"
                class="subtitle-button"
                :disabled="active || busy"
                @click="act('POST', { operation: 'repair_versions' })"
              >
                修復版本紀錄（先備份）
              </button>
              <div class="subtitle-section-heading">
                <h3>字幕最佳化</h3>
                <span>已選取 {{ chosenLanguages.length }} 種語言</span>
              </div>
              <div class="subtitle-tools">
                <button
                  v-for="tool in tools"
                  :key="tool.operation"
                  type="button"
                  class="subtitle-tool"
                  :disabled="postDisabled || !!toolReason(tool.operation)"
                  :aria-label="
                    tool.title +
                    (toolReason(tool.operation) ? '：' + toolReason(tool.operation) : '')
                  "
                  @click="runTool(tool.operation)"
                >
                  <span class="subtitle-tool-title"
                    ><SubtitleIcon :name="tool.icon" />{{ tool.title }}</span
                  >
                  <span class="subtitle-help">{{ toolReason(tool.operation) || tool.help }}</span>
                </button>
              </div>
              <p
                v-if="
                  chosenLanguages.some(
                    (language) => tracks.find((t) => t.language === language)?.protected
                  )
                "
                class="subtitle-help"
              >
                選取內容包含受保護字幕，請取消勾選後執行後製。
              </p>
              <button
                type="button"
                class="subtitle-dictionary-entry"
                @click="dictionaryOpen = true"
              >
                <SubtitleIcon name="people" /><strong>人物詞庫</strong
                ><span
                  >{{ confirmedCount }} 位已確認 ·
                  {{ entityBook.characters.length - confirmedCount }} 位待確認</span
                >
              </button>
              <details class="subtitle-models">
                <summary>更多操作</summary>
                <div class="subtitle-actions">
                  <button
                    type="button"
                    :class="buttonClass"
                    :disabled="postDisabled || retranslateDisabled"
                    @click="postprocess('retranslate')"
                  >
                    重新翻譯
                  </button>
                  <button
                    type="button"
                    :class="buttonClass"
                    :disabled="postDisabled || !!glossary.error"
                    @click="confirmRegenerate = true"
                  >
                    完整重新生成
                  </button>
                  <button
                    type="button"
                    :class="buttonClass"
                    :disabled="postDisabled || !management.realign_ready"
                    @click="postprocess('optimize')"
                  >
                    智慧斷句與時間軸校準
                  </button>
                  <button
                    type="button"
                    :class="buttonClass"
                    :disabled="active || busy || !management.restore_languages?.length"
                    @click="restoreLast"
                  >
                    還原上次後製
                  </button>
                </div>
                <p class="subtitle-help">
                  {{ management.cache_notice }} {{ management.alignment_notice }}
                </p>
              </details>
            </template>
          </section>
          <section
            v-show="tab === 'generate'"
            id="subtitle-view-generate"
            role="tabpanel"
            aria-labelledby="subtitle-tab-generate"
            class="subtitle-section"
          >
            <div class="subtitle-section-heading">
              <h3>AI 字幕生成</h3>
              <span>本機運算</span>
            </div>
            <div class="subtitle-fields subtitle-generation-grid">
              <label class="subtitle-field">
                <span>來源語言</span>
                <CustomSelect
                  v-model="sourceLanguage"
                  size="sm"
                  full-width
                  :options="sourceOptions"
                  :disabled="active || busy"
                  @change="customModel"
                />
              </label>
              <label class="subtitle-field">
                <span>輸出語言</span>
                <CustomSelect
                  v-model="outputChoice"
                  size="sm"
                  full-width
                  :options="outputChoices"
                  :disabled="active || busy"
                  @change="customModel"
                />
              </label>
              <label class="subtitle-field">
                <span>語音辨識模型</span>
                <CustomSelect
                  v-model="quality"
                  size="sm"
                  full-width
                  :options="recognitionOptions"
                  :disabled="active || busy"
                  @change="customModel"
                />
              </label>
              <label class="subtitle-field">
                <span>字幕翻譯模型</span>
                <CustomSelect
                  v-model="translation"
                  size="sm"
                  full-width
                  :options="translationOptions"
                  :disabled="active || busy || !needsTranslation"
                  @change="customModel"
                />
              </label>
            </div>
            <fieldset v-if="multipleOutputs" class="subtitle-options">
              <legend>輸出語言（可多選）</legend>
              <label
                v-for="option in outputOptions"
                :key="option.value"
                :class="{ 'is-selected': outputLanguages.includes(option.value) }"
                ><input
                  v-model="outputLanguages"
                  type="checkbox"
                  :value="option.value"
                  :disabled="active || busy"
                  @change="customModel"
                />{{ option.label }}</label
              >
            </fieldset>
            <p class="subtitle-help" role="status">{{ workflowHint }}</p>
            <p
              v-if="['sensevoice', 'paraformer'].includes(quality) || sourceLanguage === 'yue'"
              class="subtitle-help"
            >
              此模型使用本機 CPU，需要在字幕環境安裝 sherpa-onnx。首次使用時會下載並校驗模型。
            </p>
            <fieldset v-if="sourceLanguage !== 'yue'" class="subtitle-quality">
              <legend>品質預設</legend>
              <label
                v-for="option in qualityOptions"
                :key="option.value"
                :class="{ 'is-selected': preset === option.value, 'is-disabled': option.disabled }"
                ><input
                  v-model="preset"
                  type="radio"
                  :value="option.value"
                  :disabled="active || busy || option.disabled"
                  @change="applyPreset"
                /><strong>{{ option.label }}</strong></label
              >
            </fieldset>
            <div class="subtitle-generation-switches">
              <label class="subtitle-context">
                <input
                  type="checkbox"
                  :checked="canReview && contextEnabled"
                  :disabled="active || busy || !canReview"
                  @change="setContext"
                />
                上下文感知翻譯
              </label>
              <label class="subtitle-context">
                <input
                  v-model="rerecognize"
                  type="checkbox"
                  :disabled="active || busy || !canRepair"
                  @change="customModel"
                />
                異常片段重新辨識
              </label>
              <label class="subtitle-context">
                <input
                  type="checkbox"
                  :checked="canReview && refine"
                  :disabled="active || busy || !canReview"
                  @change="setRefine"
                />
                AI 翻譯二次校正
              </label>
            </div>
            <p v-if="rerecognize" class="subtitle-help">
              重新辨識會使用 Whisper large-v3，首次需下載完整模型。
            </p>
            <p v-if="!engineReady" class="subtitle-help">字幕引擎尚未就緒，請確認本機引擎設定。</p>
            <p v-if="glossary.error" class="subtitle-help" role="alert">{{ glossary.error }}</p>
            <div v-if="needsTranslation && !installed(translation)" class="subtitle-model-notice">
              <span>{{
                sourceLanguage === 'auto'
                  ? '若偵測後需要翻譯，請先準備翻譯模型。'
                  : '請先準備所選的本機翻譯模型。'
              }}</span>
              <button type="button" class="subtitle-button" @click="openAdvanced('models')">
                模型管理
              </button>
            </div>
            <div class="subtitle-generate-actions">
              <button
                type="button"
                class="subtitle-generate subtitle-button btn-primary"
                :disabled="
                  !engineReady ||
                  active ||
                  busy ||
                  !outputLanguages.length ||
                  translationUnavailable ||
                  !!glossary.error
                "
                @click="generateSubtitles"
              >
                {{ busy ? '送出中…' : '產生本機字幕' }}
              </button>
              <button type="button" :class="buttonClass" @click="openAdvanced('asr')">
                自訂詞庫與參數
              </button>
            </div>
          </section>
          <section
            v-show="tab === 'advanced'"
            id="subtitle-view-advanced"
            role="tabpanel"
            aria-labelledby="subtitle-tab-advanced"
            class="subtitle-section"
          >
            <h3>進階設定</h3>
            <details class="subtitle-accordion" :open="advancedOpen === 'asr'">
              <summary @click.prevent="advancedOpen = advancedOpen === 'asr' ? '' : 'asr'">
                <strong>語音辨識</strong><span>辨識模型、局部重辨識</span>
              </summary>
              <div class="subtitle-accordion-body">
                <label class="subtitle-field"
                  ><span>辨識模型</span>
                  <CustomSelect
                    v-model="quality"
                    @change="customModel"
                    size="sm"
                    full-width
                    aria-label="語音辨識品質"
                    :disabled="active || busy"
                    :options="recognitionOptions"
                  />
                </label>
                <label class="subtitle-context">
                  <input
                    v-model="rerecognize"
                    type="checkbox"
                    :disabled="active || busy || !canRepair"
                    @change="customModel"
                  />
                  局部重辨識重複／異常字幕（使用完整 large-v3）
                </label>
                <p v-if="!canRepair" class="subtitle-help">
                  請指定日語、中文或英語，並搭配支援局部重辨識的模型。
                </p>
                <p v-else-if="rerecognize" class="subtitle-help">
                  依重複與文字密度規則選段，每次最多 12 段、每段 30 秒。首次需下載約 1.1 GB 模型。
                </p>
                <label class="subtitle-field">
                  <span>自訂詞庫</span>
                  <textarea
                    v-model="glossaryText"
                    rows="4"
                    :disabled="active || busy"
                    placeholder="辨識文字=正確詞彙"
                    class="subtitle-glossary"
                  />
                </label>
                <p class="subtitle-help">
                  每行一組「辨識文字=正確詞彙」，限 64 組。可填入人名、地名與英文專有名詞。
                </p>
                <p v-if="glossary.error" role="alert">{{ glossary.error }}</p>
              </div>
            </details>
            <details class="subtitle-accordion" :open="advancedOpen === 'translation'">
              <summary
                @click.prevent="advancedOpen = advancedOpen === 'translation' ? '' : 'translation'"
              >
                <strong>AI 翻譯</strong><span>翻譯模型、上下文與校正</span>
              </summary>
              <div class="subtitle-accordion-body">
                <label class="subtitle-field">
                  <span>字幕翻譯模型</span>
                  <CustomSelect
                    v-model="translation"
                    @change="customModel"
                    size="sm"
                    full-width
                    aria-label="字幕翻譯模型"
                    :disabled="active || busy || !needsTranslation"
                    :options="translationOptions"
                  />
                </label>
                <p v-if="!needsTranslation" class="subtitle-help">{{ workflowHint }}</p>
                <label class="subtitle-context">
                  <input
                    type="checkbox"
                    :checked="canReview && contextEnabled"
                    :disabled="active || busy || !canReview"
                    @change="setContext"
                  />
                  上下文感知翻譯（參考相鄰對白，保留原始時間軸）
                </label>
                <label class="subtitle-context">
                  <input
                    type="checkbox"
                    :checked="canReview && refine"
                    :disabled="active || busy || !canReview"
                    @change="setRefine"
                  />
                  翻譯二次校正（增加推論時間）
                </label>
              </div>
            </details>
            <details class="subtitle-accordion" :open="advancedOpen === 'segmentation'">
              <summary
                @click.prevent="
                  advancedOpen = advancedOpen === 'segmentation' ? '' : 'segmentation'
                "
              >
                <strong>智慧斷句</strong><span>字幕長度、停頓與閱讀速度</span>
              </summary>
              <div class="subtitle-accordion-body">
                <div class="flex flex-col gap-3 pt-3">
                  <label class="subtitle-context">
                    <input
                      v-model="segmentation.enabled"
                      type="checkbox"
                      :disabled="active || busy"
                    />
                    依語音時間戳智慧分段
                  </label>
                  <div class="subtitle-fields">
                    <label
                      v-for="field in segmentationFields"
                      :key="field.key"
                      class="subtitle-field"
                    >
                      <span>{{ field.label }}</span>
                      <input
                        v-model.number="segmentation[field.key]"
                        type="number"
                        :min="field.min"
                        :max="field.max"
                        :step="field.step"
                        :disabled="active || busy || !segmentation.enabled"
                        class="rounded-lg border border-white/10 bg-bg-primary px-3 py-2 text-sm text-text-primary"
                      />
                    </label>
                  </div>
                  <p class="subtitle-help">
                    以上為軟性目標；無可靠切點時保留語音區間，不按字數平均分配時間。模型時間戳仍可能有誤差。
                  </p>
                </div>
              </div>
            </details>
            <details class="subtitle-accordion" :open="advancedOpen === 'format'">
              <summary @click.prevent="advancedOpen = advancedOpen === 'format' ? '' : 'format'">
                <strong>標點與排版</strong><span>標點清理及語意換行</span>
              </summary>
              <div class="subtitle-accordion-body">
                <p class="subtitle-help">處理已選字幕，保留原始時間戳。無須重新辨識或翻譯。</p>
                <button
                  type="button"
                  :class="buttonClass"
                  :disabled="!tracks.length || postDisabled"
                  @click="formattingOpen = true"
                >
                  選擇標點與排版操作
                </button>
              </div>
            </details>
            <details class="subtitle-accordion" :open="advancedOpen === 'entities'">
              <summary
                @click.prevent="advancedOpen = advancedOpen === 'entities' ? '' : 'entities'"
              >
                <strong>人名辨識</strong><span>候選人名及色彩標註</span>
              </summary>
              <div class="subtitle-accordion-body">
                <p class="subtitle-help">人名辨識為獨立任務，確認人物後才會著色。</p>
                <button type="button" :class="buttonClass" @click="dictionaryOpen = true">
                  開啟人物詞庫
                </button>
              </div>
            </details>
            <details
              class="subtitle-accordion"
              :open="advancedOpen === 'models'"
              @toggle="toggleModels"
            >
              <summary @click.prevent="advancedOpen = advancedOpen === 'models' ? '' : 'models'">
                <strong>模型與資源管理</strong><span>模型下載、硬體及儲存空間</span>
              </summary>
              <div class="subtitle-accordion-body">
                <p class="subtitle-help" v-if="modelResources">
                  CPU 邏輯核心 {{ modelResources.cpu_threads }} · 可用磁碟
                  {{ gib(modelResources.disk_free_bytes) }}。Ollama 自動選擇
                  GPU／CPU；完成後約一分鐘釋放模型。
                </p>
                <div v-for="item in models" :key="item.id" class="subtitle-model-row">
                  <div>
                    <strong>{{ item.label }}</strong>
                    <p class="subtitle-help">
                      {{ item.installed ? '已安裝（啟用時校驗）' : '尚未安裝' }} ·
                      {{ gib(item.bytes)
                      }}<span v-if="item.loaded"> · GPU 占用 {{ gib(item.vram_bytes) }}</span>
                    </p>
                    <p class="subtitle-help">
                      {{ item.version
                      }}<span v-if="item.digest"> · {{ item.digest.slice(0, 12) }}</span>
                    </p>
                    <p v-if="item.job" class="subtitle-help">
                      {{ modelStateLabels[item.job.state] || item.job.state
                      }}<span v-if="activeSubtitleJob(item.job) && item.job.progress != null">
                        · {{ item.job.progress }}%</span
                      >
                    </p>
                    <p v-if="item.job?.error" class="text-sm text-accent-danger">
                      {{ item.job.error }}
                    </p>
                  </div>
                  <button
                    type="button"
                    :class="buttonClass"
                    :disabled="modelBusy || item.job?.state === 'cancelling'"
                    @click="prepareModel(item, activeSubtitleJob(item.job))"
                  >
                    {{
                      activeSubtitleJob(item.job)
                        ? '取消準備'
                        : item.installed
                          ? '校驗／準備'
                          : '下載／準備'
                    }}
                  </button>
                </div>
              </div>
            </details>
            <details class="subtitle-accordion" :open="advancedOpen === 'cache'">
              <summary @click.prevent="advancedOpen = advancedOpen === 'cache' ? '' : 'cache'">
                <strong>時間軸與快取</strong><span>原始辨識、對齊與版本資料</span>
              </summary>
              <div class="subtitle-accordion-body">
                <p class="subtitle-help">
                  {{ management.cache_notice }}。{{
                    management.alignment_notice
                  }}。後製會保留可還原版本，不會清除原始辨識或翻譯快取。
                </p>
              </div>
            </details>
          </section>
        </main>
        <aside class="subtitle-sidebar" aria-label="字幕快速操作與任務">
          <div class="subtitle-section">
            <h3>快速操作</h3>
            <button
              type="button"
              class="subtitle-button subtitle-primary-action"
              @click="tab = 'generate'"
            >
              <SubtitleIcon name="generate" />生成字幕</button
            ><button
              type="button"
              :class="buttonClass"
              :disabled="active || busy"
              @click="importOpen = true"
            >
              <SubtitleIcon name="import" />匯入 SRT</button
            ><button
              type="button"
              class="subtitle-button subtitle-refresh"
              :disabled="busy"
              @click="refresh()"
            >
              <SubtitleIcon name="refresh" />重新整理
            </button>
          </div>
          <SubtitleTaskStatus
            :job="job"
            :busy="busy"
            @pause="controlJob('pause')"
            @resume="controlJob('resume')"
            @prioritize="controlJob('prioritize')"
            @cancel="controlJob('cancel')"
            @retry="retryJob"
          />
          <p v-if="error" class="text-sm text-accent-danger" role="alert">{{ error }}</p>
        </aside>
      </div>
      <SubtitleDialog
        :show="dictionaryOpen"
        title="人物詞庫"
        wide
        :close-disabled="entityBusy"
        @update:show="requestDictionaryClose"
      >
        <SubtitleCharacterDictionary
          :key="target"
          :book="entityBook"
          :video="video"
          :mode="entityMode"
          :busy="entityBusy || active || busy"
          :dirty="entityDirty"
          :error="entityError"
          @update:book="updateEntityBook"
          @update:mode="changeEntityMode"
          @save="saveEntities"
        />
      </SubtitleDialog>
      <SubtitleDialog v-model:show="confirmDiscardEntities" title="尚未儲存人物詞庫">
        <p>尚有未儲存的新增、修改、合併、刪除或排除變更。要捨棄修改並關閉嗎？</p>
        <div class="subtitle-actions">
          <button type="button" class="subtitle-button" @click="confirmDiscardEntities = false">
            繼續編輯</button
          ><button type="button" class="subtitle-button" @click="discardEntityDraft">
            捨棄修改並關閉
          </button>
        </div>
      </SubtitleDialog>
      <SubtitleDialog v-model:show="formattingOpen" title="標點與排版最佳化">
        <p class="subtitle-help">處理已選字幕，保留文字內容與原始時間戳，不重新辨識或翻譯。</p>
        <label class="subtitle-context"
          ><input v-model="formatting" type="radio" value="punctuate" />僅清理標點</label
        >
        <label class="subtitle-context"
          ><input v-model="formatting" type="radio" value="reflow" />僅最佳化字幕換行</label
        >
        <label class="subtitle-context"
          ><input v-model="formatting" type="radio" value="both" />同時執行</label
        >
        <p class="subtitle-help">
          同時執行會先清理標點，成功後才接續換行；失敗或取消會停止後續處理。
        </p>
        <button type="button" :class="buttonClass" :disabled="postDisabled" @click="runFormatting">
          開始最佳化
        </button>
      </SubtitleDialog>
      <SubtitleDialog v-model:show="importOpen" title="匯入 SRT">
        <label class="subtitle-field"
          ><span>字幕語言</span
          ><CustomSelect
            v-model="importLanguage"
            :disabled="active || busy"
            :options="subtitleLanguages"
            aria-label="匯入字幕語言"
        /></label>
        <label
          class="subtitle-drop"
          @dragover.prevent
          @drop.prevent="chooseImport($event.dataTransfer.files[0])"
          ><span>選擇或拖放 SRT 檔案</span
          ><input
            ref="input"
            type="file"
            accept=".srt"
            :disabled="active || busy"
            aria-label="選擇 SRT 字幕"
            @change="chooseImport($event.target.files[0])"
        /></label>
        <p v-if="importCandidate" class="subtitle-help">{{ importCandidate.name }}</p>
        <p class="subtitle-help">支援 UTF-8 SRT（最多 32 MB），已有相同語言時保留原檔。</p>
        <p v-if="error" class="text-accent-danger" role="alert">{{ error }}</p>
        <button
          type="button"
          :class="buttonClass"
          :disabled="!importCandidate || active || busy"
          @click="submitImport"
        >
          {{ busy ? '匯入中…' : '確認匯入' }}
        </button>
      </SubtitleDialog>
      <ConfirmDialog
        v-model:show="confirmRegenerate"
        title="完整重新生成"
        message="將依 AI 生成設定重新辨識，並在需要時翻譯所選語言。手動字幕仍受保護。確定執行？"
        @confirm="postprocess('regenerate')"
      />
      <ConfirmDialog
        :show="Boolean(pendingVersionDelete)"
        title="刪除歷史字幕版本"
        message="確定永久刪除此歷史版本？刪除後無法再復原此版本；目前字幕不受影響。"
        type="danger"
        confirm-text="刪除版本"
        @confirm="deleteVersion"
        @cancel="pendingVersionDelete = null"
        @update:show="
          (value) => {
            if (!value) pendingVersionDelete = null
          }
        "
      />
    </div>
  </details>
</template>

<style src="../styles/subtitles.css"></style>
<style src="../styles/subtitle-center.css"></style>
