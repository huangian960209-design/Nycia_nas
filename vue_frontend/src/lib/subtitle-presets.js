export const subtitlePresets = {
  fast: {
    quality: 'auto',
    translation: 'local',
    context: false,
    refine: false,
    rerecognize: false,
  },
  balanced: {
    quality: 'auto',
    translation: 'hy-mt3',
    context: true,
    refine: false,
    rerecognize: false,
  },
  high: {
    quality: 'quality',
    translation: 'hy-mt3-7b',
    context: true,
    refine: false,
    rerecognize: false,
  },
  extreme: {
    quality: 'extreme',
    translation: 'hy-mt3-7b',
    context: true,
    refine: true,
    rerecognize: true,
  },
}

export const sourceOptions = [
  { value: 'auto', label: '自動偵測語言' },
  { value: 'ja', label: '日語' },
  { value: 'zh', label: '中文（國語／普通話）' },
  { value: 'yue', label: '粵語' },
  { value: 'en', label: '英語' },
  { value: 'mixed', label: '混合語言（逐段偵測）' },
]

export const recognizers = [
  { value: 'auto', label: '自動 · 依語言選擇' },
  { value: 'reazon', label: 'ReazonSpeech K2 v2', sources: ['ja'] },
  { value: 'sensevoice', label: 'SenseVoice Small' },
  { value: 'paraformer', label: 'Paraformer-zh', sources: ['zh', 'en'] },
  ...[
    ['fast', 'Whisper base'],
    ['balanced', 'Whisper small'],
    ['quality', 'Whisper large-v3-turbo'],
    ['extreme', 'Whisper large-v3'],
  ].map(([value, label]) => ({ value, label, sources: ['auto', 'ja', 'zh', 'en', 'mixed'] })),
]

export function outputMode(languages) {
  if (languages.length !== 1) return 'all'
  return languages[0] === 'zh-TW' ? 'zh' : languages[0]
}

export function modeLanguages(mode) {
  if (mode === 'zh') return ['zh-TW']
  return mode && mode !== 'all' ? [mode] : ['ja', 'en', 'zh-TW']
}

export function requiresTranslation(source, languages) {
  return languages.some(
    (language) =>
      language !== 'source' &&
      language !== source &&
      !(source === 'zh' && ['zh-TW', 'zh-CN'].includes(language))
  )
}

export function supportsLegacyTranslation(source, languages) {
  return (
    ['ja', 'en'].includes(source) &&
    languages.every((language) => ['source', source, 'en', 'zh-TW'].includes(language))
  )
}

export function supportsRepair(source, quality) {
  return ['ja', 'zh', 'en'].includes(source) && !['sensevoice', 'paraformer'].includes(quality)
}

export function languagePreset(key, source, languages) {
  const base = subtitlePresets[key]
  const preset = { ...base }
  if (key === 'fast' || key === 'balanced') {
    preset.quality =
      {
        ja: 'auto',
        yue: 'sensevoice',
        zh: key === 'fast' ? 'sensevoice' : 'paraformer',
      }[source] || key
  }
  if (source === 'yue') preset.quality = 'sensevoice'
  if (base.translation === 'local' && !supportsLegacyTranslation(source, languages))
    preset.translation = 'hy-mt3'
  preset.rerecognize = base.rerecognize && supportsRepair(source, preset.quality)
  return preset
}

export function parseSubtitleGlossary(text) {
  const entries = new Map()
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    const pair = line.split('=').map((part) => part.trim())
    if (pair.length !== 2 || pair.some((term) => !term || Array.from(term).length > 64))
      return { error: '每行請填寫「辨識文字=正確詞彙」，兩側各限 64 字。' }
    if (entries.has(pair[0])) return { error: '辨識文字重複，請為每個詞彙指定一種寫法。' }
    entries.set(...pair)
    if (entries.size > 64) return { error: '每部影片最多設定 64 個自訂詞彙。' }
  }
  return { terms: Object.fromEntries(entries) }
}
