<script setup>
import { computed, ref, watch } from 'vue'
import { resourceApi } from '../../api/index.js'
import {
  extractNoteTimelineMarkers,
  formatSecondsToBracketTimestamp,
  formatTimestampForCopy,
} from '../../lib/timestamps.js'
import {
  extractPresetSegmentsFromItem,
  normalizeSavedQueueSettings,
  presetSegmentFromLabels,
} from '../../lib/saved-playback-queues.js'
import { usePlaybackQueueStore } from '../../stores/playbackQueue.js'
import { useToastStore } from '../../stores/toast.js'
import '../../styles/saved-queue-editor.css'

const props = defineProps({
  show: {
    type: Boolean,
    default: false,
  },
  presetId: {
    type: String,
    default: '',
  },
})

const emit = defineEmits(['update:show', 'saved'])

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

const SETTING_OPTIONS = [
  { key: 'playSegmentsOnly', label: '只播放區段', desc: '無區段時改用備註或整部' },
  { key: 'autoPlayNext', label: '自動連播', desc: '播完接續下一部' },
  { key: 'skipOnFailure', label: '自動跳過', desc: '失敗時繼續佇列' },
  { key: 'randomSegmentPlayback', label: '隨機區間', desc: '滿 3 段時跨片隨機跳轉' },
]

const totalSegmentCount = computed(() =>
  draftItems.value.reduce((sum, item) => sum + item.segmentRows.length, 0)
)

const allExpanded = computed(
  () =>
    draftItems.value.length > 0 &&
    draftItems.value.every((item) => expandedIds.value.has(item.id))
)

function secondsToInputLabel(seconds) {
  return formatTimestampForCopy(formatSecondsToBracketTimestamp(Number(seconds) || 0))
}

function formatDurationBadge(row) {
  const seg = presetSegmentFromLabels(row.startLabel, row.endLabel)
  if (!seg) return { text: '無效', valid: false }
  const dur = Math.max(0, Math.round(seg.endSeconds - seg.startSeconds))
  if (dur < 60) return { text: `${dur} 秒`, valid: true }
  const mins = Math.floor(dur / 60)
  const secs = dur % 60
  return { text: secs ? `${mins}分${secs}秒` : `${mins} 分`, valid: true }
}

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
  }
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

