import {
  extractNoteTimelineMarkers,
  formatSecondsToBracketTimestamp,
  formatTimestampForCopy,
} from '../src/lib/timestamps.js'
import {
  extractPresetSegmentsFromItem,
  normalizeSavedQueueSettings,
  presetSegmentFromLabels,
} from '../src/lib/saved-playback-queues.js'

const SETTING_OPTIONS = [
  { key: 'playSegmentsOnly', label: '只播放區段', desc: '無區段時改用備註或整部' },
  { key: 'autoPlayNext', label: '自動連播', desc: '播完接續下一部' },
  { key: 'skipOnFailure', label: '自動跳過', desc: '失敗時繼續佇列' },
  { key: 'randomSegmentPlayback', label: '隨機區間', desc: '滿 3 段時跨片隨機跳轉' },
]

function secondsToInputLabel(seconds) {
  return formatTimestampForCopy(formatSecondsToBracketTimestamp(Number(seconds) || 0))
}

export function formatSegmentDurationBadge(row) {
  const seg = presetSegmentFromLabels(row.startLabel, row.endLabel)
  if (!seg) return { text: '無效', valid: false }
  const dur = Math.max(0, Math.round(seg.endSeconds - seg.startSeconds))
  if (dur < 60) return { text: `${dur} 秒`, valid: true }
  const mins = Math.floor(dur / 60)
  const secs = dur % 60
  return { text: secs ? `${mins}分${secs}秒` : `${mins} 分`, valid: true }
}

function buildSegmentsFromRows(rows) {
  const segments = []
  for (const row of rows || []) {
    const seg = presetSegmentFromLabels(row.startLabel, row.endLabel)
    if (seg) segments.push(seg)
  }
  return segments
}

function svgIcon(h, className, d) {
  return h(
    'svg',
    {
      class: className,
      fill: 'none',
      stroke: 'currentColor',
      viewBox: '0 0 24 24',
      'aria-hidden': 'true',
    },
    [
      h('path', {
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        'stroke-width': '2',
        d,
      }),
    ]
  )
}

