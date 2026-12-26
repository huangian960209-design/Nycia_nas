<script setup>
import { computed, onBeforeUnmount, ref, unref, watch } from 'vue'
import { attachPreviewSource, detachPreviewSource } from '../lib/media-preview-player.js'
import { isMobilePreviewDisabled } from '../lib/preview-device.js'
import { FRAME_SECONDS, snapToFrame } from '../lib/range-selector-layout.js'
import { getTimelineRangeColorStyles, resolvePendingRangeDraft } from '../lib/timestamps.js'
import {
  UNIFIED_MIN_SEEK_DELTA_SECONDS,
  UNIFIED_PREVIEW_COMPACT_HEIGHT_PX,
  UNIFIED_PREVIEW_COMPACT_WIDTH_PX,
  UNIFIED_PREVIEW_HEIGHT_PX,
  UNIFIED_PREVIEW_WIDTH_PX,
  UNIFIED_SEEK_THROTTLE_MS,
  clampRatio,
  collectSnapTargets,
  computeZoomViewport,
  createUnifiedSeekController,
  findNearestPointMarker,
  findRangeMarkerAtRatio,
  previewLeftPx,
  projectRangeToViewport,
  ratioFromTime,
  resolveSeekBarDuration,
  timeFromViewportRatio,
  viewportRatioFromTime,
} from '../lib/unified-seek-bar.js'
import { formatVideoTime } from '../lib/video-seek.js'

const props = defineProps({
  duration: { type: Number, default: 0 },
  currentTime: { type: Number, default: 0 },
  bufferedRanges: { type: Array, default: () => [] },
  videoRef: { type: [Object, null], default: null },
  streamUrl: { type: String, default: '' },
  previewEnabled: { type: Boolean, default: true },
  markers: { type: Array, default: () => [] },
  pendingRange: { type: [Object, null], default: null },
  rangeAdjustable: { type: Boolean, default: false },
  compact: { type: Boolean, default: false },
  zoomLevel: { type: Number, default: 1 },
  viewport: { type: [Object, null], default: null },
  snapEnabled: { type: Boolean, default: true },
  loopRange: { type: [Object, null], default: null },
})

const emit = defineEmits([
  'seek',
  'marker-seek',
  'scrub-start',
  'scrub-end',
  'scrub-time',
  'adjust-range',
  'adjust-pending-start',
  'pan-viewport',
  'reset-zoom',
])

const trackRef = ref(null)
const overviewTrackRef = ref(null)
const previewVideoRef = ref(null)
const previewCanvasRef = ref(null)
const trackWidthPx = ref(0)

const isDragging = ref(false)
const previewActive = ref(false)
const previewRatio = ref(0)
const previewTimeSeconds = ref(0)
const previewLoading = ref(false)
const hoveredMarkerLabel = ref('')
const scrubRate = ref(1)
const snappedTarget = ref(null)
const overviewDragging = ref(false)

// Editable range handle drag state (only active when rangeAdjustable === true)
const handleDrag = ref(null)
let overviewPointerId = null

let trackResizeObserver = null
let sourceGeneration = 0
let sourceAttachedUrl = ''
let sourceAttachPromise = null
let seekThrottleUntil = 0
let seekThrottleTimer = null
let latestTargetTime = null
let seekInFlight = false
let seekListener = null

const liveDuration = computed(() => {
  const video = unref(props.videoRef)
  return resolveSeekBarDuration(video?.duration, props.duration)
})

const effectiveViewport = computed(() => {
  const dur = liveDuration.value
  const vp = props.viewport
  if (vp && Number.isFinite(vp.span) && vp.span > 0 && vp.duration === dur) {
    return vp
  }
  return computeZoomViewport(dur, props.zoomLevel, 0)
})

const isZoomed = computed(() => effectiveViewport.value.zoom > 1 && liveDuration.value > 0)

const overviewWindowStyle = computed(() => {
  const dur = liveDuration.value
  const vp = effectiveViewport.value
  if (dur <= 0 || vp.zoom <= 1) return { left: '0%', width: '100%' }
  return {
    left: `${(vp.start / dur) * 100}%`,
    width: `${(vp.span / dur) * 100}%`,
  }
})