function buildSegmentsFromRows(rows) {
  const segments = []
  for (const row of rows || []) {
    const seg = presetSegmentFromLabels(row.startLabel, row.endLabel)
    if (seg) segments.push(seg)
  }
  return segments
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
</script>

<template>
  <Teleport to="body">
    <div
      v-if="show"
      class="sqe-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="saved-queue-editor-title"
      @click.self="close"
    >
      <div class="saved-queue-editor" @click.stop>
        <header class="sqe-header">
          <div class="sqe-header-text">
            <h2 id="saved-queue-editor-title" class="sqe-title">編輯收藏佇列</h2>
            <p class="sqe-subtitle">
              共 {{ draftItems.length }} 部作品 · {{ totalSegmentCount }} 個區段
            </p>
          </div>
          <button
            type="button"
            class="sqe-icon-btn sqe-icon-btn--close"
            data-liquid-glass="off"
            aria-label="關閉"
            @click="close"
          >
            <svg class="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                stroke-linecap="round"
                stroke-linejoin="round"
                stroke-width="2"
                d="M6 18L18 6M6 6l12 12"
              />
            </svg>
          </button>
        </header>

        <div class="sqe-body">
          <label class="sqe-field">
            <span class="sqe-label">名稱</span>
            <input v-model="draftName" type="text" maxlength="80" class="sqe-input" />
          </label>

          <section aria-label="播放設定">
            <div class="sqe-section-head">
              <h3 class="sqe-section-title">播放設定</h3>
            </div>
            <div class="sqe-settings-grid">
              <div
                v-for="opt in SETTING_OPTIONS"
                :key="opt.key"
                class="sqe-setting-row"
                @click="toggleSetting(opt.key)"
              >
                <div class="sqe-setting-copy">
                  <span class="sqe-setting-title">{{ opt.label }}</span>
                  <span class="sqe-setting-desc">{{ opt.desc }}</span>
                </div>
                <button
                  type="button"
                  role="switch"
                  class="sqe-switch"
                  data-liquid-glass="off"
                  :aria-checked="String(Boolean(draftSettings[opt.key]))"
                  :aria-label="opt.label"
                  @click.stop="toggleSetting(opt.key)"
                />
              </div>
            </div>
          </section>

          <section aria-label="作品順序與區段">
            <div class="sqe-section-head">
              <h3 class="sqe-section-title">作品順序與區段</h3>
              <button
                v-if="draftItems.length > 0"
                type="button"
                class="sqe-text-btn"
                data-liquid-glass="off"
                @click="toggleExpandAll"
              >
                {{ allExpanded ? '全部收合' : '全部展開' }}
              </button>
            </div>

            <ol class="sqe-list">
              <li
                v-for="(item, itemIndex) in draftItems"
                :key="item.id"
                class="sqe-item"
                :class="{ 'sqe-item--expanded': expandedIds.has(item.id) }"
              >
                <div class="sqe-item-row">
                  <span class="sqe-index">{{ itemIndex + 1 }}</span>
                  <div class="sqe-item-info">
                    <span class="sqe-item-avid">{{ item.avid }}</span>
                    <span class="sqe-item-title">{{ item.title }}</span>
                  </div>
                  <button
                    type="button"
                    class="sqe-count-btn"
                    :class="{ 'sqe-count-btn--has': item.segmentRows.length > 0 }"
                    data-liquid-glass="off"
                    :aria-expanded="String(expandedIds.has(item.id))"
                    @click="toggleExpand(item.id)"
                  >
                    <span>{{
                      item.segmentRows.length > 0 ? `${item.segmentRows.length} 段` : '整部'
                    }}</span>
                    <svg
                      class="sqe-chevron"
                      :class="{ 'sqe-chevron--open': expandedIds.has(item.id) }"
                      fill="none"
                      stroke="currentColor"
                      viewBox="0 0 24 24"
                    >
                      <path
                        stroke-linecap="round"
                        stroke-linejoin="round"
                        stroke-width="2"
                        d="M19 9l-7 7-7-7"
                      />
                    </svg>
                  </button>
                  <div class="sqe-item-actions">
                    <button
                      type="button"
                      class="sqe-icon-btn"
                      data-liquid-glass="off"
                      :disabled="itemIndex === 0"
                      aria-label="上移"
                      @click="moveItem(itemIndex, -1)"
                    >
                      <svg class="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path
                          stroke-linecap="round"
                          stroke-linejoin="round"
                          stroke-width="2"
                          d="M5 15l7-7 7 7"
                        />
                      </svg>
                    </button>
                    <button
                      type="button"
                      class="sqe-icon-btn"
                      data-liquid-glass="off"
                      :disabled="itemIndex >= draftItems.length - 1"
                      aria-label="下移"
                      @click="moveItem(itemIndex, 1)"
                    >
                      <svg class="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path
                          stroke-linecap="round"
                          stroke-linejoin="round"
                          stroke-width="2"
                          d="M19 9l-7 7-7-7"
                        />
                      </svg>
                    </button>
                    <button
                      type="button"
                      class="sqe-icon-btn sqe-icon-btn--danger"
                      data-liquid-glass="off"
                      aria-label="移除"
                      @click="removeItem(itemIndex)"
                    >
                      <svg class="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path
                          stroke-linecap="round"
                          stroke-linejoin="round"
                          stroke-width="2"
                          d="M6 18L18 6M6 6l12 12"
                        />
                      </svg>
                    </button>
                  </div>
                </div>

                <div v-if="expandedIds.has(item.id)" class="sqe-segments">
                  <div class="sqe-seg-toolbar">
                    <div class="sqe-seg-toolbar-left">
                      <button
                        type="button"
                        class="sqe-seg-chip-btn"
                        data-liquid-glass="off"
                        @click="addSegmentRow(itemIndex)"
                      >
                        <svg
                          class="h-3.5 w-3.5"
                          fill="none"
                          stroke="currentColor"
                          viewBox="0 0 24 24"
                        >
                          <path
                            stroke-linecap="round"
                            stroke-linejoin="round"
                            stroke-width="2"
                            d="M12 4v16m8-8H4"
                          />
                        </svg>
                        新增區段
                      </button>
                      <button
                        type="button"
                        class="sqe-seg-chip-btn"
                        data-liquid-glass="off"
                        :disabled="importingAvid === item.avid"
                        @click="importSegmentsFromNote(itemIndex)"
                      >
                        從備註匯入
                      </button>
                    </div>
                    <div class="sqe-seg-toolbar-right">
                      <button
                        v-if="item.segmentRows.length > 0"
                        type="button"
                        class="sqe-text-btn sqe-text-btn--muted"
                        data-liquid-glass="off"
                        @click="clearSegmentRows(itemIndex)"
                      >
                        清空
                      </button>
                    </div>
                  </div>

                  <p v-if="!item.segmentRows.length" class="sqe-seg-empty">
                    未設定區段（將播放整部或使用備註區段）
                  </p>
                  <ul v-else class="sqe-seg-list">
                    <li
                      v-for="(row, rowIndex) in item.segmentRows"
                      :key="rowIndex"
                      class="sqe-seg-row"
                    >
                      <span class="sqe-seg-num">#{{ rowIndex + 1 }}</span>
                      <input
                        v-model="row.startLabel"
                        type="text"
                        placeholder="0:00"
                        aria-label="起點"
                        class="sqe-input sqe-input--time"
                        :class="{ 'sqe-input--invalid': !formatDurationBadge(row).valid }"
                      />
                      <span class="sqe-seg-dash" aria-hidden="true">—</span>
                      <input
                        v-model="row.endLabel"
                        type="text"
                        placeholder="0:30"
                        aria-label="終點"
                        class="sqe-input sqe-input--time"
                        :class="{ 'sqe-input--invalid': !formatDurationBadge(row).valid }"
                      />
                      <span
                        class="sqe-seg-dur"
                        :class="{ 'sqe-seg-dur--invalid': !formatDurationBadge(row).valid }"
                      >
                        {{ formatDurationBadge(row).text }}
                      </span>
                      <button
                        type="button"
                        class="sqe-icon-btn sqe-icon-btn--danger"
                        data-liquid-glass="off"
                        aria-label="刪除區段"
                        @click="removeSegmentRow(itemIndex, rowIndex)"
                      >
                        <svg class="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path
                            stroke-linecap="round"
                            stroke-linejoin="round"
                            stroke-width="2"
                            d="M6 18L18 6M6 6l12 12"
                          />
                        </svg>
                      </button>
                    </li>
                  </ul>
                </div>
              </li>
            </ol>
          </section>
        </div>

        <footer class="sqe-footer">
          <span class="sqe-footer-meta">
            共 {{ draftItems.length }} 部作品 · {{ totalSegmentCount }} 個區段
          </span>
          <div class="sqe-footer-actions">
            <button type="button" class="sqe-btn sqe-btn--secondary" @click="close">取消</button>
            <button
              type="button"
              class="sqe-btn sqe-btn--primary"
              :disabled="saving"
              @click="saveDraft"
            >
              {{ saving ? '儲存中…' : '儲存' }}
            </button>
          </div>
        </footer>
      </div>
    </div>
  </Teleport>
</template>