export function createSavedQueueEditorSetup({
  h,
  ref,
  computed,
  watch,
  Teleport,
  usePlaybackQueueStore,
  useToastStore,
  resourceApi,
}) {
  return function setup(props, { emit }) {
    const queue = usePlaybackQueueStore()
    const toastStore = useToastStore()

    const draftName = ref('')
    const draftSettings = ref({
      autoPlayNext: true,
      skipOnFailure: true,
      playSegmentsOnly: false,
      randomSegmentPlayback: false,
    })
    const draftItems = ref([])
    const draftMeta = ref({ id: '', createdAt: '' })
    const expandedIds = ref(new Set())
    const saving = ref(false)
    const importingAvid = ref('')

    const totalSegmentCount = computed(() =>
      draftItems.value.reduce((sum, item) => sum + item.segmentRows.length, 0)
    )

    const allExpanded = computed(
      () =>
        draftItems.value.length > 0 &&
        draftItems.value.every((item) => expandedIds.value.has(item.id))
    )

    function close() {
      emit('update:show', false)
    }

    function loadDraft() {
      const preset =
        queue.presetEditDraft?.id === props.presetId
          ? queue.presetEditDraft
          : queue.savedQueuePresets.find((p) => p.id === props.presetId)
      if (!preset) return
      draftName.value = preset.name
      draftSettings.value = { ...normalizeSavedQueueSettings(preset.settings) }
      draftMeta.value = { id: preset.id, createdAt: preset.createdAt }
      draftItems.value = preset.items.map((item) => ({
        id: item.id,
        avid: item.avid,
        title: item.title,
        hasVideo: item.hasVideo,
        segmentRows: extractPresetSegmentsFromItem(item).map((seg) => ({
          startLabel: secondsToInputLabel(seg.startSeconds),
          endLabel: secondsToInputLabel(seg.endSeconds),
        })),
      }))
      expandedIds.value = new Set()
    }

    watch(
      () => [props.show, props.presetId],
      ([visible]) => {
        if (visible && props.presetId) loadDraft()
      },
      { immediate: true }
    )

    function toggleSetting(key) {
      draftSettings.value = {
        ...draftSettings.value,
        [key]: !draftSettings.value[key],
      }
    }

    function toggleExpand(id) {
      const next = new Set(expandedIds.value)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      expandedIds.value = next
    }

    function toggleExpandAll() {
      if (allExpanded.value) {
        expandedIds.value = new Set()
      } else {
        expandedIds.value = new Set(draftItems.value.map((item) => item.id))
      }
    }

    function moveItem(index, delta) {
      const next = index + delta
      if (next < 0 || next >= draftItems.value.length) return
      const list = [...draftItems.value]
      const [moved] = list.splice(index, 1)
      list.splice(next, 0, moved)
      draftItems.value = list
    }

    function removeItem(index) {
      if (draftItems.value.length <= 1) {
        toastStore.warning('至少保留一部作品')
        return
      }
      const removed = draftItems.value[index]
      draftItems.value = draftItems.value.filter((_, i) => i !== index)
      if (removed && expandedIds.value.has(removed.id)) {
        const next = new Set(expandedIds.value)
        next.delete(removed.id)
        expandedIds.value = next
      }
    }

    function addSegmentRow(itemIndex) {
      const item = draftItems.value[itemIndex]
      if (!item) return
      item.segmentRows.push({ startLabel: '0:00', endLabel: '0:30' })
      if (!expandedIds.value.has(item.id)) {
        const next = new Set(expandedIds.value)
        next.add(item.id)
        expandedIds.value = next
      }
    }

    function removeSegmentRow(itemIndex, rowIndex) {
      const item = draftItems.value[itemIndex]
      if (!item) return
      item.segmentRows = item.segmentRows.filter((_, i) => i !== rowIndex)
    }

    function clearSegmentRows(itemIndex) {
      const item = draftItems.value[itemIndex]
      if (!item) return
      item.segmentRows = []
    }

    async function importSegmentsFromNote(itemIndex) {
      const item = draftItems.value[itemIndex]
      if (!item?.avid) return
      importingAvid.value = item.avid
      try {
        const resp = await resourceApi.getMetadata(item.avid, true)
        const markers = extractNoteTimelineMarkers(resp.data?.user_note || '').filter(
          (m) => m.kind === 'range'
        )
        if (!markers.length) {
          toastStore.info('此資源備註沒有區段，請手動輸入')
          return
        }
        item.segmentRows = markers.map((m) => ({
          startLabel: secondsToInputLabel(m.startSeconds),
          endLabel: secondsToInputLabel(m.endSeconds),
        }))
        if (!expandedIds.value.has(item.id)) {
          const next = new Set(expandedIds.value)
          next.add(item.id)
          expandedIds.value = next
        }
        toastStore.success(`已從備註匯入 ${markers.length} 個區段`)
      } catch {
        toastStore.error('無法讀取備註')
      } finally {
        importingAvid.value = ''
      }
    }

    async function saveDraft() {
      const name = draftName.value.trim()
      if (!name) {
        toastStore.warning('請輸入名稱')
        return
      }
      const items = draftItems.value.map((item) => ({
        id: item.id,
        avid: item.avid,
        title: item.title,
        hasVideo: item.hasVideo,
        segments: buildSegmentsFromRows(item.segmentRows),
      }))
      if (!items.length) {
        toastStore.warning('佇列不能為空')
        return
      }
      saving.value = true
      try {
        const saved = queue.updateSavedQueuePreset({
          id: draftMeta.value.id,
          name,
          createdAt: draftMeta.value.createdAt,
          items,
          settings: { ...draftSettings.value },
        })
        if (!saved) {
          toastStore.error('儲存失敗')
          return
        }
        toastStore.success('已更新收藏佇列')
        queue.reloadPresetEditDraftFromStore(saved.id)
        emit('saved', saved)
        close()
      } finally {
        saving.value = false
      }
    }

    const summaryText = () =>
      `共 ${draftItems.value.length} 部作品 · ${totalSegmentCount.value} 個區段`

    return () =>
      h(Teleport, { to: 'body' }, [
        props.show
          ? h(
              'div',
              {
                class: 'sqe-backdrop',
                role: 'dialog',
                'aria-modal': 'true',
                'aria-labelledby': 'saved-queue-editor-title',
                onClick: (e) => {
                  if (e.target === e.currentTarget) close()
                },
              },
              [
                h(
                  'div',
                  {
                    class: 'saved-queue-editor',
                    onClick: (e) => e.stopPropagation(),
                  },
                  [
                    h('header', { class: 'sqe-header' }, [
                      h('div', { class: 'sqe-header-text' }, [
                        h(
                          'h2',
                          { id: 'saved-queue-editor-title', class: 'sqe-title' },
                          '編輯收藏佇列'
                        ),
                        h('p', { class: 'sqe-subtitle' }, summaryText()),
                      ]),
                      h(
                        'button',
                        {
                          type: 'button',
                          class: 'sqe-icon-btn sqe-icon-btn--close',
                          'data-liquid-glass': 'off',
                          'aria-label': '關閉',
                          onClick: close,
                        },
                        [svgIcon(h, 'h-4 w-4', 'M6 18L18 6M6 6l12 12')]
                      ),
                    ]),

                    h('div', { class: 'sqe-body' }, [
                      h('label', { class: 'sqe-field' }, [
                        h('span', { class: 'sqe-label' }, '名稱'),
                        h('input', {
                          type: 'text',
                          maxlength: 80,
                          class: 'sqe-input',
                          value: draftName.value,
                          onInput: (e) => {
                            draftName.value = e.target.value
                          },
                        }),
                      ]),

                      h('section', { 'aria-label': '播放設定' }, [
                        h('div', { class: 'sqe-section-head' }, [
                          h('h3', { class: 'sqe-section-title' }, '播放設定'),
                        ]),
                        h(
                          'div',
                          { class: 'sqe-settings-grid' },
                          SETTING_OPTIONS.map((opt) =>
                            h(
                              'div',
                              {
                                key: opt.key,
                                class: 'sqe-setting-row',
                                onClick: () => toggleSetting(opt.key),
                              },
                              [
                                h('div', { class: 'sqe-setting-copy' }, [
                                  h('span', { class: 'sqe-setting-title' }, opt.label),
                                  h('span', { class: 'sqe-setting-desc' }, opt.desc),
                                ]),
                                h('button', {
                                  type: 'button',
                                  role: 'switch',
                                  class: 'sqe-switch',
                                  'data-liquid-glass': 'off',
                                  'aria-checked': String(Boolean(draftSettings.value[opt.key])),
                                  'aria-label': opt.label,
                                  onClick: (e) => {
                                    e.stopPropagation()
                                    toggleSetting(opt.key)
                                  },
                                }),
                              ]
                            )
                          )
                        ),
                      ]),

                      h('section', { 'aria-label': '作品順序與區段' }, [
                        h('div', { class: 'sqe-section-head' }, [
                          h('h3', { class: 'sqe-section-title' }, '作品順序與區段'),
                          draftItems.value.length > 0
                            ? h(
                                'button',
                                {
                                  type: 'button',
                                  class: 'sqe-text-btn',
                                  'data-liquid-glass': 'off',
                                  onClick: toggleExpandAll,
                                },
                                allExpanded.value ? '全部收合' : '全部展開'
                              )
                            : null,
                        ]),

                        h(
                          'ol',
                          { class: 'sqe-list' },
                          draftItems.value.map((item, itemIndex) => {
                            const isExpanded = expandedIds.value.has(item.id)
                            const hasSegs = item.segmentRows.length > 0
                            return h(
                              'li',
                              {
                                key: item.id,
                                class: ['sqe-item', isExpanded ? 'sqe-item--expanded' : ''],
                              },
                              [
                                h('div', { class: 'sqe-item-row' }, [
                                  h('span', { class: 'sqe-index' }, String(itemIndex + 1)),
                                  h('div', { class: 'sqe-item-info' }, [
                                    h('span', { class: 'sqe-item-avid' }, item.avid),
                                    h('span', { class: 'sqe-item-title' }, item.title),
                                  ]),
                                  h(
                                    'button',
                                    {
                                      type: 'button',
                                      class: ['sqe-count-btn', hasSegs ? 'sqe-count-btn--has' : ''],
                                      'data-liquid-glass': 'off',
                                      'aria-expanded': String(isExpanded),
                                      onClick: () => toggleExpand(item.id),
                                    },
                                    [
                                      h(
                                        'span',
                                        null,
                                        hasSegs ? `${item.segmentRows.length} 段` : '整部'
                                      ),
                                      svgIcon(
                                        h,
                                        `sqe-chevron${isExpanded ? ' sqe-chevron--open' : ''}`,
                                        'M19 9l-7 7-7-7'
                                      ),
                                    ]
                                  ),
                                  h('div', { class: 'sqe-item-actions' }, [
                                    h(
                                      'button',
                                      {
                                        type: 'button',
                                        class: 'sqe-icon-btn',
                                        'data-liquid-glass': 'off',
                                        disabled: itemIndex === 0,
                                        'aria-label': '上移',
                                        onClick: () => moveItem(itemIndex, -1),
                                      },
                                      [svgIcon(h, 'h-4 w-4', 'M5 15l7-7 7 7')]
                                    ),
                                    h(
                                      'button',
                                      {
                                        type: 'button',
                                        class: 'sqe-icon-btn',
                                        'data-liquid-glass': 'off',
                                        disabled: itemIndex >= draftItems.value.length - 1,
                                        'aria-label': '下移',
                                        onClick: () => moveItem(itemIndex, 1),
                                      },
                                      [svgIcon(h, 'h-4 w-4', 'M19 9l-7 7-7-7')]
                                    ),
                                    h(
                                      'button',
                                      {
                                        type: 'button',
                                        class: 'sqe-icon-btn sqe-icon-btn--danger',
                                        'data-liquid-glass': 'off',
                                        'aria-label': '移除',
                                        onClick: () => removeItem(itemIndex),
                                      },
                                      [svgIcon(h, 'h-4 w-4', 'M6 18L18 6M6 6l12 12')]
                                    ),
                                  ]),
                                ]),

                                isExpanded
                                  ? h('div', { class: 'sqe-segments' }, [
                                      h('div', { class: 'sqe-seg-toolbar' }, [
                                        h('div', { class: 'sqe-seg-toolbar-left' }, [
                                          h(
                                            'button',
                                            {
                                              type: 'button',
                                              class: 'sqe-seg-chip-btn',
                                              'data-liquid-glass': 'off',
                                              onClick: () => addSegmentRow(itemIndex),
                                            },
                                            [
                                              svgIcon(h, 'h-3.5 w-3.5', 'M12 4v16m8-8H4'),
                                              '新增區段',
                                            ]
                                          ),
                                          h(
                                            'button',
                                            {
                                              type: 'button',
                                              class: 'sqe-seg-chip-btn',
                                              'data-liquid-glass': 'off',
                                              disabled: importingAvid.value === item.avid,
                                              onClick: () => importSegmentsFromNote(itemIndex),
                                            },
                                            '從備註匯入'
                                          ),
                                        ]),
                                        hasSegs
                                          ? h('div', { class: 'sqe-seg-toolbar-right' }, [
                                              h(
                                                'button',
                                                {
                                                  type: 'button',
                                                  class: 'sqe-text-btn sqe-text-btn--muted',
                                                  'data-liquid-glass': 'off',
                                                  onClick: () => clearSegmentRows(itemIndex),
                                                },
                                                '清空'
                                              ),
                                            ])
                                          : null,
                                      ]),

                                      !hasSegs
                                        ? h(
                                            'p',
                                            { class: 'sqe-seg-empty' },
                                            '未設定區段（將播放整部或使用備註區段）'
                                          )
                                        : h(
                                            'ul',
                                            { class: 'sqe-seg-list' },
                                            item.segmentRows.map((row, rowIndex) => {
                                              const badge = formatSegmentDurationBadge(row)
                                              return h(
                                                'li',
                                                { key: rowIndex, class: 'sqe-seg-row' },
                                                [
                                                  h(
                                                    'span',
                                                    { class: 'sqe-seg-num' },
                                                    `#${rowIndex + 1}`
                                                  ),
                                                  h('input', {
                                                    type: 'text',
                                                    placeholder: '0:00',
                                                    'aria-label': '起點',
                                                    class: [
                                                      'sqe-input sqe-input--time',
                                                      badge.valid ? '' : 'sqe-input--invalid',
                                                    ],
                                                    value: row.startLabel,
                                                    onInput: (e) => {
                                                      row.startLabel = e.target.value
                                                    },
                                                  }),
                                                  h(
                                                    'span',
                                                    {
                                                      class: 'sqe-seg-dash',
                                                      'aria-hidden': 'true',
                                                    },
                                                    '—'
                                                  ),
                                                  h('input', {
                                                    type: 'text',
                                                    placeholder: '0:30',
                                                    'aria-label': '終點',
                                                    class: [
                                                      'sqe-input sqe-input--time',
                                                      badge.valid ? '' : 'sqe-input--invalid',
                                                    ],
                                                    value: row.endLabel,
                                                    onInput: (e) => {
                                                      row.endLabel = e.target.value
                                                    },
                                                  }),
                                                  h(
                                                    'span',
                                                    {
                                                      class: [
                                                        'sqe-seg-dur',
                                                        badge.valid ? '' : 'sqe-seg-dur--invalid',
                                                      ],
                                                    },
                                                    badge.text
                                                  ),
                                                  h(
                                                    'button',
                                                    {
                                                      type: 'button',
                                                      class: 'sqe-icon-btn sqe-icon-btn--danger',
                                                      'data-liquid-glass': 'off',
                                                      'aria-label': '刪除區段',
                                                      onClick: () =>
                                                        removeSegmentRow(itemIndex, rowIndex),
                                                    },
                                                    [svgIcon(h, 'h-4 w-4', 'M6 18L18 6M6 6l12 12')]
                                                  ),
                                                ]
                                              )
                                            })
                                          ),
                                    ])
                                  : null,
                              ]
                            )
                          })
                        ),
                      ]),
                    ]),

                    h('footer', { class: 'sqe-footer' }, [
                      h('span', { class: 'sqe-footer-meta' }, summaryText()),
                      h('div', { class: 'sqe-footer-actions' }, [
                        h(
                          'button',
                          {
                            type: 'button',
                            class: 'sqe-btn sqe-btn--secondary',
                            onClick: close,
                          },
                          '取消'
                        ),
                        h(
                          'button',
                          {
                            type: 'button',
                            class: 'sqe-btn sqe-btn--primary',
                            disabled: saving.value,
                            onClick: saveDraft,
                          },
                          saving.value ? '儲存中…' : '儲存'
                        ),
                      ]),
                    ]),
                  ]
                ),
              ]
            )
          : null,
      ])
  }
}