const overviewPlayheadLeft = computed(
  () => `${ratioFromTime(props.currentTime, liveDuration.value) * 100}%`
)

const overviewRangeLabel = computed(() => {
  const vp = effectiveViewport.value
  return `${formatVideoTime(vp.start)} – ${formatVideoTime(vp.end)}`
})

const loopBandStyle = computed(() => {
  const loop = props.loopRange
  if (!loop || !loop.active || loop.a == null || loop.b == null) return null
  const projected = projectRangeToViewport(loop.a, loop.b, effectiveViewport.value)
  if (!projected) return null
  return {
    left: `${projected.leftPct}%`,
    width: `${Math.max(projected.widthPct, 0.35)}%`,
  }
})

const overviewLoopBandStyle = computed(() => {
  const loop = props.loopRange
  const dur = liveDuration.value
  if (!loop || !loop.active || loop.a == null || loop.b == null || dur <= 0) return null
  const left = (loop.a / dur) * 100
  const right = (loop.b / dur) * 100
  return {
    left: `${left}%`,
    width: `${Math.max(right - left, 0.35)}%`,
  }
})

function isTimeInViewport(seconds) {
  const vp = effectiveViewport.value
  return Number.isFinite(seconds) && seconds >= vp.start && seconds <= vp.end
}

const showLoopPinA = computed(
  () => props.loopRange?.a != null && isTimeInViewport(props.loopRange.a)
)
const showLoopPinB = computed(
  () => props.loopRange?.b != null && isTimeInViewport(props.loopRange.b)
)

const fineScrubBadgeText = computed(() => {
  if (!isDragging.value || scrubRate.value >= 1) return ''
  return `精細 ${scrubRate.value}×`
})

const snapBadgeText = computed(() => {
  if (!isDragging.value || !snappedTarget.value) return ''
  return snappedTarget.value.label ? `吸附 · ${snappedTarget.value.label}` : '吸附'
})

const previewWidth = computed(() =>
  props.compact ? UNIFIED_PREVIEW_COMPACT_WIDTH_PX : UNIFIED_PREVIEW_WIDTH_PX
)
const previewHeight = computed(() =>
  props.compact ? UNIFIED_PREVIEW_COMPACT_HEIGHT_PX : UNIFIED_PREVIEW_HEIGHT_PX
)

const canShowThumbnail = computed(() => {
  if (isMobilePreviewDisabled()) return false
  return Boolean(props.previewEnabled && String(props.streamUrl || '').trim())
})

const pointMarkers = computed(() => {
  const dur = liveDuration.value
  if (dur <= 0 || !Array.isArray(props.markers)) return []
  return props.markers.filter(
    (item) =>
      item &&
      item.kind === 'point' &&
      Number.isFinite(item.seconds) &&
      item.seconds >= 0 &&
      item.seconds <= dur
  )
})

const rangeMarkers = computed(() => {
  const dur = liveDuration.value
  if (dur <= 0 || !Array.isArray(props.markers)) return []
  return props.markers
    .filter((item) => item && item.kind === 'range')
    .map((item, index) => {
      const start = Math.max(
        0,
        Math.min(Number(item.startSeconds) || 0, Number(item.endSeconds) || 0)
      )
      const end = Math.min(
        dur,
        Math.max(Number(item.startSeconds) || 0, Number(item.endSeconds) || 0)
      )
      const key = Number.isInteger(item.segmentIndex) ? `seg:${item.segmentIndex}` : `idx:${index}`
      const drag = handleDrag.value
      if (drag && drag.key === key) {
        return { ...item, key, startSeconds: drag.startSeconds, endSeconds: drag.endSeconds }
      }
      return { ...item, key, startSeconds: start, endSeconds: end }
    })
    .filter((item) => item.endSeconds > item.startSeconds)
})

