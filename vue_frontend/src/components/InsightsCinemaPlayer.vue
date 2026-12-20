<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { insightsApi, resourceApi } from '../api/index.js'
import { usePlaybackProgress } from '../composables/usePlaybackProgress.js'
import { usePrivateViewing } from '../composables/usePrivateViewing.js'
import { recordInsight } from '../lib/insights-collector.js'
import { extractNoteTimelineMarkers } from '../lib/timestamps.js'
import { clampSeekTime, isKeyboardPlaybackToggle, keyboardSeekDelta } from '../lib/video-seek.js'
import SubtitlePanel from './SubtitlePanel.vue'
import UnifiedPlayerControls from './UnifiedPlayerControls.vue'

const props = defineProps({
  target: { type: String, required: true },
  title: { type: String, default: '' },
  start: { type: Number, default: 0 },
  end: { type: Number, default: 0 },
  fromUniverse: { type: Boolean, default: false },
})

const emit = defineEmits(['close'])

const video = ref(null)
const videoHostRef = ref(null)
const visible = ref(false)
const closing = ref(false)
const showSubtitles = ref(false)
const repeatSegment = ref(false)
const videoDuration = ref(0)
const videoCurrentTime = ref(0)
const resolvedTitle = ref('')
const noteText = ref('')
const teleportTarget = ref(
  typeof document !== 'undefined' && document.fullscreenElement
    ? document.fullscreenElement
    : 'body'
)

const embedded = typeof window !== 'undefined' && window.parent !== window
const { privateViewing, togglePrivate } = usePrivateViewing()

const isX = computed(() => props.target.startsWith('x:'))
const source = computed(() =>
  isX.value
    ? `/nassav/api/xvideos/${encodeURIComponent(props.target.slice(2))}/stream`
    : `/nassav/api/downloads/${encodeURIComponent(props.target)}/stream`
)
const detailHref = computed(() =>
  isX.value
    ? `/x/${encodeURIComponent(props.target.slice(2))}`
    : `/resource/${encodeURIComponent(props.target)}`
)
const displayTitle = computed(() => props.title || resolvedTitle.value || props.target)
const noteMarkers = computed(() => extractNoteTimelineMarkers(noteText.value))

usePlaybackProgress(
  computed(() => props.target),
  video,
  {
    save: (target, payload) =>
      isX.value
        ? insightsApi.saveXProgress(target, payload)
        : resourceApi.updateStatus(target, payload),
    progressUrl: isX.value
      ? (target) => `/nassav/api/xvideos/${encodeURIComponent(target.slice(2))}/progress`
      : undefined,
  }
)

let closeTimer = null
let prevHtmlOverflow = ''
let prevBodyOverflow = ''

function syncTeleportTarget() {
  if (typeof document === 'undefined') return
  teleportTarget.value = document.fullscreenElement || 'body'
}

function releaseMediaElement() {
  const el = video.value
  if (!el) return
  try {
    el.pause()
    el.removeAttribute('src')
    el.load()
  } catch {
    // Ignore media teardown errors
  }
}

function requestClose() {
  if (closing.value) return
  closing.value = true
  visible.value = false
  releaseMediaElement()
  closeTimer = setTimeout(() => {
    closeTimer = null
    emit('close')
  }, 220)
}

function seekTo(seconds) {
  const el = video.value
  if (!el) return
  el.currentTime = clampSeekTime(seconds, 0, el.duration || videoDuration.value)
  videoCurrentTime.value = el.currentTime || 0
}

function onLoadedMetadata() {
  const el = video.value
  if (!el) return
  videoDuration.value = Number.isFinite(el.duration) ? el.duration : 0
  if (props.start > 0) {
    el.currentTime = props.start
    videoCurrentTime.value = props.start
  }
  void el.play().catch(() => {})
}

function onTimeUpdate() {
  const el = video.value
  if (!el) return
  videoCurrentTime.value = el.currentTime || 0
  if (props.end > props.start && el.currentTime >= props.end) {
    el.pause()
    if (repeatSegment.value) {
      recordInsight('SEGMENT_LOOP', props.target)
      el.currentTime = props.start
      void el.play().catch(() => {})
    }
  }
}

function onPlaying() {
  if (props.end > props.start) recordInsight('SEGMENT_PLAY', props.target)
}

function onEnded() {
  if (props.end > props.start && repeatSegment.value && video.value) {
    recordInsight('SEGMENT_LOOP', props.target)
    video.value.currentTime = props.start
    void video.value.play().catch(() => {})
    return
  }
  requestClose()
}

function onKeyDown(event) {
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopImmediatePropagation()
    requestClose()
    return
  }
  const el = video.value
  if (!el) return
  if (isKeyboardPlaybackToggle(event)) {
    event.preventDefault()
    if (el.paused) void el.play().catch(() => {})
    else el.pause()
    return
  }
  const delta = keyboardSeekDelta(event, 10)
  if (delta) {
    event.preventDefault()
    el.currentTime = clampSeekTime(el.currentTime || 0, delta, el.duration || videoDuration.value)
    videoCurrentTime.value = el.currentTime || 0
  }
}

async function loadMetadata() {
  resolvedTitle.value = ''
  noteText.value = ''
  if (!props.target || isX.value) return
  try {
    const response = await resourceApi.getMetadata(props.target)
    const meta = response?.data
    if (!meta) return
    resolvedTitle.value =
      meta.source_title || meta.translated_title || meta.original_title || meta.avid || ''
    noteText.value = String(meta.user_note || '')
  } catch {
    // Metadata enrichment is optional for playback
  }
}