const pendingRangeDisplay = computed(() => {
  if (!props.pendingRange) return null
  const draft = resolvePendingRangeDraft(
    props.pendingRange.startSeconds,
    props.currentTime,
    liveDuration.value,
    props.pendingRange.colorIndex ?? 0
  )
  if (!draft) return null
  const drag = handleDrag.value
  if (drag && drag.key === 'pending') {
    return {
      ...draft,
      startSeconds: drag.startSeconds,
      endSeconds: Math.max(drag.startSeconds, draft.endSeconds),
    }
  }
  return draft
})

const visiblePointMarkers = computed(() =>
  pointMarkers.value.filter((item) => isTimeInViewport(item.seconds))
)

const visibleRangeMarkers = computed(() =>
  rangeMarkers.value
    .map((marker) => ({
      marker,
      projected: projectRangeToViewport(
        marker.startSeconds,
        marker.endSeconds,
        effectiveViewport.value
      ),
    }))
    .filter((entry) => entry.projected !== null)
)

const controller = createUnifiedSeekController({
  getDuration: () => liveDuration.value,
  getViewport: () => effectiveViewport.value,
  getSnapTargets: () => collectSnapTargets(props.markers, props.loopRange, liveDuration.value),
  isSnapEnabled: () => Boolean(props.snapEnabled),
  onPreviewChange: ({
    active,
    ratio,
    timeSeconds,
    dragging,
    scrubRate: nextRate = 1,
    snappedTarget: nextSnap = null,
  }) => {
    isDragging.value = dragging
    previewActive.value = active
    previewRatio.value = ratio
    previewTimeSeconds.value = timeSeconds
    scrubRate.value = dragging ? nextRate : 1
    snappedTarget.value = dragging ? nextSnap : null
    if (dragging) emit('scrub-time', timeSeconds)
    if (active) {
      updateHoveredMarkerLabel(ratio)
      if (canShowThumbnail.value) schedulePreviewSeek(timeSeconds)
    } else {
      hoveredMarkerLabel.value = ''
      resetPreviewSeekState()
    }
  },
  onCommitSeek: (seconds) => {
    emit('scrub-end', seconds)
    emit('seek', seconds)
  },
  onMarkerSeek: (seconds) => {
    emit('scrub-end', seconds)
    emit('marker-seek', seconds)
  },
})

const playbackRatio = computed(() =>
  viewportRatioFromTime(props.currentTime, effectiveViewport.value)
)
const displayRatio = computed(() =>
  isDragging.value ? previewRatio.value : controller.getDisplayRatio(playbackRatio.value)
)

const formattedPreviewTime = computed(() => formatVideoTime(previewTimeSeconds.value))
const previewPopoverLeft = computed(() => {
  if (!canShowThumbnail.value) {
    return clampRatio(previewRatio.value) * Math.max(0, trackWidthPx.value)
  }
  return previewLeftPx(previewRatio.value, trackWidthPx.value, previewWidth.value)
})

function updateHoveredMarkerLabel(ratio) {
  const dur = liveDuration.value
  const width = trackWidthPx.value
  if (dur <= 0 || width <= 0) {
    hoveredMarkerLabel.value = ''
    return
  }
  const point = findNearestPointMarker(
    ratio,
    pointMarkers.value,
    dur,
    width,
    undefined,
    effectiveViewport.value
  )
  if (point) {
    hoveredMarkerLabel.value = String(point.label || point.text || point.title || '').trim()
    return
  }
  const range = findRangeMarkerAtRatio(
    ratio,
    rangeMarkers.value,
    dur,
    width,
    undefined,
    effectiveViewport.value
  )
  hoveredMarkerLabel.value = String(range?.label || range?.text || range?.title || '').trim()
}

function rangeStyle(marker, projected = null) {
  const seg =
    projected ||
    projectRangeToViewport(marker.startSeconds, marker.endSeconds, effectiveViewport.value)
  if (!seg) return { display: 'none' }
  return {
    left: `${seg.leftPct}%`,
    width: `${Math.max(seg.widthPct, 0.35)}%`,
    ...getTimelineRangeColorStyles(marker.colorIndex ?? 0),
  }
}

function overviewRangeStyle(marker) {
  const dur = liveDuration.value
  const left = ratioFromTime(marker.startSeconds, dur) * 100
  const right = ratioFromTime(marker.endSeconds, dur) * 100
  return {
    left: `${left}%`,
    width: `${Math.max(right - left, 0.4)}%`,
    ...getTimelineRangeColorStyles(marker.colorIndex ?? 0),
  }
}

function pointStyle(marker) {
  return {
    left: `${viewportRatioFromTime(marker.seconds, effectiveViewport.value) * 100}%`,
  }
}

function handleStyle(seconds) {
  return {
    left: `${viewportRatioFromTime(seconds, effectiveViewport.value) * 100}%`,
  }
}

function pinStyle(seconds) {
  return {
    left: `${viewportRatioFromTime(seconds, effectiveViewport.value) * 100}%`,
  }
}

function getTrackRect() {
  const el = trackRef.value
  return el ? el.getBoundingClientRect() : null
}

function syncTrackWidth() {
  const el = trackRef.value
  trackWidthPx.value = el ? el.getBoundingClientRect().width : 0
}

/* --- Thumbnail Preview Decoding --- */

function clearSeekListener() {
  if (!seekListener) return
  const video = previewVideoRef.value
  if (video) video.removeEventListener('seeked', seekListener)
  seekListener = null
}

function clearSeekThrottleTimer() {
  if (seekThrottleTimer) {
    clearTimeout(seekThrottleTimer)
    seekThrottleTimer = null
  }
}

function resetPreviewSeekState() {
  previewLoading.value = false
  latestTargetTime = null
  seekInFlight = false
  clearSeekThrottleTimer()
  clearSeekListener()
  const video = previewVideoRef.value
  if (video && !video.paused) video.pause()
}

function detachSource() {
  sourceGeneration += 1
  resetPreviewSeekState()
  sourceAttachPromise = null
  const video = previewVideoRef.value
  if (video) detachPreviewSource(video)
  sourceAttachedUrl = ''
}

async function ensurePreviewSource() {
  const url = String(props.streamUrl || '').trim()
  const video = previewVideoRef.value
  if (!url || !video || !canShowThumbnail.value) return false
  if (sourceAttachedUrl === url) return true
  if (sourceAttachPromise) return sourceAttachPromise

  detachSource()
  const generation = sourceGeneration
  sourceAttachPromise = (async () => {
    try {
      await attachPreviewSource(video, url)
      if (generation !== sourceGeneration) return false
      sourceAttachedUrl = url
      video.muted = true
      video.playsInline = true
      return true
    } catch {
      if (generation === sourceGeneration) detachSource()
      return false
    } finally {
      if (generation === sourceGeneration) sourceAttachPromise = null
    }
  })()
  return sourceAttachPromise
}

function paintPreviewFrame() {
  const video = previewVideoRef.value
  const canvas = previewCanvasRef.value
  if (!video || !canvas || video.readyState < 2) return
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
}

function shouldSeekPreview(current, target) {
  if (!Number.isFinite(target)) return false
  return Math.abs(target - (Number(current) || 0)) >= UNIFIED_MIN_SEEK_DELTA_SECONDS
}

function onPreviewSeeked() {
  previewLoading.value = false
  paintPreviewFrame()
  clearSeekListener()
  seekInFlight = false
  const video = previewVideoRef.value
  const latest = latestTargetTime
  if (
    previewActive.value &&
    video &&
    latest != null &&
    shouldSeekPreview(video.currentTime, latest)
  ) {
    scheduleLatestPreviewSeek()
  }
}

function scheduleLatestPreviewSeek() {
  if (!previewActive.value || seekInFlight || seekThrottleTimer) return
  const delay = Math.max(0, seekThrottleUntil - Date.now())
  if (delay > 0) {
    seekThrottleTimer = setTimeout(() => {
      seekThrottleTimer = null
      void performLatestPreviewSeek()
    }, delay)
    return
  }
  void performLatestPreviewSeek()
}