watch(
  () => props.target,
  () => {
    void loadMetadata()
  },
  { immediate: true }
)

onMounted(() => {
  syncTeleportTarget()
  if (typeof document !== 'undefined') {
    prevHtmlOverflow = document.documentElement.style.overflow
    prevBodyOverflow = document.body.style.overflow
    document.documentElement.style.overflow = 'hidden'
    document.body.style.overflow = 'hidden'
    document.addEventListener('fullscreenchange', syncTeleportTarget)
  }
  window.addEventListener('keydown', onKeyDown, true)
  requestAnimationFrame(() => {
    if (!closing.value) visible.value = true
  })
})

onBeforeUnmount(() => {
  if (closeTimer) {
    clearTimeout(closeTimer)
    closeTimer = null
  }
  window.removeEventListener('keydown', onKeyDown, true)
  if (typeof document !== 'undefined') {
    document.removeEventListener('fullscreenchange', syncTeleportTarget)
    document.documentElement.style.overflow = prevHtmlOverflow
    document.body.style.overflow = prevBodyOverflow
  }
  releaseMediaElement()
})
</script>

<template>
  <Teleport :to="teleportTarget">
    <div
      class="fixed inset-0 z-[2147483647] flex flex-col bg-black text-text-primary"
      role="dialog"
      aria-modal="true"
      :aria-label="`站內播放 ${displayTitle}`"
    >
      <div
        class="flex min-h-0 flex-1 flex-col transition-opacity duration-200"
        :class="visible ? 'opacity-100' : 'opacity-0'"
      >
        <header
          class="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-white/10 bg-bg-secondary px-4 py-3"
        >
          <div class="flex min-w-0 flex-1 items-center gap-3">
            <button
              type="button"
              data-liquid-glass="off"
              class="inline-flex shrink-0 items-center gap-2 rounded-lg border border-white/10 bg-bg-primary px-3 py-1.5 text-sm font-medium text-text-primary transition-colors duration-200 hover:border-accent-primary hover:text-accent-primary"
              @click="requestClose"
            >
              <svg
                class="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <path stroke-linecap="round" stroke-linejoin="round" d="M19 12H5m7-7l-7 7 7 7" />
              </svg>
              <span>{{ fromUniverse ? '返回宇宙' : '關閉播放' }}</span>
            </button>

            <span
              class="hidden shrink-0 rounded-md bg-accent-primary/15 px-2.5 py-1 font-mono text-xs font-semibold text-accent-primary sm:inline-block"
            >
              {{ target }}
            </span>

            <h2 class="min-w-0 truncate text-sm font-semibold text-text-primary sm:text-base">
              {{ displayTitle }}
            </h2>
          </div>

          <div class="flex flex-wrap items-center gap-2.5 text-xs sm:text-sm">
            <label class="flex cursor-pointer items-center gap-1.5 text-text-secondary">
              <input v-model="privateViewing" type="checkbox" @change="togglePrivate" />
              <span>隱私觀看</span>
            </label>

            <label
              v-if="end > start"
              class="flex cursor-pointer items-center gap-1.5 text-text-secondary"
            >
              <input v-model="repeatSegment" type="checkbox" />
              <span>循環區間</span>
            </label>

            <button
              type="button"
              data-liquid-glass="off"
              class="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors duration-200"
              :class="
                showSubtitles
                  ? 'border-accent-primary bg-accent-primary/15 text-accent-primary'
                  : 'border-white/10 bg-bg-primary text-text-secondary hover:text-text-primary'
              "
              @click="showSubtitles = !showSubtitles"
            >
              <svg
                class="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <rect x="3" y="5" width="18" height="14" rx="2" />
                <path d="M7 15h4m4 0h2M7 11h2m4 0h4" />
              </svg>
              <span>字幕</span>
            </button>

            <a
              :href="detailHref"
              :target="embedded ? '_top' : undefined"
              class="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-bg-primary px-3 py-1.5 text-xs font-medium text-text-secondary transition-colors duration-200 hover:border-accent-primary hover:text-text-primary"
            >
              <span>影片詳情</span>
            </a>

            <button
              type="button"
              data-liquid-glass="off"
              class="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-bg-primary text-text-secondary transition-colors duration-200 hover:border-accent-primary hover:text-text-primary"
              aria-label="關閉播放器"
              @click="requestClose"
            >
              <svg
                class="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        </header>

        <div
          ref="videoHostRef"
          class="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black px-4 py-3"
        >
          <video
            :key="source"
            ref="video"
            :src="source"
            autoplay
            playsinline
            preload="metadata"
            class="max-h-full max-w-full rounded-xl bg-black shadow-2xl"
            @loadedmetadata="onLoadedMetadata"
            @timeupdate="onTimeUpdate"
            @playing="onPlaying"
            @ended="onEnded"
          />

          <UnifiedPlayerControls
            :video-ref="video"
            :host-ref="videoHostRef"
            :stream-url="source"
            :duration="videoDuration"
            :current-time="videoCurrentTime"
            :markers="noteMarkers"
            @seek="seekTo"
          />
        </div>

        <aside
          v-show="showSubtitles"
          class="max-h-[40vh] shrink-0 overflow-y-auto border-t border-white/10 bg-bg-secondary p-4"
        >
          <SubtitlePanel v-if="video" :target="target" :video="video" />
        </aside>
      </div>
    </div>
  </Teleport>
</template>