async function performLatestPreviewSeek() {
  if (!previewActive.value || seekInFlight) return
  seekThrottleUntil = Date.now() + UNIFIED_SEEK_THROTTLE_MS
  const readyPromise = ensurePreviewSource()
  seekInFlight = true
  const ready = await readyPromise
  const video = previewVideoRef.value
  const targetTime = latestTargetTime
  if (!ready || !video || !previewActive.value || targetTime == null) {
    seekInFlight = false
    return
  }
  if (!shouldSeekPreview(video.currentTime, targetTime)) {
    paintPreviewFrame()
    previewLoading.value = false
    seekInFlight = false
    return
  }
  previewLoading.value = true
  clearSeekListener()
  seekListener = onPreviewSeeked
  video.addEventListener('seeked', seekListener, { once: true })
  try {
    video.currentTime = targetTime
  } catch {
    previewLoading.value = false
    seekInFlight = false
    clearSeekListener()
  }
}

function schedulePreviewSeek(targetTime) {
  latestTargetTime = targetTime
  scheduleLatestPreviewSeek()
}

/* --- Unified Track Pointer & Keyboard Events --- */

function onTrackPointerDown(event) {
  if (!event.isPrimary || event.button !== 0) return
  if (liveDuration.value <= 0 || handleDrag.value) return
  event.preventDefault()
  event.stopPropagation()
  syncTrackWidth()
  const rect = getTrackRect()
  if (!rect) return
  event.currentTarget.setPointerCapture?.(event.pointerId)
  emit('scrub-start')
  controller.startDrag(event.pointerId, event.clientX, event.clientY, rect)
}

function onTrackPointerMove(event) {
  if (liveDuration.value <= 0 || handleDrag.value) return
  const rect = getTrackRect()
  if (!rect) return
  controller.movePointer(event.pointerId, event.clientX, event.clientY, rect, {
    disableSnap: Boolean(event.shiftKey),
  })
}

function onTrackPointerUp(event) {
  if (!controller.state.isDragging || event.pointerId !== controller.state.dragPointerId) return
  event.stopPropagation()
  const rect = getTrackRect()
  if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
    event.currentTarget.releasePointerCapture(event.pointerId)
  }
  controller.endDrag(event.pointerId, event.clientX, rect, pointMarkers.value)
}

function onTrackPointerCancel(event) {
  if (!controller.state.isDragging || event.pointerId !== controller.state.dragPointerId) return
  if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
    event.currentTarget.releasePointerCapture(event.pointerId)
  }
  controller.cancelDrag(event.pointerId)
  emit('scrub-end', null)
}

function onTrackPointerLeave() {
  controller.leaveTrack()
}

function onTrackKeyDown(event) {
  const dur = liveDuration.value
  if (dur <= 0) return
  if (event.key === 'ArrowLeft') {
    event.preventDefault()
    event.stopPropagation()
    emit('seek', Math.max(0, props.currentTime - 5))
  } else if (event.key === 'ArrowRight') {
    event.preventDefault()
    event.stopPropagation()
    emit('seek', Math.min(dur, props.currentTime + 5))
  }
}

/* --- Editable Range Handle Dragging --- */

function onHandlePointerDown(event, marker, edge) {
  if (!props.rangeAdjustable || event.button !== 0) return
  event.preventDefault()
  event.stopPropagation()
  event.currentTarget.setPointerCapture?.(event.pointerId)
  handleDrag.value = {
    key: marker.key,
    edge,
    pointerId: event.pointerId,
    raw: marker.raw || '',
    segmentIndex: marker.segmentIndex,
    startSeconds: marker.startSeconds,
    endSeconds: marker.endSeconds,
  }
}

function onHandlePointerMove(event) {
  const drag = handleDrag.value
  if (!drag || event.pointerId !== drag.pointerId) return
  event.stopPropagation()
  const rect = getTrackRect()
  const dur = liveDuration.value
  if (!rect || rect.width <= 0 || dur <= 0) return
  const rawSeconds = timeFromViewportRatio(
    (event.clientX - rect.left) / rect.width,
    effectiveViewport.value
  )
  const snapped = Math.min(dur, Math.max(0, snapToFrame(rawSeconds, 0.1)))
  if (drag.key === 'pending') {
    const cap = Math.max(0, Math.min(dur, props.currentTime) - FRAME_SECONDS)
    drag.startSeconds = Math.min(snapped, cap)
  } else if (drag.edge === 'start') {
    drag.startSeconds = Math.min(snapped, Math.max(0, drag.endSeconds - FRAME_SECONDS))
  } else {
    drag.endSeconds = Math.max(snapped, Math.min(dur, drag.startSeconds + FRAME_SECONDS))
  }
}

function onHandlePointerUp(event) {
  const drag = handleDrag.value
  if (!drag || event.pointerId !== drag.pointerId) return
  event.stopPropagation()
  if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
    event.currentTarget.releasePointerCapture(event.pointerId)
  }
  handleDrag.value = null
  if (drag.key === 'pending') {
    emit('adjust-pending-start', drag.startSeconds)
  } else {
    emit('adjust-range', {
      raw: drag.raw,
      segmentIndex: drag.segmentIndex,
      startSeconds: drag.startSeconds,
      endSeconds: drag.endSeconds,
    })
  }
}

function onHandlePointerCancel(event) {
  const drag = handleDrag.value
  if (!drag || event.pointerId !== drag.pointerId) return
  if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
    event.currentTarget.releasePointerCapture(event.pointerId)
  }
  handleDrag.value = null
}

/* --- Zoom Overview Minimap Panning --- */

function panOverviewToClientX(clientX) {
  const el = overviewTrackRef.value
  const dur = liveDuration.value
  const vp = effectiveViewport.value
  if (!el || dur <= 0 || vp.zoom <= 1) return
  const rect = el.getBoundingClientRect()
  if (!rect || rect.width <= 0) return
  const centerRatio = clampRatio((clientX - rect.left) / rect.width)
  const centerSec = centerRatio * dur
  const startSeconds = Math.max(0, Math.min(dur - vp.span, centerSec - vp.span / 2))
  emit('pan-viewport', { startSeconds })
}

function onOverviewPointerDown(event) {
  if (!event.isPrimary || event.button !== 0 || !isZoomed.value) return
  event.preventDefault()
  event.stopPropagation()
  overviewDragging.value = true
  overviewPointerId = event.pointerId
  event.currentTarget.setPointerCapture?.(event.pointerId)
  panOverviewToClientX(event.clientX)
}

function onOverviewPointerMove(event) {
  if (!overviewDragging.value || event.pointerId !== overviewPointerId) return
  event.stopPropagation()
  panOverviewToClientX(event.clientX)
}

function onOverviewPointerUp(event) {
  if (!overviewDragging.value || event.pointerId !== overviewPointerId) return
  event.stopPropagation()
  if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
    event.currentTarget.releasePointerCapture(event.pointerId)
  }
  overviewDragging.value = false
  overviewPointerId = null
}

watch(
  () => String(props.streamUrl || '').trim(),
  (url, prev) => {
    if (url !== prev) {
      resetPreviewSeekState()
      detachSource()
    }
  }
)

watch(
  trackRef,
  (el) => {
    trackResizeObserver?.disconnect()
    trackResizeObserver = null
    if (!el) return
    syncTrackWidth()
    if (typeof ResizeObserver !== 'undefined') {
      trackResizeObserver = new ResizeObserver(syncTrackWidth)
      trackResizeObserver.observe(el)
    }
  },
  { flush: 'post', immediate: true }
)

onBeforeUnmount(() => {
  trackResizeObserver?.disconnect()
  trackResizeObserver = null
  detachSource()
})
</script>

<template>
  <div class="nyxia-seek-container">
    <video
      ref="previewVideoRef"
      class="nyxia-seek-preview-engine"
      muted
      playsinline
      preload="metadata"
      tabindex="-1"
    />

    <!-- Thumbnail / Timestamp Preview Popover (strictly non-interactive) -->
    <div
      v-if="(previewActive || isDragging) && liveDuration > 0"
      class="nyxia-seek-preview"
      :class="{ 'nyxia-seek-preview--time-only': !canShowThumbnail }"
      :style="{
        left: `${previewPopoverLeft}px`,
        width: canShowThumbnail ? `${previewWidth}px` : undefined,
      }"
      role="tooltip"
      :aria-label="`預覽 ${formattedPreviewTime}`"
    >
      <div
        v-if="canShowThumbnail"
        class="nyxia-seek-preview-frame"
        :style="{ width: `${previewWidth}px`, height: `${previewHeight}px` }"
      >
        <canvas
          ref="previewCanvasRef"
          class="nyxia-seek-preview-canvas"
          :width="previewWidth"
          :height="previewHeight"
        />
        <div v-if="previewLoading" class="nyxia-seek-preview-spinner">
          <span class="nyxia-seek-preview-spinner-ring" />
        </div>
      </div>
      <div class="nyxia-seek-preview-meta">
        <p class="nyxia-seek-preview-time">{{ formattedPreviewTime }}</p>
        <p v-if="hoveredMarkerLabel" class="nyxia-seek-preview-label">
          {{ hoveredMarkerLabel }}
        </p>
        <div v-if="fineScrubBadgeText || snapBadgeText" class="nyxia-seek-preview-badges">
          <span v-if="fineScrubBadgeText" class="nyxia-seek-badge nyxia-seek-badge--fine">
            {{ fineScrubBadgeText }}
          </span>
          <span v-if="snapBadgeText" class="nyxia-seek-badge nyxia-seek-badge--snap">
            {{ snapBadgeText }}
          </span>
        </div>
      </div>
    </div>

    <!-- Zoom Overview Minimap (shown only when zoom > 1) -->
    <div v-if="isZoomed" class="nyxia-zoom-overview">
      <span class="nyxia-zoom-badge">放大 {{ effectiveViewport.zoom }}×</span>
      <div
        ref="overviewTrackRef"
        class="nyxia-zoom-overview-track"
        role="group"
        aria-label="時間軸全片總覽"
        title="拖曳移動放大區段"
        @pointerdown="onOverviewPointerDown"
        @pointermove="onOverviewPointerMove"
        @pointerup="onOverviewPointerUp"
        @pointercancel="onOverviewPointerUp"
        @lostpointercapture="onOverviewPointerUp"
      >
        <span
          v-for="range in rangeMarkers"
          :key="`ov-${range.key}`"
          class="nyxia-zoom-overview-range"
          :style="overviewRangeStyle(range)"
        />
        <span
          v-if="overviewLoopBandStyle"
          class="nyxia-zoom-overview-loop"
          :style="overviewLoopBandStyle"
        />
        <span class="nyxia-zoom-playhead" :style="{ left: overviewPlayheadLeft }" />
        <span
          class="nyxia-zoom-window"
          :class="{ 'nyxia-zoom-window--dragging': overviewDragging }"
          :style="overviewWindowStyle"
        />
      </div>
      <span class="nyxia-zoom-readout">{{ overviewRangeLabel }}</span>
      <button
        type="button"
        class="nyxia-zoom-reset"
        data-liquid-glass="off"
        title="還原為 1× 全片檢視"
        @click.stop="emit('reset-zoom')"
      >
        還原
      </button>
    </div>

    <!-- Single Interactive Track Element -->
    <div
      ref="trackRef"
      class="nyxia-seek-track"
      :class="{
        'nyxia-seek-track--dragging': isDragging,
        'nyxia-seek-track--fine': isDragging && scrubRate < 1,
      }"
      role="slider"
      tabindex="0"
      aria-label="播放進度條"
      :aria-valuemin="0"
      :aria-valuemax="Math.floor(liveDuration)"
      :aria-valuenow="Math.floor(isDragging ? previewTimeSeconds : currentTime)"
      @pointerdown="onTrackPointerDown"
      @pointermove="onTrackPointerMove"
      @pointerup="onTrackPointerUp"
      @pointercancel="onTrackPointerCancel"
      @lostpointercapture="onTrackPointerCancel"
      @pointerleave="onTrackPointerLeave"
      @keydown="onTrackKeyDown"
    >
      <!-- Non-interactive Visual Layers -->
      <div class="nyxia-seek-rail" aria-hidden="true">
        <span
          v-for="(seg, idx) in bufferedRanges"
          :key="`buf-${idx}`"
          class="nyxia-seek-buffered"
          :style="{ left: `${seg.leftPct}%`, width: `${seg.widthPct}%` }"
        />
        <span
          v-if="previewActive && !isDragging"
          class="nyxia-seek-hover"
          :style="{ width: `${previewRatio * 100}%` }"
        />
        <span class="nyxia-seek-progress" :style="{ width: `${displayRatio * 100}%` }" />
        <span v-if="loopBandStyle" class="nyxia-seek-loop-band" :style="loopBandStyle" />
        <span
          v-for="entry in visibleRangeMarkers"
          :key="entry.marker.key"
          class="nyxia-seek-range"
          :style="rangeStyle(entry.marker, entry.projected)"
        />
        <span
          v-if="
            pendingRangeDisplay &&
            pendingRangeDisplay.endSeconds > pendingRangeDisplay.startSeconds &&
            projectRangeToViewport(
              pendingRangeDisplay.startSeconds,
              pendingRangeDisplay.endSeconds,
              effectiveViewport
            )
          "
          class="nyxia-seek-range nyxia-seek-range--pending"
          :style="rangeStyle(pendingRangeDisplay)"
        />
        <span
          v-for="(point, idx) in visiblePointMarkers"
          :key="`pt-${idx}-${point.seconds}`"
          class="nyxia-seek-point"
          :style="pointStyle(point)"
        />
        <span
          v-if="showLoopPinA"
          class="nyxia-seek-loop-pin nyxia-seek-loop-pin--a"
          :style="pinStyle(loopRange.a)"
        />
        <span
          v-if="showLoopPinB"
          class="nyxia-seek-loop-pin nyxia-seek-loop-pin--b"
          :style="pinStyle(loopRange.b)"
        />
        <span
          class="nyxia-seek-thumb"
          :class="{ 'nyxia-seek-thumb--snapped': isDragging && Boolean(snappedTarget) }"
          :style="{ left: `${displayRatio * 100}%` }"
        />
      </div>

      <!-- Editable Range Handles (only when rangeAdjustable is true) -->
      <template v-if="rangeAdjustable && liveDuration > 0">
        <template v-for="entry in visibleRangeMarkers" :key="`handles-${entry.marker.key}`">
          <button
            v-if="isTimeInViewport(entry.marker.startSeconds)"
            type="button"
            class="nyxia-seek-handle"
            :style="handleStyle(entry.marker.startSeconds)"
            aria-label="調整區段起點"
            @pointerdown="onHandlePointerDown($event, entry.marker, 'start')"
            @pointermove="onHandlePointerMove"
            @pointerup="onHandlePointerUp"
            @pointercancel="onHandlePointerCancel"
          />
          <button
            v-if="isTimeInViewport(entry.marker.endSeconds)"
            type="button"
            class="nyxia-seek-handle"
            :style="handleStyle(entry.marker.endSeconds)"
            aria-label="調整區段終點"
            @pointerdown="onHandlePointerDown($event, entry.marker, 'end')"
            @pointermove="onHandlePointerMove"
            @pointerup="onHandlePointerUp"
            @pointercancel="onHandlePointerCancel"
          />
        </template>
        <button
          v-if="pendingRangeDisplay && isTimeInViewport(pendingRangeDisplay.startSeconds)"
          type="button"
          class="nyxia-seek-handle"
          :style="handleStyle(pendingRangeDisplay.startSeconds)"
          aria-label="調整待儲存區段起點"
          @pointerdown="
            onHandlePointerDown(
              $event,
              {
                key: 'pending',
                raw: '',
                startSeconds: pendingRangeDisplay.startSeconds,
                endSeconds: pendingRangeDisplay.endSeconds,
              },
              'start'
            )
          "
          @pointermove="onHandlePointerMove"
          @pointerup="onHandlePointerUp"
          @pointercancel="onHandlePointerCancel"
        />
      </template>
    </div>
  </div>
</template>
